// Application rate limits (defense in depth behind Cloudflare WAF Rate Limiting).
// Token bucket per key in a Durable Object / KV is the production store; this
// pure decision function is unit-testable and identical in Worker + tests.
export const LIMITS={ // per minute unless noted; tune from real abuse data, not guesses
  search:{limit:120,windowSec:60}, listingView:{limit:300,windowSec:60},
  publish:{limit:10,windowSec:3600}, chatSend:{limit:60,windowSec:60},
  authAttempt:{limit:10,windowSec:900}, upload:{limit:30,windowSec:3600},
  bid:{limit:120,windowSec:60}, report:{limit:20,windowSec:3600},
};
export function decide({count,limit,windowStartMs,nowMs,windowSec}){
  if(nowMs-windowStartMs>=windowSec*1000) return {allowed:true,count:1,retryAfterSec:0,reset:true};
  if(count<limit) return {allowed:true,count:count+1,retryAfterSec:0,reset:false};
  return {allowed:false,count,retryAfterSec:Math.ceil((windowStartMs+windowSec*1000-nowMs)/1000),reset:false};
}
// Key by user when authed, else IP+country. Never key solely by IP for publish
// (shared NAT in EG/Gulf mobile networks would punish whole neighborhoods).
export function limitKey(kind,{userId,ip,country}){return userId?`${kind}:u:${userId}`:`${kind}:ip:${country||"??"}:${ip||"unknown"}`}
