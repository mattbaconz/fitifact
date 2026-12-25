/** Reads an `accept` list the way browsers do, and names the photo formats in it. */

/** The engine's names for the formats it knows, with what a file of each kind is called. */
const FORMATS = {
  jpeg: { label: "JPEG", types: ["image/jpeg", "image/jpg", "image/pjpeg"], endings: [".jpg", ".jpeg", ".jpe", ".jfif"] },
  png: { label: "PNG", types: ["image/png", "image/x-png"], endings: [".png"] },
  webp: { label: "WebP", types: ["image/webp"], endings: [".webp"] },
  heif: { label: "HEIC", types: ["image/heic", "image/heif"], endings: [".heic", ".heif"] },
  gif: { label: "GIF", types: ["image/gif"], endings: [".gif"] },
  tiff: { label: "TIFF", types: ["image/tiff"], endings: [".tif", ".tiff"] },
  bmp: { label: "BMP", types: ["image/bmp", "image/x-ms-bmp"], endings: [".bmp"] },
} as const;

export type Format = keyof typeof FORMATS;

export function tokensOf(accept: string | undefined): string[] {
  return (accept ?? "").toLowerCase().split(",").map((token) => token.trim()).filter(Boolean);
}

/** The photo formats an upload takes. An empty list takes everything. */
export function formatsFor(tokens: string[]): Format[] {
  const all = Object.keys(FORMATS) as Format[];
  if (tokens.length === 0 || tokens.some((token) => ["image/*", "*/*", "*"].includes(token))) return all;
  return all.filter((format) => {
    const { types, endings } = FORMATS[format];
    return [...types, ...endings].some((name) => tokens.includes(name));
  });
}

/** Whether a page that reads `accept` literally takes this file. It goes by name and type only. */
export function takesNameOf(file: File, tokens: string[]): boolean {
  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();
  return tokens.length === 0 || tokens.some((token) => {
    if (token === "*/*" || token === "*") return true;
    if (token.startsWith(".")) return name.endsWith(token);
    if (token.endsWith("/*")) return type.startsWith(token.slice(0, -1));
    // Pages also write image/jpg. Browsers never call a photo that, so it means image/jpeg.
    const [format] = formatsFor([token]);
    return type === token || (format !== undefined && type === typeOf(format));
  });
}

export function labelOf(format: Format): string {
  return FORMATS[format].label;
}

export function typeOf(format: Format): string {
  return FORMATS[format].types[0];
}

/** The same name with the ending its format has, in the spelling the upload asks for. */
export function nameAs(format: Format, name: string, tokens: string[]): string {
  const { endings } = FORMATS[format];
  const ending = endings.find((candidate) => tokens.includes(candidate)) ?? endings[0];
  return name.replace(/\.[^.]*$/, "") + ending;
}

/**
 * Lets the picker that this click opens show every photo, so a visitor can choose a HEIC photo in a
 * box for JPEG. The picker reads `accept` during the click, so the box has its own list back before
 * anything else looks at it.
 *
 * Safari is left alone, and so is every browser on an iPhone. Asked for JPEG, Safari's own picker
 * hands over a HEIC photo as a JPEG (webkit.org/b/213347), and iPhones are reported to do the same.
 */
export function offerEveryPhoto(input: HTMLInputElement): void {
  const own = input.accept;
  if (!own || offering.has(input) || formatsFor(tokensOf(own)).length === 0) return;
  // A box that opens the camera has no picker to widen.
  if (input.hasAttribute("capture") || navigator.vendor.startsWith("Apple")) return;
  offering.add(input);
  // Not `image/*`, which would let through an SVG or AVIF that Fitifact can't read. Of the endings only
  // HEIC's, which some computers don't know: one that a phone doesn't know can cost it the photo picker.
  input.accept = [own, ...Object.values(FORMATS).flatMap(({ types }) => types), ...FORMATS.heif.endings].join();
  setTimeout(() => {
    input.accept = own;
    offering.delete(input);
  });
}

/** Boxes in the middle of a click. A second click must not take the widened list for their own. */
const offering = new WeakSet<HTMLInputElement>();
