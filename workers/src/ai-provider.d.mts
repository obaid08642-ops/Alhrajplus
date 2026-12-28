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
