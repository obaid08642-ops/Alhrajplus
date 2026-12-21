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

export class ChatDO {
  private readonly state: unknown;
  private readonly env: Env;

  constructor(state: unknown, env: Env) {
    this.state = state;
    this.env = env;
    void this.state;
    void this.env;
  }

  async fetch(_request: Request): Promise<Response> {
    return notImplemented(4, 'chat');
  }
}
