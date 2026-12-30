// Type declarations for privacy-detect.mjs (classical heuristic
// face/plate region flagging on decoded pixels — advisory only,
// not redaction and not a privacy guarantee; see the .mjs header).
export interface PrivacyRegion {
  /** Relative coordinates in 0..1; x, y is the top-left corner. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Hand-tuned heuristic score in 0..1, not a probability. */
  confidence: number;
}

export interface PrivacyDetectInput {
  width: number;
  height: number;
  /** Luminance samples 0-255, length width*height. Optional if rgb given. */
  gray?: ArrayLike<number> | null;
  /** RGB (or RGBA) samples 0-255, length width*height*3 (or *4). */
  rgb?: ArrayLike<number> | null;
}

export interface PrivacyDetectResult {
  faces: PrivacyRegion[];
  plates: PrivacyRegion[];
  method: 'classical_heuristic';
}

export function detectPrivacyRegions(
  input: PrivacyDetectInput | null | undefined,
): PrivacyDetectResult;
