"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs");
const https=require("node:https");
const {connect}=require("../../../legacy/node-0.x/dist/cjs/core/index.js");
const ca=fs.readFileSync(process.argv[2]);
const target=process.argv[3];
const apiKey="ssdb_corpus_app_a_0000000000000001", serverId="app-a";
function rest(path){
  return new Promise((resolve,reject)=>{
    https.get("https://"+target+path,{ca,headers:{"X-Api-Key":apiKey,"X-Server-Id":serverId}},r=>{
      let body="";r.on("data",c=>body+=c);r.on("end",()=>resolve({status:r.statusCode,body:JSON.parse(body)}));
    }).on("error",reject)
  })
}
(async()=>{
  const client=await connect({grpcTarget:target,apiKey,serverId,grpcTls:{rootCert:ca,serverName:"localhost"}});
  try{
    await client.set("ingress:k",{ok:true});
    assert.equal(await client.incr("ingress:n",2),2);
    assert.deepEqual(await client.get("ingress:k"),{ok:true});
    assert.deepEqual(await rest("/v1/get/ingress:k"),{status:200,body:{result:{ok:true}}});
    assert.equal(await client.incrby("ingress:n",3),5);
    let rows=[];for await(const x of client.streamScan({prefix:"ingress:",limit:1}))rows.push(x);
    assert.equal(rows.length,2);
    console.log("TLS ingress: REST, typed and generic gRPC, streamed scan and shared namespace passed");
  }finally{await client.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
