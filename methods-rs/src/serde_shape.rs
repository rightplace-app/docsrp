//! Hand-written `Serialize`/`Deserialize` in the exact shape
//! `#[derive(Serialize, Deserialize)]` gives, for the crate set's `serde`,
//! which is built without `derive` (no procedural macros in Applet source,
//! in-app crate sets design 6.3). The tests in `sheet.rs`, `link_index.rs`,
//! `csv_files.rs` and `sheet_structure.rs` compare each type with the derive
//! output it replaced.
//!
//! What the derive does and these macros repeat:
//! - Named-field structs serialize with `serialize_struct` in declaration
//!   order, under the declared JSON names.
//! - They deserialize from a map (unknown keys ignored, a repeated key is
//!   `duplicate field`, a missing `Option` field is `None`, any other missing
//!   field is `missing field`) or from a sequence in declaration order.
//! - A field key may be its name, its bytes or its index; anything else is
//!   ignored.
//! - Unit-variant enums are externally tagged: `serialize_unit_variant`, and
//!   a variant identifier read by name, bytes or index.
use serde::de::{self, Deserializer, Visitor};
use std::fmt;

/// The value of a field the input did not contain: `None` for an `Option`,
/// `missing field` otherwise (serde's own `missing_field` behavior).
pub(crate) fn missing<'de, T: serde::Deserialize<'de>, E: de::Error>(field: &'static str) -> Result<T, E> {
    struct Missing<E>(&'static str, std::marker::PhantomData<E>);
    impl<'de, E: de::Error> Deserializer<'de> for Missing<E> {
        type Error = E;
        fn deserialize_any<V: Visitor<'de>>(self, _: V) -> Result<V::Value, E> {
            Err(de::Error::missing_field(self.0))
        }
        fn deserialize_option<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, E> {
            visitor.visit_none()
        }
        serde::forward_to_deserialize_any! {
            bool i8 i16 i32 i64 i128 u8 u16 u32 u64 u128 f32 f64 char str string bytes byte_buf unit
            unit_struct newtype_struct seq tuple tuple_struct map struct enum identifier ignored_any
        }
    }
    T::deserialize(Missing(field, std::marker::PhantomData))
}

/// A field or variant key: its position in `names`, or `None` to ignore it.
pub(crate) struct Key {
    pub(crate) names: &'static [&'static str],
    /// Variants refuse unknown keys; struct fields ignore them.
    pub(crate) variant: Option<&'static str>,
}

impl<'de> de::DeserializeSeed<'de> for Key {
    type Value = Option<usize>;
    fn deserialize<D: Deserializer<'de>>(self, deserializer: D) -> Result<Option<usize>, D::Error> {
        deserializer.deserialize_identifier(self)
    }
}

impl<'de> Visitor<'de> for Key {
    type Value = Option<usize>;
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str(if self.variant.is_some() { "variant identifier" } else { "field identifier" })
    }
    fn visit_u64<E: de::Error>(self, index: u64) -> Result<Option<usize>, E> {
        match self.variant {
            None => Ok((index < self.names.len() as u64).then_some(index as usize)),
            Some(_) if index < self.names.len() as u64 => Ok(Some(index as usize)),
            Some(_) => Err(de::Error::invalid_value(
                de::Unexpected::Unsigned(index),
                &format!("variant index 0 <= i < {}", self.names.len()).as_str(),
            )),
        }
    }
    fn visit_str<E: de::Error>(self, name: &str) -> Result<Option<usize>, E> {
        match (self.names.iter().position(|n| *n == name), self.variant) {
            (Some(i), _) => Ok(Some(i)),
            (None, None) => Ok(None),
            (None, Some(_)) => Err(de::Error::unknown_variant(name, self.names)),
        }
    }
    fn visit_bytes<E: de::Error>(self, bytes: &[u8]) -> Result<Option<usize>, E> {
        match (self.names.iter().position(|n| n.as_bytes() == bytes), self.variant) {
            (Some(i), _) => Ok(Some(i)),
            (None, None) => Ok(None),
            (None, Some(_)) => Err(de::Error::unknown_variant(&String::from_utf8_lossy(bytes), self.names)),
        }
    }
}

