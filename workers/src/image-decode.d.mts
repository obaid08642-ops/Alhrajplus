// Type declarations for image-decode.mjs (dependency-free
// server-side PNG/JPEG pixel decoding for dHash/redaction).
export const MAX_IMAGE_DIMENSION: number;
export const MAX_IMAGE_PIXELS: number;

export interface DecodedImage {
  width: number;
  height: number;
  /** width*height luma bytes, row-major. */
  gray: Uint8Array;
  /** width*height*3 RGB bytes, row-major. */
  rgb: Uint8Array;
}

/**
 * Decode PNG/JPEG bytes to pixels. Returns null (never throws)
 * for unsupported formats (progressive/CMYK JPEG, WebP, ...),
 * corrupt/truncated data, a declared MIME type contradicting
 * the magic bytes, or dimensions over 4096 per side /
 * 4_194_304 pixels total.
 */
export function decodeImagePixels(
  bytes: Uint8Array | ArrayBuffer,
  mime?: string,
): Promise<DecodedImage | null>;
