// Chat Durable Object skeleton (Phase 4 builds the real thing).
//
// One DO instance per conversation serializes sends and assigns the server
// sequence (messages.seq); D1 is the durable record and enforces
// UNIQUE(conversation_id, client_msg_id) + UNIQUE(conversation_id, seq).
// This skeleton exists so the wrangler DO binding + migration tag are real
// from Phase 0; it answers 501 honestly instead of pretending chat works.
// The full WhatsApp-grade spec (states, typing, presence, reactions, edit/
// delete windows, offline queue contract, WebRTC call signaling) is the
// Phase 4 checklist in the migration plan.
import type { Env } from './env.ts';
import { notImplemented } from './http.ts';

export class ChatDO implements DurableObject {
  // Phase 4 stores state/env as fields when it uses them; the skeleton
  // only proves the constructor shape the runtime calls.
  constructor(_state: DurableObjectState, _env: Env) {}

  async fetch(_request: Request): Promise<Response> {
    return notImplemented(4, 'chat');
  }
}