/// `#[derive(Serialize, Deserialize)]` on a struct with named fields.
/// `field: Type => "jsonName"` per field, in declaration order.
/// `@default` after a field's name is `#[serde(default)]`: a missing value,
/// in a map or at the end of a sequence, is `Default::default()`.
macro_rules! serde_struct {
    ($name:ident { $($field:ident : $ty:ty => $json:literal $(@$default:ident)?),+ $(,)? }) => {
        impl serde::Serialize for $name {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                use serde::ser::SerializeStruct;
                let mut state = serializer.serialize_struct(stringify!($name), [$($json),+].len())?;
                $(state.serialize_field($json, &self.$field)?;)+
                state.end()
            }
        }

        impl<'de> serde::Deserialize<'de> for $name {
            fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                const FIELDS: &[&str] = &[$($json),+];
                struct V;
                impl<'de> serde::de::Visitor<'de> for V {
                    type Value = $name;
                    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                        f.write_str(concat!("struct ", stringify!($name)))
                    }
                    fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut seq: A) -> Result<$name, A::Error> {
                        let mut index = 0usize;
                        $(
                            let $field: $ty = match seq.next_element()? {
                                Some(value) => value,
                                None => serde_field_absent!(seq $($default)?; index, $name, FIELDS),
                            };
                            index += 1;
                        )+
                        let _ = index;
                        Ok($name { $($field),+ })
                    }
                    fn visit_map<A: serde::de::MapAccess<'de>>(self, mut map: A) -> Result<$name, A::Error> {
                        $(let mut $field: Option<$ty> = None;)+
                        while let Some(key) = map.next_key_seed($crate::serde_shape::Key { names: FIELDS, variant: None })? {
                            let mut at = 0usize;
                            $(
                                if key == Some(at) {
                                    if $field.is_some() {
                                        return Err(serde::de::Error::duplicate_field($json));
                                    }
                                    $field = Some(map.next_value()?);
                                    continue;
                                }
                                at += 1;
                            )+
                            let _ = at;
                            map.next_value::<serde::de::IgnoredAny>()?;
                        }
                        $(
                            let $field: $ty = match $field {
                                Some(value) => value,
                                None => serde_field_absent!(map $($default)?; $json),
                            };
                        )+
                        Ok($name { $($field),+ })
                    }
                }
                deserializer.deserialize_struct(stringify!($name), FIELDS, V)
            }
        }
    };
}

/// A field the input did not contain, with or without `#[serde(default)]`.
macro_rules! serde_field_absent {
    (seq default; $index:ident, $name:ident, $fields:ident) => {
        Default::default()
    };
    (seq; $index:ident, $name:ident, $fields:ident) => {{
        let expected = format!("struct {} with {} elements", stringify!($name), $fields.len());
        return Err(serde::de::Error::invalid_length($index, &expected.as_str()));
    }};
    (map default; $json:literal) => {
        Default::default()
    };
    (map; $json:literal) => {
        $crate::serde_shape::missing($json)?
    };
}

/// `#[derive(Serialize, Deserialize)]` on an enum of unit variants,
/// externally tagged. `Variant => "jsonName"` per variant, in order.
macro_rules! serde_unit_enum {
    ($name:ident { $($variant:ident => $json:literal),+ $(,)? }) => {
        impl serde::Serialize for $name {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                let mut index = 0u32;
                $(
                    if matches!(self, $name::$variant) {
                        return serializer.serialize_unit_variant(stringify!($name), index, $json);
                    }
                    index += 1;
                )+
                let _ = index;
                unreachable!()
            }
        }

        impl<'de> serde::Deserialize<'de> for $name {
            fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                const VARIANTS: &[&str] = &[$($json),+];
                struct V;
                impl<'de> serde::de::Visitor<'de> for V {
                    type Value = $name;
                    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                        f.write_str(concat!("enum ", stringify!($name)))
                    }
                    fn visit_enum<A: serde::de::EnumAccess<'de>>(self, data: A) -> Result<$name, A::Error> {
                        use serde::de::VariantAccess;
                        let (key, variant) = data.variant_seed($crate::serde_shape::Key {
                            names: VARIANTS,
                            variant: Some(stringify!($name)),
                        })?;
                        variant.unit_variant()?;
                        let all = [$($name::$variant),+];
                        Ok(all[key.expect("variant keys are never ignored")])
                    }
                }
                deserializer.deserialize_enum(stringify!($name), VARIANTS, V)
            }
        }
    };
}

