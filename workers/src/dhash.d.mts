// Type declarations for dhash.mjs (perceptual duplicate-photo hash).
export const NEAR_DUPLICATE_MAX_DISTANCE: number;
export function validDhash(raw: unknown): string | null;
export function dhashFromGray(
  gray: ArrayLike<number> | null | undefined,
): string | null;
export function dhashFromPixels(
  gray: ArrayLike<number> | null | undefined,
  width: unknown, height: unknown,
): string | null;
export function hammingHex(a: unknown, b: unknown): number | null;
export function hashBands(dhash: unknown): string[];
export function anyNearDuplicate(dhashes: unknown): boolean;
