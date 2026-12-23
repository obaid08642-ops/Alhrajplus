import test from "node:test"; import assert from "node:assert/strict";
import {shardFor,chatDoName,auctionRelayName,DEFAULT_SHARDS} from "../src/shard-router.mjs";
import {searchKey,cacheControl} from "../src/cache-keys.mjs";
import {decide,LIMITS} from "../src/rate-limit.mjs";
import {estimate,SCENARIOS} from "../tools/cost-model.mjs";
test("shard routing stable + isolated + spread",()=>{
  assert.equal(shardFor("EG","listing-1").binding,shardFor("eg","listing-1").binding);
  assert.throws(()=>shardFor("XX","1"));
  const seen=new Set(); for(let i=0;i<8000;i++)seen.add(shardFor("EG",`l-${i}`).index);
  assert.equal(seen.size,DEFAULT_SHARDS.EG); // all 8 EG shards receive traffic
  assert.match(chatDoName("SA","c1"),/^chat:SA:c1$/);
  assert.match(auctionRelayName("EG","a1","u1"),/^auction-relay:EG:a1:[0-7]$/);
});
test("cache: private never shared, search page capped",()=>{
  assert.equal(cacheControl("private"),"private, no-store");
  assert.match(searchKey("EG",{q:" سيارة  ",page:9999}),/\/50\?/);
});
test("rate limit window",()=>{
  assert.equal(decide({count:9,limit:10,windowStartMs:0,nowMs:1000,windowSec:60}).allowed,true);
  assert.equal(decide({count:10,limit:10,windowStartMs:0,nowMs:1000,windowSec:60}).allowed,false);
  assert.equal(decide({count:10,limit:10,windowStartMs:0,nowMs:61000,windowSec:60}).reset,true);
  assert.ok(LIMITS.publish.limit<=10);
});
test("cost model monotonic + sane",()=>{
  const es=SCENARIOS.map(estimate);
  assert.ok(es[0].infraMonthly<es[1].infraMonthly&&es[1].infraMonthly<es[2].infraMonthly);
  assert.ok(es[2].infraMonthly<1000,`10M infra $${es[2].infraMonthly}`);
  assert.equal(es[0].peak.concurrentSessions,72);
});
