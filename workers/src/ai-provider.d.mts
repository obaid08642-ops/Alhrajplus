export interface AiProviderKey {
  key: string;
  source: 'gemini' | 'emergent';
}
export interface AiProviderStatus {
  configured: boolean;
  source: 'gemini' | 'emergent' | null;
  providers: string[];
  rotation: string;
  gemini_key_present: boolean;
  emergent_key_present: boolean;
  emergent_proxy_key_present: boolean;
}
export function resolveAiProviderKey(
  env: unknown,
): AiProviderKey | null;
export function aiProviderStatus(env: unknown): AiProviderStatus;
export function aiCandidateOrder(
  env: unknown, config: unknown,
): Array<'gemini' | 'emergent'>;
export function resolveAiProviderKeyWithConfig(
  env: unknown, config: unknown,
): AiProviderKey | null;
export function aiProviderStatusWithConfig(
  env: unknown, config: unknown,
): AiProviderStatus & { admin_disabled: boolean };
export function loadAiConfig(
  db: unknown, country: unknown,
): Promise<Record<string, unknown> | null>;
export function resolveAiProviderForCountry(
  env: unknown, db: unknown, country: unknown,
): Promise<AiProviderKey | null>;
