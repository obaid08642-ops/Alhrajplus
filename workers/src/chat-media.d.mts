// Type declarations for private chat media signing (src/chat-media.mjs).
export declare const CHAT_MEDIA_TTL_MS: number;
export declare function chatMediaKeyOk(key: unknown): boolean;
export declare function signChatMediaUrl(
  key: string | null | undefined,
  mediaId: string,
  variant?: string,
  now?: number,
  country?: string,
): Promise<string | null>;
export declare function verifyChatMediaSignature(
  key: string | null | undefined,
  mediaId: string,
  variant: string,
  exp: number,
  sig: string,
  now?: number,
  country?: string,
): Promise<boolean>;
