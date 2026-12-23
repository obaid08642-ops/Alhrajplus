// Shard router — Alhrajplus paid scale foundation (no secrets, pure functions)
// Countries are fully isolated (owner rule). Large countries sub-shard by a
// stable hash of listing/user id so no single D1 (single-threaded) is a hotspot.
// Shard counts are config, not code: raise EG/SA counts by adding DBs + a
// dual-write/backfill window; never rehash live data in place without migration.
export const COUNTRIES = ["EG","SA","AE","KW","QA","BH","OM"];
export const DEFAULT_SHARDS = { EG: 8, SA: 4, AE: 2, KW: 1, QA: 1, BH: 1, OM: 1 }; // 18 D1 DBs
// FNV-1a 32-bit: stable across runtimes/deploys (unlike Math.random / locale hash).
export function fnv1a(str){let h=0x811c9dc5;for(let i=0;i<str.length;i++){h^=str.charCodeAt(i);h=Math.imul(h,0x01000193)>>>0}return h>>>0}
export function normalizeCountry(c){const x=String(c||"").toUpperCase();if(!COUNTRIES.includes(x))throw new Error(`unknown country: ${c}`);return x}
export function shardFor(country, entityId, shards=DEFAULT_SHARDS){
  const cc=normalizeCountry(country); const n=shards[cc];
  if(!Number.isInteger(n)||n<1) throw new Error(`bad shard count ${cc}`);
  if(entityId===undefined||entityId===null||entityId==="") throw new Error("entityId required");
  const idx = n===1?0:fnv1a(`${cc}:${entityId}`)%n;
  return { country:cc, index:idx, binding:`DB_${cc}_${idx}`, name:`alhraj-${cc.toLowerCase()}-${idx}` };
}
// Global identity lives in its own small DB (users/auth), country data never joins across shards.
export const GLOBAL_BINDING="DB_GLOBAL";
// Search: denormalized summary rows are fanned out by Queue into per-country
// search shards (read-optimized, rebuildable). Source of truth stays listing shard.
export function searchShardFor(country, shards=DEFAULT_SHARDS){const cc=normalizeCountry(country);return{binding:`DB_SEARCH_${cc}`,name:`alhraj-search-${cc.toLowerCase()}`}}
// Durable Objects: one object per conversation / per auction (never per country).
// Spectators of a hot auction go to read-only relay shards so one DO is not a fan-out bottleneck.
export function chatDoName(country, conversationId){return `chat:${normalizeCountry(country)}:${conversationId}`}
export function auctionDoName(country, auctionId){return `auction:${normalizeCountry(country)}:${auctionId}`}
export function auctionRelayName(country, auctionId, viewerId, relays=8){
  if(!Number.isInteger(relays)||relays<1) throw new Error("relays>=1");
  return `auction-relay:${normalizeCountry(country)}:${auctionId}:${fnv1a(String(viewerId))%relays}`;
}
