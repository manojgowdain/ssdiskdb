// Step 14.0: the operations of workload.cjs against several running engines at once.
// Each operation is cut into short slices and the engines take turns, so a change
// in what else the machine is doing reaches every engine alike.
const assert=require("node:assert/strict");
const {execFileSync}=require("node:child_process");
const path=require("node:path");
const {connect}=require("../legacy/node-0.x/dist/cjs/core/index.js");
const targets=JSON.parse(process.env.SSDB_PARITY_TARGETS); // [{name,url,pid}]
const count=Number(process.env.SSDB_BENCH_COUNT||1000);
const slices=10;
const only=process.env.SSDB_PARITY_ROWS?.split(",");
const sample=()=>JSON.parse(execFileSync(process.env.SSDB_BENCH_PYTHON||"python",[path.join(__dirname,"process_sample.py"),...targets.map(t=>String(t.pid))],{encoding:"utf8"}));
const quantile=(sorted,q)=>sorted[Math.min(sorted.length-1,Math.ceil(sorted.length*q)-1)];
const list=(n,f)=>Array.from({length:n},(_,i)=>f(i));
let turn=0;
async function measure(name,operations,operation,parallel=1,items=1){
  if(only&&!only.includes(name))return;
  operations=Math.ceil(operations/slices)*slices;
  const size=operations/slices,before=sample();
  const state=targets.map(()=>({seconds:0,samples:[]}));
  for(let slice=0;slice<slices;slice++,turn++)for(let k=0;k<targets.length;k++){
    // Rotate who goes first, and reverse every other slice.
    const at=(turn+(slice%2?targets.length-k:k))%targets.length,target=targets[at],end=(slice+1)*size;
    const started=performance.now();
    await Promise.all(list(parallel,async worker=>{
      for(let i=slice*size+worker;i<end;i+=parallel){const t=performance.now();await operation(target,i,worker);state[at].samples.push(performance.now()-t);}
    }));
    state[at].seconds+=(performance.now()-started)/1000;
  }
  const after=sample();
  targets.forEach((target,k)=>{
    const {seconds,samples}=state[k];samples.sort((a,b)=>a-b);assert.equal(samples.length,operations);
    // An engine that waits for its turn uses almost no CPU, so its CPU time belongs to its own slices.
    console.log(JSON.stringify({variant:target.name,name,operations,itemsPerOperation:items,concurrency:parallel,seconds,opsPerSecond:operations/seconds,p50Ms:quantile(samples,.5),p95Ms:quantile(samples,.95),p99Ms:quantile(samples,.99),cpuUsPerOp:(after[k].cpu_ms-before[k].cpu_ms)*1000/operations,rssMiB:after[k].rss/1048576}));
  });
}
(async()=>{
  for(const t of targets)t.db=await connect(t.url);
  if(process.env.SSDB_BENCH_SEED==="1"){
    await Promise.all(targets.map(async({db})=>{
      for(let i=0;i<count;i+=100)await db.mset(list(Math.min(100,count-i),j=>["dataset:"+(i+j),{i:i+j,label:"comparison"}]));
      await db.set("recovery-check",{layout:"0.5",n:123});
    }));
  }else{
    for(const {db} of targets)assert.deepEqual(await db.get("recovery-check"),{layout:"0.5",n:123});
    const few=Math.max(200,Math.floor(count/5));
    await measure("get-reopened",count,async({db},i)=>assert.equal((await db.get("dataset:"+i)).i,i));
    for(const {db} of targets)for(let i=0;i<100;i++)await db.get("dataset:"+i);
    await measure("get-hot",count,async({db},i)=>assert.equal((await db.get("dataset:"+(i%100))).i,i%100));
    await measure("get-miss",count,async({db},i)=>assert.equal(await db.get("missing:"+i),undefined));
    await measure("set",count,async({db},i)=>assert.equal(await db.set("write:"+i,{i,label:"comparison"}),1));
    await measure("ttl-set",count,async({db},i)=>assert.equal(await db.set("ttl:"+i,i,{ttl:600000}),1));
    for(const size of [10,100]){
      await measure("mset-"+size,few,async({db},i)=>assert.equal(await db.mset(list(size,j=>["batch:"+size+":"+i+":"+j,j])),size),1,size);
      await measure("mget-"+size,few,async({db},i)=>assert.deepEqual(await db.mget(list(size,j=>"batch:"+size+":"+i+":"+j)),list(size,j=>j)),1,size);
    }
    await measure("scan-page-100",few,async({db})=>assert.equal((await db.scan({prefix:"dataset:",limit:100})).entries.length,100),1,100);
    for(const t of targets)t.clients=await Promise.all(list(8,()=>connect(t.url)));
    await measure("mixed-8-clients",count*2,async({clients},i,worker)=>{const c=clients[worker];if(i%4===0)assert.equal(await c.set("mixed:"+i,i),1);else assert.equal((await c.get("dataset:"+(i%100))).i,i%100);},8);
    await measure("reconnect-get",few*2,async({url},i)=>{const c=await connect(url);try{assert.equal((await c.get("dataset:"+i%count)).i,i%count);}finally{await c.close();}});
    if(!only)for(const {db} of targets)assert.deepEqual(await db.get("write:"+(count-1)),{i:count-1,label:"comparison"});
  }
  for(const t of targets){for(const c of t.clients??[])await c.close();await t.db.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
