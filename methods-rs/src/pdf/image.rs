//! pdf-lib's `embedPng` / `embedJpg`: the image XObjects they produced.
//!
//! PNG (`PngEmbedder`, `utils/png.ts`): decoded to 8-bit RGBA like
//! `UPNG.toRGBA8`, the RGB samples as a Flate `DeviceRGB` image and, when
//! any alpha is below 255, the alpha samples as a Flate `DeviceGray` `SMask`
//! with `Decode [0 1]`. Animated PNGs are refused.
//!
//! JPEG (`JpegEmbedder`): the file bytes unchanged as a `DCTDecode` stream;
//! size, bit depth and colour space read from the first SOF-range marker as
//! pdf-lib's `DataView` scan read them (CMYK gets `Decode [1 0 1 0 1 0 1 0]`).

use std::io::Cursor;

use lopdf::{dictionary, Document, Object, ObjectId, Stream};
use rp_applet_guest::MethodError;

pub struct Embedded {
    pub id: ObjectId,
    pub width: u32,
    pub height: u32,
}

const SOF_MARKERS: [u16; 15] = [0xffc0, 0xffc1, 0xffc2, 0xffc3, 0xffc5, 0xffc6, 0xffc7, 0xffc8, 0xffc9, 0xffca, 0xffcb, 0xffcc, 0xffcd, 0xffce, 0xffcf];

fn out_of_bounds() -> MethodError {
    MethodError::new("Offset is outside the bounds of the DataView")
}

fn u16_at(bytes: &[u8], pos: usize) -> Result<u16, MethodError> {
    match (bytes.get(pos), bytes.get(pos + 1)) {
        (Some(a), Some(b)) => Ok(u16::from_be_bytes([*a, *b])),
        _ => Err(out_of_bounds()),
    }
}

fn u8_at(bytes: &[u8], pos: usize) -> Result<u8, MethodError> {
    bytes.get(pos).copied().ok_or_else(out_of_bounds)
}

pub fn embed_jpg(doc: &mut Document, bytes: Vec<u8>) -> Result<Embedded, MethodError> {
    if u16_at(&bytes, 0)? != 0xffd8 {
        return Err(MethodError::new("SOI not found in JPEG"));
    }
    let mut pos = 2usize;
    let mut marker = None;
    while pos < bytes.len() {
        let found = u16_at(&bytes, pos)?;
        marker = Some(found);
        pos += 2;
        if SOF_MARKERS.contains(&found) {
            break;
        }
        pos += u16_at(&bytes, pos)? as usize;
    }
    if !marker.is_some_and(|m| SOF_MARKERS.contains(&m)) {
        return Err(MethodError::new("Invalid JPEG"));
    }
    pos += 2;
    let bits = u8_at(&bytes, pos)?;
    pos += 1;
    let height = u16_at(&bytes, pos)?;
    pos += 2;
    let width = u16_at(&bytes, pos)?;
    pos += 2;
    let color_space = match u8_at(&bytes, pos)? {
        1 => "DeviceGray",
        3 => "DeviceRGB",
        4 => "DeviceCMYK",
        _ => return Err(MethodError::new("Unknown JPEG channel.")),
    };
    let mut dict = dictionary! {
        "Type" => "XObject",
        "Subtype" => "Image",
        "BitsPerComponent" => i64::from(bits),
        "Width" => i64::from(width),
        "Height" => i64::from(height),
        "ColorSpace" => Object::Name(color_space.as_bytes().to_vec()),
        "Filter" => "DCTDecode",
    };
    if color_space == "DeviceCMYK" {
        dict.set("Decode", Object::Array([1, 0, 1, 0, 1, 0, 1, 0].iter().map(|v| Object::Integer(*v)).collect()));
    }
    let id = doc.add_object(Stream::new(dict, bytes).with_compression(false));
    Ok(Embedded { id, width: u32::from(width), height: u32::from(height) })
}

fn png_error(error: png::DecodingError) -> MethodError {
    MethodError::new(format!("PNG decode failed: {error}"))
}

/// 8-bit RGBA samples of the (single) PNG frame, as `UPNG.toRGBA8` gave them.
fn decode_png_rgba(bytes: &[u8]) -> Result<(u32, u32, Vec<u8>), MethodError> {
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info().map_err(png_error)?;
    if reader.info().animation_control.is_some_and(|actl| actl.num_frames > 1) {
        return Err(MethodError::new("Animated PNGs are not supported"));
    }
    let mut buf = vec![0u8; reader.output_buffer_size()];
    let frame = reader.next_frame(&mut buf).map_err(png_error)?;
    let samples = &buf[..frame.buffer_size()];
    let pixels = frame.width as usize * frame.height as usize;
    let mut rgba = Vec::with_capacity(pixels * 4);
    match frame.color_type {
        png::ColorType::Rgba => rgba.extend_from_slice(samples),
        png::ColorType::Rgb => samples.chunks_exact(3).for_each(|p| rgba.extend_from_slice(&[p[0], p[1], p[2], 255])),
        png::ColorType::GrayscaleAlpha => samples.chunks_exact(2).for_each(|p| rgba.extend_from_slice(&[p[0], p[0], p[0], p[1]])),
        png::ColorType::Grayscale => samples.iter().for_each(|g| rgba.extend_from_slice(&[*g, *g, *g, 255])),
        png::ColorType::Indexed => return Err(MethodError::new("PNG decode failed: unexpanded palette image")),
    }
    rgba.truncate(pixels * 4);
    Ok((frame.width, frame.height, rgba))
}

pub fn embed_png(doc: &mut Document, bytes: &[u8]) -> Result<Embedded, MethodError> {
    let (width, height, rgba) = decode_png_rgba(bytes)?;
    let mut rgb = Vec::with_capacity(rgba.len() / 4 * 3);
    let mut alpha = Vec::with_capacity(rgba.len() / 4);
    for p in rgba.chunks_exact(4) {
        rgb.extend_from_slice(&p[..3]);
        alpha.push(p[3]);
    }
    let smask = if alpha.iter().any(|a| *a < 255) {
        let dict = dictionary! {
            "Type" => "XObject",
            "Subtype" => "Image",
            "Height" => i64::from(height),
            "Width" => i64::from(width),
            "BitsPerComponent" => 8,
            "ColorSpace" => "DeviceGray",
            "Decode" => vec![Object::Integer(0), Object::Integer(1)],
        };
        Some(doc.add_object(flate(dict, alpha)?))
    } else {
        None
    };
    let mut dict = dictionary! {
        "Type" => "XObject",
        "Subtype" => "Image",
        "BitsPerComponent" => 8,
        "Width" => i64::from(width),
        "Height" => i64::from(height),
        "ColorSpace" => "DeviceRGB",
    };
    if let Some(smask) = smask {
        dict.set("SMask", Object::Reference(smask));
    }
    let id = doc.add_object(flate(dict, rgb)?);
    Ok(Embedded { id, width, height })
}

/// `context.flateStream(contents, dict)`: always Flate-encoded.
pub fn flate(dict: lopdf::Dictionary, contents: Vec<u8>) -> Result<Stream, MethodError> {
    use std::io::Write as _;
    let mut encoder = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
    encoder.write_all(&contents).map_err(|e| MethodError::new(e.to_string()))?;
    let encoded = encoder.finish().map_err(|e| MethodError::new(e.to_string()))?;
    let mut dict = dict;
    dict.set("Filter", "FlateDecode");
    Ok(Stream::new(dict, encoded).with_compression(false))
}
