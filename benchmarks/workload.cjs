// The same remote client and operations are used for both servers.
const assert=require("node:assert/strict");
const {execFileSync}=require("node:child_process");
const path=require("node:path");
const {connect}=require("../legacy/node-0.x/dist/cjs/core/index.js");
const count=Number(process.env.SSDB_BENCH_COUNT||1000);
const url=process.env.SSDB_BENCH_URL;
const metricsURL=process.env.SSDB_BENCH_METRICS;
const token=process.env.SSDB_BENCH_TOKEN;
const pid=Number(process.env.SSDB_BENCH_PID);
function processSample(){return JSON.parse(execFileSync(process.env.SSDB_BENCH_PYTHON||"python",[path.join(__dirname,"process_sample.py"),String(pid)],{encoding:"utf8"}));}
async function metricSample(){
  const response=await fetch(metricsURL,{headers:{authorization:"Bearer "+token}});
  if(!response.ok)throw Error("Metrics returned "+response.status);
  const text=await response.text();
  const get=name=>{const m=text.match(new RegExp("^"+name+" ([0-9.eE+-]+)$","m"));return m?Number(m[1]):null;};
  return {hits:get("ssdiskdb_cache_hits_total"),misses:get("ssdiskdb_cache_misses_total")};
}
const quantile=(samples,q)=>samples.slice().sort((a,b)=>a-b)[Math.min(samples.length-1,Math.ceil(samples.length*q)-1)];
const delta=(a,b,field)=>a[field]==null||b[field]==null?null:b[field]-a[field];
async function measure(name,operations,operation,parallel=1,items=1){
  const metricsStart=await metricSample();const before=processSample();const samples=[];
  const start=performance.now();
  await Promise.all(Array.from({length:parallel},(_,worker)=>(async()=>{
    for(let i=worker;i<operations;i+=parallel){const started=performance.now();await operation(i,worker);samples.push(performance.now()-started);}
  })()));
  const elapsed=(performance.now()-start)/1000;
  const after=processSample();const metricsEnd=await metricSample();
  const interval=(after.sample_ns-before.sample_ns)/1e9;
  const hits=delta(metricsStart,metricsEnd,"hits"),misses=delta(metricsStart,metricsEnd,"misses");
  const cpu=delta(before,after,"cpu_ms"),read=delta(before,after,"read_bytes"),write=delta(before,after,"write_bytes");
  console.log(JSON.stringify({name,operations,itemsPerOperation:items,concurrency:parallel,elapsedSeconds:elapsed,opsPerSecond:operations/elapsed,itemsPerSecond:operations*items/elapsed,p50Ms:quantile(samples,.5),p95Ms:quantile(samples,.95),p99Ms:quantile(samples,.99),cacheHitRate:hits+misses>0?hits/(hits+misses):null,cpuPercent:cpu==null?null:cpu/interval/10,rssMiB:after.rss==null?null:after.rss/1048576,readBytesPerSecond:read==null?null:read/interval,writeBytesPerSecond:write==null?null:write/interval,ioKind:after.io_kind,errors:0}));
}
(async()=>{
 const db=await connect(url);const clients=[];
 try{
   const seed=process.env.SSDB_BENCH_SEED==="1";
   if(seed){
      for(let i=0;i<count;i+=100)await db.mset(Array.from({length:Math.min(100,count-i)},(_,j)=>["dataset:"+(i+j),{i:i+j,label:"comparison"}]));
      await db.set("recovery-check",{layout:"0.5",n:123});
      console.log(JSON.stringify({seeded:count}));
      return;
   }
   assert.deepEqual(await db.get("recovery-check"),{layout:"0.5",n:123});
   // Sequential cold application cache after reopening; host disk cache may be warm.
   await measure("get-reopened",count,async i=>assert.equal((await db.get("dataset:"+i)).i,i));
   for(let i=0;i<100;i++)await db.get("dataset:"+i);
   await measure("get-hot",count,async i=>assert.equal((await db.get("dataset:"+(i%100))).i,i%100));
   await measure("get-miss",count,async i=>assert.equal(await db.get("missing:"+i),undefined));
   await measure("set",count,async i=>assert.equal(await db.set("write:"+i,{i,label:"comparison"}),1));
   await measure("ttl-set",count,async i=>assert.equal(await db.set("ttl:"+i,i,{ttl:60000}),1));
   for(const size of [10,100]){
      const requests=Math.max(100,Math.floor(count/size));
      await measure("mset-"+size,requests,async i=>assert.equal(await db.mset(Array.from({length:size},(_,j)=>["batch:"+size+":"+i+":"+j,j])),size),1,size);
      await measure("mget-"+size,requests,async i=>assert.deepEqual(await db.mget(Array.from({length:size},(_,j)=>"batch:"+size+":"+i+":"+j)),Array.from({length:size},(_,j)=>j)),1,size);
   }
   await measure("scan-page-100",100,async()=>assert.equal((await db.scan({prefix:"dataset:",limit:100})).entries.length,100),1,100);
   for(let i=0;i<8;i++)clients.push(await connect(url));
   await measure("mixed-8-clients",count,async(i,worker)=>{const c=clients[worker];if(i%4===0)assert.equal(await c.set("mixed:"+i,i),1);else assert.equal((await c.get("dataset:"+(i%100))).i,i%100);},8);
   await measure("reconnect-get",Math.min(100,count),async i=>{const c=await connect(url);try{assert.equal((await c.get("dataset:"+i)).i,i);}finally{await c.close();}});
   assert.deepEqual(await db.get("write:"+(count-1)),{i:count-1,label:"comparison"});
 } finally{for(const c of clients)await c.close();await db.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
