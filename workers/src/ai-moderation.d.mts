export const AI_MODERATION_CATEGORIES: string[];
export const AI_RISKY_MIN_SCORE: number;
export const AI_MODERATION_SYSTEM_PROMPT: string;
export function aiModerationBlob(
  title: unknown, description: unknown,
): string;
export interface AiModerationResult {
  score: number;
  categories: string[];
  reason: string;
  risky: boolean;
}
export function parseAiModerationResult(
  text: unknown,
): AiModerationResult | null;
