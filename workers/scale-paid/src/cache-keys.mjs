// Cache keys + TTL policy. Versioned keys: bump VERSION to invalidate a whole
// class without a purge storm. Private/auth responses are NEVER shared-cached.
export const CACHE_VERSION="v3";
const clean=s=>String(s??"").trim().toLowerCase().replace(/[^a-z0-9\u0600-\u06ff/_-]+/gi,"-").slice(0,120);
export function listingKey(country,id){return `https://cache.alhraj.internal/${CACHE_VERSION}/${clean(country)}/listing/${clean(id)}`}
export function searchKey(country,{q="",city="",cat="",page=1,sort="new"}={}){
  // Normalize Arabic query whitespace; page capped so deep pagination can't mint infinite keys.
  const p=Math.min(Math.max(1,page|0),50);
  return `https://cache.alhraj.internal/${CACHE_VERSION}/${clean(country)}/search/${clean(cat)}/${clean(city)}/${clean(sort)}/${p}?q=${encodeURIComponent(String(q).trim().replace(/\s+/g," "))}`;
}
export function homeKey(country,city=""){return `https://cache.alhraj.internal/${CACHE_VERSION}/${clean(country)}/home/${clean(city)||"all"}`}
// TTLs (seconds): edge s-maxage + stale-while-revalidate absorbs ad spikes.
export const TTL={
  home:{sMaxAge:60,swr:300}, search:{sMaxAge:30,swr:120}, listing:{sMaxAge:120,swr:600},
  taxonomy:{sMaxAge:86400,swr:604800}, staticAsset:{sMaxAge:31536000,immutable:true},
  private:{sMaxAge:0,swr:0}, // auth, chat, coins, admin: no-store
};
export function cacheControl(kind){
  const t=TTL[kind]; if(!t) throw new Error(`unknown cache kind ${kind}`);
  if(kind==="private") return "private, no-store";
  if(t.immutable) return `public, max-age=${t.sMaxAge}, immutable`;
  return `public, max-age=0, s-maxage=${t.sMaxAge}, stale-while-revalidate=${t.swr}`;
}
// Surrogate/tag purge targets on listing edit/delete (purge by tag needs plan support; URL purge always works).
export function purgeTags(country,{listingId,cat,city}={}){const cc=clean(country);const tags=[`${cc}-home`];if(listingId)tags.push(`${cc}-listing-${clean(listingId)}`);if(cat)tags.push(`${cc}-cat-${clean(cat)}`);if(city)tags.push(`${cc}-city-${clean(city)}`);return tags}
