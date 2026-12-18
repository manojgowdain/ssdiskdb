"use strict";
const {dist}=require("./sdk-dir.cjs");
const {Metrics,renderPrometheus}=require(dist("core/metrics.js"));
const m=new Metrics();
for(const ms of [0.0005,0.1,0.25,1,2,250,10000]) m.recordOperation("get",true,ms,false);
m.recordOperation("set",false,3,true);
m.recordUnsupportedCommand('X"\\\n');
m.recordRead(5);
m.recordWrite(8);
m.recordDelete();
m.recordCleanup(2);
m.recordExpired();
require("node:fs").writeFileSync(require("node:path").join(__dirname,"metrics.txt"),renderPrometheus(m,{
 diskUsageBytes:9,diskFreeBytes:77,cacheEntries:0,cacheBytes:0,cacheEvictions:0,readOnly:false
}));
