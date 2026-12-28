// Type declarations for src/telegram-username.mjs.
export declare function normalizeTelegramBotUsername(
  value: unknown,
): string | null;
export declare function normalizeTrustedTelegramBotUsername(
  value: unknown,
): string | null;
export declare function clearTelegramUsernameCache(): void;
export declare function resolveTelegramBotUsername(
  env?: {
    TELEGRAM_BOT_TOKEN?: string;
    TELEGRAM_BOT_USERNAME?: string;
  },
  fetchImpl?: typeof fetch,
): Promise<string | null>;
