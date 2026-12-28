// How a peer is named beside its caret or pointer: one's own other computer by the computer's
// name, another person by a very small picture and their name.

export interface PeerLabel {
  name: string;
  /** Another person's picture, as a `data:` address. */
  picture?: string | null;
  /** Stands in the picture's place while there is none. Missing for one's own computer: it has no picture. */
  letter?: string | null;
}

export const AVATAR_SIZE = 12;

/** Only an image that is there already: a label never makes this page ask another address. */
export const pictureOf = (picture: unknown): string | null =>
  typeof picture === "string" && /^data:image\//i.test(picture) ? picture : null;

export const letterOf = (name: string): string => (Array.from(name.trim())[0] ?? "?").toUpperCase();

/** The small square before the name, or null where there is no person to show. */
export function avatarElement(doc: Document, { picture, letter }: PeerLabel): HTMLElement | null {
  if (!picture && !letter) return null;
  const square = doc.createElement("span");
  square.className = "rp-collab-chip__avatar";
  Object.assign(square.style, {
    display: "inline-flex", flex: "none", alignItems: "center", justifyContent: "center", overflow: "hidden",
    width: `${AVATAR_SIZE}px`, height: `${AVATAR_SIZE}px`, borderRadius: "3px",
    background: "rgba(255, 255, 255, 0.3)", fontSize: "8px", fontWeight: "700", lineHeight: "1",
  });
  const showLetter = () => { square.textContent = letter ?? ""; };
  if (picture) {
    const image = doc.createElement("img");
    image.alt = "";
    image.draggable = false;
    Object.assign(image.style, { width: "100%", height: "100%", objectFit: "cover", margin: "0", maxWidth: "none" });
    image.addEventListener("error", showLetter);
    image.src = picture;
    square.append(image);
  } else showLetter();
  return square;
}

/** The label itself, in the look of the Collaboration UI. */
export function chipElement(doc: Document, label: PeerLabel): HTMLElement {
  const chip = doc.createElement("span");
  chip.className = "rp-collab-chip";
  chip.title = label.name;
  const avatar = avatarElement(doc, label);
  if (avatar) {
    chip.append(avatar);
    chip.style.paddingLeft = "2px";
  }
  const name = doc.createElement("span");
  name.className = "rp-collab-chip__name";
  name.textContent = label.name;
  chip.append(name);
  return chip;
}