/// The input of an untagged enum, kept so each variant can try it in turn,
/// as the derive's private buffer does. Unlike `serde_json::Value` it keeps
/// a map's repeated keys, so a repeated field fails a variant here as it did
/// with the derive.
pub(crate) enum Buffer {
    Unit,
    Bool(bool),
    U64(u64),
    I64(i64),
    F64(f64),
    Str(String),
    Seq(Vec<Buffer>),
    Map(Vec<(Buffer, Buffer)>),
}

impl<'de> serde::Deserialize<'de> for Buffer {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Buffer;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("any value")
            }
            fn visit_unit<E: de::Error>(self) -> Result<Buffer, E> {
                Ok(Buffer::Unit)
            }
            fn visit_none<E: de::Error>(self) -> Result<Buffer, E> {
                Ok(Buffer::Unit)
            }
            fn visit_bool<E: de::Error>(self, v: bool) -> Result<Buffer, E> {
                Ok(Buffer::Bool(v))
            }
            fn visit_u64<E: de::Error>(self, v: u64) -> Result<Buffer, E> {
                Ok(Buffer::U64(v))
            }
            fn visit_i64<E: de::Error>(self, v: i64) -> Result<Buffer, E> {
                Ok(Buffer::I64(v))
            }
            fn visit_f64<E: de::Error>(self, v: f64) -> Result<Buffer, E> {
                Ok(Buffer::F64(v))
            }
            fn visit_str<E: de::Error>(self, v: &str) -> Result<Buffer, E> {
                Ok(Buffer::Str(v.to_owned()))
            }
            fn visit_string<E: de::Error>(self, v: String) -> Result<Buffer, E> {
                Ok(Buffer::Str(v))
            }
            fn visit_some<D: Deserializer<'de>>(self, d: D) -> Result<Buffer, D::Error> {
                serde::Deserialize::deserialize(d)
            }
            fn visit_seq<A: de::SeqAccess<'de>>(self, mut seq: A) -> Result<Buffer, A::Error> {
                let mut items = Vec::new();
                while let Some(item) = seq.next_element()? {
                    items.push(item);
                }
                Ok(Buffer::Seq(items))
            }
            fn visit_map<A: de::MapAccess<'de>>(self, mut map: A) -> Result<Buffer, A::Error> {
                let mut entries = Vec::new();
                while let Some(entry) = map.next_entry()? {
                    entries.push(entry);
                }
                Ok(Buffer::Map(entries))
            }
        }
        deserializer.deserialize_any(V)
    }
}

impl<'de, 'a> de::IntoDeserializer<'de, serde_json::Error> for &'a Buffer {
    type Deserializer = Self;
    fn into_deserializer(self) -> Self {
        self
    }
}

impl<'de, 'a> Deserializer<'de> for &'a Buffer {
    type Error = serde_json::Error;
    fn deserialize_any<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, Self::Error> {
        match self {
            Buffer::Unit => visitor.visit_unit(),
            Buffer::Bool(v) => visitor.visit_bool(*v),
            Buffer::U64(v) => visitor.visit_u64(*v),
            Buffer::I64(v) => visitor.visit_i64(*v),
            Buffer::F64(v) => visitor.visit_f64(*v),
            Buffer::Str(v) => visitor.visit_str(v),
            Buffer::Seq(items) => {
                let mut seq = de::value::SeqDeserializer::new(items.iter());
                let value = visitor.visit_seq(&mut seq)?;
                seq.end()?;
                Ok(value)
            }
            Buffer::Map(entries) => {
                let mut map = de::value::MapDeserializer::new(entries.iter().map(|(k, v)| (k, v)));
                let value = visitor.visit_map(&mut map)?;
                map.end()?;
                Ok(value)
            }
        }
    }
    fn deserialize_option<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, Self::Error> {
        match self {
            Buffer::Unit => visitor.visit_none(),
            _ => visitor.visit_some(self),
        }
    }
    serde::forward_to_deserialize_any! {
        bool i8 i16 i32 i64 i128 u8 u16 u32 u64 u128 f32 f64 char str string bytes byte_buf unit
        unit_struct newtype_struct seq tuple tuple_struct map struct enum identifier ignored_any
    }
}
