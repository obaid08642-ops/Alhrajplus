// Type declarations for the Phase 4 chat/auction/call logic (src/chat.mjs).
export declare const MESSAGE_KINDS: readonly string[];
export declare const TEXT_MAX: number;
export declare const EDIT_WINDOW_MS: number;
export declare const DELETE_FOR_ALL_WINDOW_MS: number;
export declare const TYPING_TTL_MS: number;
export declare const PRESENCE_ONLINE_WINDOW_MS: number;
export declare const CALL_RING_TIMEOUT_MS: number;
export declare const CALL_ACCEPTED_STALE_MS: number;
export declare const SIGNAL_PAYLOAD_MAX: number;
export declare const AUCTION_ANTI_SNIPE_MS: number;
export declare const AUCTION_MAX_EXTENSIONS: number;
export declare const EARLY_MESSAGE_LIMIT: number;
export declare const SAFETY_FLAG_ORDER: readonly string[];
export declare const BLOCK_CODES: readonly string[];
export declare const GUARDIAN_HOLD_SECONDS: number;
export declare const CALL_KINDS: readonly string[];
export declare const CALL_STATES: readonly string[];
export declare const SIGNAL_TYPES: readonly string[];

export interface OfflineQueueContract {
  maxAttempts: number;
  baseDelayMs: number;
  factor: number;
  capDelayMs: number;
  jitter: string;
  retryOn: readonly (string | number)[];
  stopOn: readonly number[];
}
export declare const OFFLINE_QUEUE: OfflineQueueContract;
export declare function nextRetryDelayMs(
  attempt: number,
  random01?: () => number,
): number;
export declare function shouldRetrySend(status: string | number | null | undefined): boolean;

export interface SafetyWarning { code: string; severity: string }
export declare function detectSafetyWarnings(
  text: unknown,
  priorMessageCount?: number,
): SafetyWarning[];
export declare function mergeSafetyWarnings(
  existing: unknown,
  incoming: unknown,
): SafetyWarning[];

export interface BlockVerdict {
  blocked: boolean;
  codes: string[];
  reasons: { ar: string; en: string };
  appeal_hint: { ar: string; en: string };
}
export declare function checkChatBlock(
  text: unknown,
  allowedHosts?: string[],
): BlockVerdict;
export declare function blockErrorDetail(verdict: BlockVerdict): {
  code: string;
  blocked_codes: string[];
  reason_ar: string;
  reason_en: string;
  appeal_hint_ar: string;
  appeal_hint_en: string;
  appeal_path: string;
  edit_and_resend: boolean;
};
export declare function guardianCheck(text: unknown): {
  risk: boolean;
  patterns: { code: string; warning_ar: string }[];
  hold_seconds: number;
  actions: string[];
};

export declare function validateClientMsgId(raw: unknown): string | null;
export interface SendValue {
  client_msg_id: string;
  kind: string;
  text: string;
  media_id: string | null;
  reply_to_id: string | null;
  forwarded_from_id: string | null;
  payload: Record<string, unknown>;
}
export declare function validateSend(
  body: unknown,
): { value: SendValue } | { error: string };
export declare function validateReaction(
  raw: unknown,
): { value: string | null } | { error: string };
export declare function canEditMessage(createdAt: number, nowMs: number): boolean;
export declare function canDeleteForAll(createdAt: number, nowMs: number): boolean;
export declare function advanceWatermark(
  current: number,
  proposed: number,
  lastSeq: number,
): number;
export declare function messageStatus(
  seq: number,
  otherDeliveredSeq: number,
  otherReadSeq: number,
): string;
export declare function syncPlan(
  afterSeq: number,
  serverLastSeq: number,
  pageLimit?: number,
): { from: number; to: number; hasMore: boolean; missing: number };
export declare function isTyping(expiresAt: number | null, nowMs: number): boolean;
export declare function presenceView(
  input: {
    visibility: string;
    isContact: boolean;
    online: boolean;
    lastSeenAt: number | null;
  },
  viewerIsSelf: boolean,
): { online: boolean; last_seen_at: number | null; visible: boolean };

export declare function nextCallState(
  state: string,
  action: string,
  actor: string,
): string | null;
export interface SignalValue {
  type: string;
  client_signal_id: string;
  payload: Record<string, unknown>;
}
export declare function validateSignal(
  body: unknown,
): { value: SignalValue } | { error: string };
export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}
export declare function parseIceServers(rawJson: string | undefined): {
  iceServers: IceServer[];
  turn_configured: boolean;
};

export declare function validateBid(input: {
  amountMinor: number;
  currentPriceMinor: number | null;
  startPriceMinor: number;
  minIncrementMinor: number;
  endsAt: number;
  nowMs: number;
  status: string;
}): { value: { amount_minor: number; minimum_minor: number } }
  | { error: string; minimum_minor?: number };
export declare function extendedEndsAt(
  endsAt: number,
  nowMs: number,
  extensionCount: number,
): number;
export declare function auctionViewState(
  row: {
    status: string;
    ends_at: number;
    reserve_price_minor: number | null;
    current_price_minor: number | null;
  } | null,
  nowMs: number,
): {
  status: string;
  ended: boolean;
  reserve_met: boolean;
  seconds_left: number;
} | null;
