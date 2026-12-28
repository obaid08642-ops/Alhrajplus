// Type declarations for src/telegram-username.mjs.
export declare const TELEGRAM_WEBHOOK_URL: string;
export declare function normalizeTelegramBotUsername(
  value: unknown,
): string | null;
export declare function normalizeTrustedTelegramBotUsername(
  value: unknown,
): string | null;
export declare function clearTelegramUsernameCache(): void;
export declare function resolveTelegramBotIdentity(
  env?: {
    TELEGRAM_BOT_TOKEN?: string;
    TELEGRAM_BOT_USERNAME?: string;
  },
  fetchImpl?: typeof fetch,
): Promise<{ username: string | null; verified: boolean }>;
export declare function resolveTelegramBotUsername(
  env?: {
    TELEGRAM_BOT_TOKEN?: string;
    TELEGRAM_BOT_USERNAME?: string;
  },
  fetchImpl?: typeof fetch,
): Promise<string | null>;
export declare function ensureTelegramWebhook(
  env?: {
    TELEGRAM_BOT_TOKEN?: string;
    TELEGRAM_WEBHOOK_SECRET?: string;
  },
  fetchImpl?: typeof fetch,
): Promise<boolean>;
