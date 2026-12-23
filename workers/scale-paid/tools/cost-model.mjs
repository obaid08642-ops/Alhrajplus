// Cost model — official Cloudflare rates checked 2026-12-23 (see docs/01).
// Usage-based: $5 Workers Paid minimum is the floor, overages added on top.
// R2 storage uses the announced 2027 rate $0.0185/GB-mo (conservative for a
// new subscription starting 2027-01-01); current rate is $0.015.
const over=(use,included,perMillion)=>Math.max(0,use-included)/1e6*perMillion;
export function estimate(v){
  const s=v.sessions;
  const workerReq=s*12, cpuMs=workerReq*4;
  const d1Read=s*120, d1Write=s*3;
  const doReq=s*2, doGbs=s*5*0.125;           // 5 billable active-sec/session (hibernation), 128MB
  const queueOps=s*0.5*3;                       // 0.5 msg/session x 3 ops (write+read+delete)
  const kvRead=s*2;
  const turnGB=s*0.005*0.3*0.02;                // 0.5% call, 30% relayed, ~20MB egress/call
  const lines={
    workersPaidBase:5,
    workerRequests:over(workerReq,10e6,0.30),
    workerCpu:over(cpuMs,30e6,0.02),
    d1RowsRead:over(d1Read,25e9,0.001),
    d1RowsWritten:over(d1Write,50e6,1.00),
    d1Storage:Math.max(0,v.d1GB-5)*0.75,
    r2Storage:Math.max(0,v.r2GB-10)*0.0185,
    r2ClassA:over(v.r2ClassA,1e6,4.50),
    r2ClassB:over(v.r2ClassB,10e6,0.36),
    durableObjectsReq:over(doReq,1e6,0.15),
    durableObjectsDuration:over(doGbs,400_000,12.50),
    queues:over(queueOps,1e6,0.40),
    kvReads:over(kvRead,10e6,0.50),
    turn:Math.max(0,turnGB-1000)*0.05,
    zonePlan:v.zonePlan, // Pro 25 / Business 250 (monthly billing), separate from Workers Paid
  };
  const infra=Object.entries(lines).filter(([k])=>k!=="zonePlan").reduce((a,[,x])=>a+x,0);
  // Peak concurrency (Little's law): peak day 1.8x avg, peak hour 12% of peak day, 6-min sessions.
  const peakHourSessions=s/30*1.8*0.12, concurrent=peakHourSessions*0.1;
  const peakWorkerRps=peakHourSessions*12/3600;
  return {sessions:s,workerReq,cpuMs,d1Read,d1Write,doReq,doGbs,queueOps,kvRead,turnGB,
    lines,infraMonthly:+infra.toFixed(2),totalMonthly:+(infra+v.zonePlan).toFixed(2),
    per1000Sessions:+(infra/(s/1000)).toFixed(3),
    peak:{concurrentSessions:Math.round(concurrent),workerRps:+peakWorkerRps.toFixed(1),
          burstRpsX5:Math.round(peakWorkerRps*5),viral10xConcurrent:Math.round(concurrent*10),
          viral10xWorkerRps:Math.round(peakWorkerRps*10)}};
}
export const SCENARIOS=[
  {label:"100k",sessions:100_000,d1GB:2,r2GB:200,r2ClassA:200_000,r2ClassB:1_000_000,zonePlan:25},
  {label:"1M",sessions:1_000_000,d1GB:15,r2GB:2_000,r2ClassA:2_000_000,r2ClassB:8_000_000,zonePlan:25},
  {label:"10M",sessions:10_000_000,d1GB:120,r2GB:15_000,r2ClassA:20_000_000,r2ClassB:60_000_000,zonePlan:250},
];
if(import.meta.url===`file://${process.argv[1]}`){
  for(const sc of SCENARIOS){const e=estimate(sc);console.log(sc.label,JSON.stringify(e,null,1))}
}
