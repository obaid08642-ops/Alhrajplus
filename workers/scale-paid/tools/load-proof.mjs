// Disposable LOCAL load proof (SQLite via node:sqlite). Local != production:
// one VM core, in-memory DBs, no network/edge/D1 replication. It proves query
// shape + index + cache + routing overhead only. Production proof requires a
// staged Cloudflare load test (k6 against staging) before ad spend.
import {DatabaseSync} from "node:sqlite"; import {writeFileSync,mkdirSync} from "node:fs";
import {shardFor,DEFAULT_SHARDS,COUNTRIES} from "../src/shard-router.mjs";
import {searchKey} from "../src/cache-keys.mjs";
const pct=(a,p)=>a[Math.min(a.length-1,Math.floor(a.length*p))];
function bench(name,n,fn){const lat=[];const t0=performance.now();
  for(let i=0;i<n;i++){const s=performance.now();fn(i);lat.push(performance.now()-s)}
  const sec=(performance.now()-t0)/1000;lat.sort((a,b)=>a-b);
  return {name,ops:n,opsPerSec:Math.round(n/sec),p50ms:+pct(lat,.5).toFixed(3),p95ms:+pct(lat,.95).toFixed(3),p99ms:+pct(lat,.99).toFixed(3)}}
// Build 18 country shards x 5,000 listings = 90,000 rows, production-like indexes.
const dbs={};let seeded=0;
for(const cc of COUNTRIES)for(let i=0;i<DEFAULT_SHARDS[cc];i++){
  const db=new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE listings(id TEXT PRIMARY KEY,country TEXT,city TEXT,cat TEXT,price INTEGER,created INTEGER,title TEXT);
    CREATE INDEX ix_search ON listings(country,cat,city,created DESC);
    CREATE INDEX ix_price ON listings(country,cat,price);`);
  const ins=db.prepare("INSERT INTO listings VALUES(?,?,?,?,?,?,?)");
  db.exec("BEGIN");for(let r=0;r<5000;r++){ins.run(`${cc}-${i}-${r}`,cc,`city${r%40}`,`cat${r%30}`,100+(r*37)%90000,1700000000+r,`إعلان ${r}`);seeded++}db.exec("COMMIT");
  dbs[`DB_${cc}_${i}`]=db;
}
const results=[];
results.push(bench("shard-router fnv1a",200_000,i=>shardFor(COUNTRIES[i%7],`listing-${i}`)));
// Indexed search page (20 rows) routed to correct shard — the hot read path.
results.push(bench("indexed search page 20 rows (routed)",20_000,i=>{
  const cc=COUNTRIES[i%7];const db=dbs[shardFor(cc,`listing-${i}`).binding];
  db.prepare("SELECT id,price,title FROM listings WHERE country=? AND cat=? AND city=? ORDER BY created DESC LIMIT 20")
    .all(cc,`cat${i%30}`,`city${i%40}`);}));
// Listing detail by PK.
results.push(bench("listing detail by PK",50_000,i=>{
  const cc=COUNTRIES[i%7];const sh=shardFor(cc,`listing-${i}`);const db=dbs[sh.binding];
  db.prepare("SELECT * FROM listings WHERE id=?").get(`${cc}-${sh.index}-${i%5000}`);}));
// Unindexed scan = the anti-pattern (rows_read explosion) for contrast.
results.push(bench("ANTI-PATTERN unindexed LIKE scan",2_000,i=>{
  dbs.DB_EG_0.prepare("SELECT id FROM listings WHERE title LIKE ? LIMIT 20").all(`%${i%97}%`);}));
// Writes: single-row insert (publish path, queue-absorbed in production).
let wseq=0;results.push(bench("single insert (publish)",10_000,i=>{
  const cc=COUNTRIES[i%7];const db=dbs[shardFor(cc,`new-${i}`).binding];
  db.prepare("INSERT INTO listings VALUES(?,?,?,?,?,?,?)").run(`new-${wseq++}`,cc,"city1","cat1",500,1700000000+i,"جديد");}));
// Edge-cache simulation: Map hit (Cache API analogue) at 90% hit ratio.
const cache=new Map();for(let i=0;i<1000;i++)cache.set(searchKey("EG",{q:`q${i}`,page:1}),"x".repeat(4000));
results.push(bench("cache hit lookup (90% hit mix)",200_000,i=>{
  const k=searchKey("EG",{q:`q${i%1111}`,page:1});cache.get(k);}));
// Queueing model (analytic, not measured): D1 DB is single-threaded; at 1ms
// service time capacity ~1,000 qps/DB. M/M/1 mean latency = 1/(mu-lambda).
function mm1(lambdaPerShard,mu=1000){const rho=lambdaPerShard/mu;
  return {lambdaPerShard:Math.round(lambdaPerShard),utilization:+rho.toFixed(3),
    meanLatencyMs:rho>=1?"UNSTABLE (queue grows)":+(1000/(mu-lambdaPerShard)).toFixed(2)}}
const viralEgRps=1440; // 10M scenario, 10x viral hour, EG=60% of 2,400 Worker rps, if ALL hit D1 uncached
const queueing={assumption:"viral hour EG 1,440 rps reaching D1, 1ms indexed query, mu=1,000 qps per D1",
  oneShard:mm1(viralEgRps), eightShards:mm1(viralEgRps/8),
  eightShardsPlus90pctCache:mm1(viralEgRps*0.1/8)};
const out={date:new Date().toISOString(),node:process.version,seededRows:seeded,shards:Object.keys(dbs).length,
  results,queueing,honestLimits:["Local single-core in-memory SQLite; no network, TLS, edge, D1 replication or DO hibernation measured",
  "Node loop is serial: ops/sec is per-core query-shape capacity, NOT concurrent-user proof",
  "Production gate: k6 staging test at 2x expected peak + D1 rows_read audit before ad spend"]};
mkdirSync(new URL("../results/",import.meta.url),{recursive:true});
writeFileSync(new URL("../results/load-proof.json",import.meta.url),JSON.stringify(out,null,2));
const md=["# إثبات حمل محلي — نتائج فعلية (محلي ≠ إنتاج)\n",`التاريخ: ${out.date} · Node ${out.node} · ${seeded.toLocaleString()} إعلان في ${out.shards} شارد\n`,
"| الاختبار | عملية | عملية/ثانية | p50 ms | p95 ms | p99 ms |","|---|---:|---:|---:|---:|---:|",
...results.map(r=>`| ${r.name} | ${r.ops.toLocaleString()} | ${r.opsPerSec.toLocaleString()} | ${r.p50ms} | ${r.p95ms} | ${r.p99ms} |`),
"\n## نموذج طابور D1 (تحليلي)\n",`افتراض: ${queueing.assumption}\n`,
`- شارد واحد: استخدام ${queueing.oneShard.utilization} ← ${queueing.oneShard.meanLatencyMs}`,
`- 8 شاردات مصر: استخدام ${queueing.eightShards.utilization}، متوسط زمن ${queueing.eightShards.meanLatencyMs}ms`,
`- 8 شاردات + كاش 90%: استخدام ${queueing.eightShardsPlus90pctCache.utilization}، متوسط زمن ${queueing.eightShardsPlus90pctCache.meanLatencyMs}ms`,
"\n## حدود صريحة\n",...out.honestLimits.map(x=>`- ${x}`)].join("\n");
writeFileSync(new URL("../results/load-proof-AR.md",import.meta.url),md+"\n");
console.log(md);
