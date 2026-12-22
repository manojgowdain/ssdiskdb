"use strict";
const assert=require("node:assert/strict");
const grpc=require("../../../legacy/node-0.x/node_modules/@grpc/grpc-js");
const {connect}=require("../../../legacy/node-0.x/dist/cjs/core/index.js");
const address=process.env.SSDB_TEST_GRPC;
const opts={grpcTarget:address,apiKey:"ssdb_corpus_app_a_0000000000000001",serverId:"app-a"};
(async()=>{
  const a=await connect(opts);
  const b=await connect({...opts,apiKey:"ssdb_corpus_ipv6_000000000000000002",serverId:"::1"});
  try{
    const stub=a.grpcStub;
    assert.equal(await a.set("key",Buffer.from([0,255])),1);
    assert.deepEqual(await a.get("key"),Buffer.from([0,255]));
    assert.equal(await a.exists("key"),true);
    await b.set("key","other");assert.equal(await b.get("key"),"other");
    assert.equal(await a.incr("counter",2),2);
    assert.equal(await a.expire("counter",60000),true);
    assert(await a.ttl("counter")>0);assert.equal(await a.persist("counter"),true);
    assert.equal(await a.mset([["one",1],["two",2]]),2);
    assert.deepEqual(await a.mget(["one","two","missing"]),[1,2,undefined]);
    assert.equal(await a.mdelete(["one","two"]),2);
    assert.equal(await a.hset("hash","field",7),1);assert.equal(await a.hget("hash","field"),7);assert.equal(await a.hdel("hash","field"),1);
    assert.equal(await a.zset("scores","member",3),1);assert.equal(await a.zget("scores","member"),3);assert.equal(await a.zdel("scores","member"),1);
    await a.set("user:1","a");await a.set("user:2","a2");await b.set("user:1","b");
    let page=await a.getAllKeysPage({limit:1});let keys=page.entries.map(e=>e.key);
    while(page.cursor){page=await a.getAllKeysPage({limit:1,cursor:page.cursor});keys.push(...page.entries.map(e=>e.key));}
    assert(keys.includes("s:user:1")&&keys.includes("s:user:2"));
    assert.equal(await a.get("user:1"),"a");assert.equal(await b.get("user:1"),"b");

    assert((await a.getAllKeys()).length>=4);
    assert.equal(typeof (await a.stats()).reads,"number");
    assert.equal(a.grpcStub,stub);
    const metadata=new grpc.Metadata();metadata.set("authorization","Bearer "+opts.apiKey);metadata.set("x-ssdiskdb-server-id",opts.serverId);
    const raw=(action,request,md=metadata)=>new Promise((resolve,reject)=>stub[action](request,md,(err,res)=>err?reject(err):resolve(res)));
    assert.equal((await raw("scan",{prefix:"user:",limit:10})).entries.length,2);
    assert.equal((await raw("batch",{operations:[{set:{key:"raw",value:{encoding:"JSON",payload:Buffer.from("1")}}},{deleteKey:"counter"}]})).affected,2);
    await assert.rejects(raw("get",{key:"raw"},new grpc.Metadata()),e=>e.code===grpc.status.UNAUTHENTICATED);
    await assert.rejects(raw("mGet",{keys:Array(1001).fill("key")}),e=>e.code===grpc.status.RESOURCE_EXHAUSTED);
    await assert.rejects(raw("handshake",{serverId:"::1"}),e=>e.code===grpc.status.PERMISSION_DENIED);
    await assert.rejects(connect({...opts,apiKey:"wrong"}),/Invalid API key|UNAUTHENTICATED|Authentication required/);
    assert.equal(await a.del("user:1"),1);assert.equal(await a.get("user:1"),undefined);
    assert.equal(await b.get("user:1"),"b");
    await a.flush();assert.equal(await a.get("raw"),undefined);assert.equal(await b.get("user:1"),"b");
    console.log("Typed gRPC operations, auth, limits, persistent stub and scoped pages passed");
  }finally{await a.close();await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
