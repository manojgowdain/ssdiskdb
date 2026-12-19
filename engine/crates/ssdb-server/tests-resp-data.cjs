// Strings, TTL, and hashes from the Redis compatibility scenarios.
const assert=require('node:assert/strict');
const {createClient}=require('../../../node-sdk/node_modules/redis');
(async()=>{
for(const RESP of [2,3]){
 const redis=createClient({url:'redis://127.0.0.1:'+process.argv[2],RESP,socket:{reconnectStrategy:false}});
 await redis.connect();
 try {
 const run=(...args)=>redis.sendCommand(args);
 await redis.flushDb();
 await redis.hSet("h",{a:"1",b:"2"});
 assert.deepEqual({...await redis.hGetAll("h")},{a:"1",b:"2"});
 assert.equal(await redis.get("missing"),null);
 assert.equal(await run("INCRBYFLOAT","f","0.1"),"0.1");
 assert.equal(await run("INCRBYFLOAT","f","0.2"),"0.3");
 await run("SET","str","Hello World");
 assert.equal(await run("GETRANGE","str","-5","-1"),"World");
 assert.equal(await run("SETRANGE","str","6","Redis"),11);
 assert.equal(await run("GETDEL","str"),"Hello Redis");
 assert.equal(await run("GET","str"),null);
 await run("SET","e","v","EXAT",String(Math.floor(Date.now()/1000)+100));
 assert.equal(await run("EXPIRE","e","50","GT"),0);
 assert.equal(await run("EXPIRE","e","500","GT"),1);
 assert.equal(await run("GETEX","e","PERSIST"),"v");
 assert.equal(await run("TTL","e"),-1);
 assert.equal(await run("COPY","e","copy"),1);
 assert.equal(await run("COPY","e","copy"),0);
 assert.equal(await redis.get("copy"),"v");
 await redis.hSet("session","user","7");await redis.expire("session",100);
 await redis.hSet("session","seen","1");await redis.hIncrBy("session","hits",1);
 assert.ok(await redis.ttl("session")>90);
 assert.equal(await redis.hGet("session","hits"),"1");
 await redis.mSet({a:"x",b:"y"});
 assert.deepEqual(await redis.mGet(["a","b","missing"]),["x","y",null]);
 assert.equal(await run("SET","conditional","v","NX"),"OK");
 assert.equal(await run("SET","conditional","other","NX"),null);
 assert.equal(await run("RENAMENX","conditional","renamed"),1);
 console.log("RESP"+RESP+" strings, keys, TTL, hashes passed");
 } finally {redis.destroy();}
}
})().catch(e=>{console.error(e);process.exit(1)});
