// Optional isolated adapter for libheif-js 1.19.8. See ../../public/THIRD_PARTY_NOTICES.md.
export interface DecodedHeic {
  rgba: Uint8Array;
  width: number;
  height: number;
  /** The photo's own color profile. Without it the pixels are already standard sRGB. */
  icc?: Uint8Array;
  /** The file also holds an HDR gain map or depth, which these pixels leave out. */
  extraPictures: boolean;
}

interface HeifImage {
  handle: { $$: { ptr: number } };
  get_width(): number;
  get_height(): number;
  display(
    target: { data: Uint8ClampedArray; width: number; height: number },
    callback: (value: unknown) => void,
  ): void;
  free?: () => void;
}

export function requireSingleHeicImage<T extends { free?: () => void }>(images: T[]): T {
  if (images.length === 1) return images[0];
  if (images.length === 0) {
    throw new HeicDecodeFailure(
      "INSPECTION_UNSUPPORTED",
      "The HEIC file did not contain a decodable image.",
    );
  }
  for (const image of images) image.free?.();
  throw new HeicDecodeFailure(
    "INSPECTION_UNSUPPORTED",
    "Animated or multi-image HEIC files are not supported.",
  );
}

interface LibHeif {
  HeifDecoder: new () => { decode(bytes: Uint8Array): HeifImage[] };
  HEAPU8: Uint8Array;
  _malloc(size: number): number;
  _free(pointer: number): void;
  _heif_image_handle_get_raw_color_profile_size(handle: number): number;
  _heif_image_handle_get_raw_color_profile(result: number, handle: number, out: number): void;
  _heif_image_handle_get_number_of_auxiliary_images(handle: number, filter: number): number;
}

export class HeicDecodeFailure extends Error {
  constructor(
    readonly code: "INSPECTION_LIMIT" | "INSPECTION_UNSUPPORTED" | "EXECUTION_FAILED",
    message: string,
  ) {
    super(message);
  }
}

export function decodedRgbaLength(width: number, height: number, maxPixels: number): number {
  const pixels = width * height;
  if (!Number.isSafeInteger(pixels) || width < 1 || height < 1 || pixels > maxPixels) {
    throw new HeicDecodeFailure(
      "INSPECTION_LIMIT",
      `This HEIC exceeds the ${maxPixels.toLocaleString("en-US")} pixel local processing limit.`,
    );
  }
  return pixels * 4;
}

/** Leaves transparency out of the count of extra pictures, because the main picture includes it. */
const WITHOUT_ALPHA = 2;

/**
 * iPhone photos are in Display P3 and look dull when read as sRGB. libheif-js has no method for the
 * profile, so this calls the C function, which first writes a 12-byte result struct.
 * ponytail: only an embedded ICC profile. A HEIC that just names Display P3 (nclx) reads as sRGB.
 */
function colorProfile(libheif: LibHeif, image: HeifImage): Uint8Array | undefined {
  const handle = image.handle.$$.ptr;
  const size = libheif._heif_image_handle_get_raw_color_profile_size(handle);
  if (size === 0) return undefined;
  const result = libheif._malloc(12 + size);
  try {
    libheif._heif_image_handle_get_raw_color_profile(result, handle, result + 12);
    const succeeded = libheif.HEAPU8.subarray(result, result + 4).every((byte) => byte === 0);
    return succeeded ? libheif.HEAPU8.slice(result + 12, result + 12 + size) : undefined;
  } finally {
    libheif._free(result);
  }
}

export async function decodeSingleHeic(
  bytes: Uint8Array,
  maxDecodedPixels: number,
): Promise<DecodedHeic> {
  const imported = await import("libheif-js/wasm-bundle");
  const libheif = (imported.default ?? imported) as LibHeif;
  if (typeof libheif.HeifDecoder !== "function") {
    throw new HeicDecodeFailure(
      "EXECUTION_FAILED",
      "The approved HEIC decoder build could not be initialized.",
    );
  }
  const image = requireSingleHeicImage(new libheif.HeifDecoder().decode(bytes));
  const width = image.get_width();
  const height = image.get_height();
  let rgbaLength: number;
  try {
    rgbaLength = decodedRgbaLength(width, height, maxDecodedPixels);
  } catch (error) {
    image.free?.();
    throw error;
  }
  const data = new Uint8ClampedArray(rgbaLength);
  let icc: Uint8Array | undefined;
  let extraPictures: boolean;
  try {
    icc = colorProfile(libheif, image);
    extraPictures = libheif._heif_image_handle_get_number_of_auxiliary_images(image.handle.$$.ptr, WITHOUT_ALPHA) > 0;
    await new Promise<void>((resolve, reject) => {
      image.display({ data, width, height }, (displayed) => {
        if (displayed) resolve();
        else {
          reject(
            new HeicDecodeFailure(
              "EXECUTION_FAILED",
              "The HEIC decoder could not produce pixels.",
            ),
          );
        }
      });
    });
  } finally {
    image.free?.();
  }
  return { rgba: new Uint8Array(data.buffer), width, height, icc, extraPictures };
}
