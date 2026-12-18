"use strict";
const {T0,runScript}=require("./run-script.cjs");
const steps=[{clock:T0}];
const add=(op,...args)=>steps.push({op,args});
const atomic=(operations,checks)=>add("atomic",{operations,checks});
const set=(key,value,options={})=>({type:"set",key,value,...options});
const incr=(key,by)=>({type:"incr",key,by});
const del=(key)=>({type:"delete",key});
const hset=(key,field,value,ttl)=>({type:"hset",key,field,value,ttl});
const hincr=(key,field,by)=>({type:"hincrby",key,field,by});
const hdel=(key,field)=>({type:"hdel",key,field});
const undef={$ssdb:"undefined"};
const buf={$ssdb:"buffer",base64:"AAEC"};
atomic([]);
atomic([set("stock",5),set("obj",{a:1,b:[2,3]}),set("bin",buf),set("text","5"),set("bad","foo"),set("k",1,{ttl:100}),hset("hash:%","orders",2,120)]);
atomic([incr("stock",-1),set("order",{item:"book"},{ttl:60}),hincr("hash:%","orders"),set("tmp",1),incr("tmp",2),del("missing")],[{key:"stock",equals:5},{key:"order",exists:false},{key:"hash:%",field:"orders",equals:2}]);
add("pttl","k");
atomic([set("k",2,{keepTtl:true}),incr("k",1)]);
add("pttl","k");
atomic([set("k",3,{ttl:200}),set("k",4,{keepTtl:true})]);
add("pttl","k");
atomic([del("k"),set("k",5)]);
add("pttl","k");
atomic([incr("text",2),hdel("hash:%","orders"),hdel("hash:%","orders"),hset("hash:%","orders",9),hincr("hash:%","orders",-2)]);
add("hget","hash:%","orders");
atomic([set("none",true)],[{key:"stock",exists:true},{key:"stock",equals:0}]);
add("get","none");
atomic([set("rollback",true),incr("bad")]);
add("get","rollback");
atomic([set("overflow",9007199254740991),incr("overflow")]);
add("get","overflow");
atomic([set("obj2",true)],[{key:"obj",equals:{b:[2,3],a:1}},{key:"bin",equals:buf}]);
atomic([set("no",true)],[{key:"bin",equals:{type:"Buffer",data:[0,1,2]}}]);
atomic([set("no",true)],[{key:"missing",equals:null}]);
add("cas","absent",undef,"made");
add("cas","absent",undef,"again");
add("cas","obj",{b:[2,3],a:1},{v:4},{ttl:40});
add("cas","obj",{v:0},true);
add("cas","bin",buf,{ok:true});
add("cas","null",undef,null);
add("cas","null",null,"yes");
for (const req of [
 null,{}, {operations:[] ,checks:4},
 {operations:[],checks:[null]}, {operations:[],checks:[{key:"a"}]},
 {operations:[],checks:[{key:"a",exists:1}]},
 {operations:[],checks:[{key:"a",exists:true,equals:1}]},
 {operations:[],checks:[{key:3,exists:false}]},
 {operations:[],checks:[{key:"a",field:3,exists:false}]},
 {operations:[null]}, {operations:[{key:"a",type:"bogus"}]},
 {operations:[{key:"a"}]}, {operations:[set("a",1,{ttl:-1})]},
 {operations:[set("a",1,{ttl:null})]},
 {operations:[set("a",1,{ttl:10,keepTtl:true})]},
 {operations:[incr("a",1.5)]}, {operations:[hset("x",8,1)]}
]) add("atomic",req);
atomic([set("expire",9,{ttl:5})]);
steps.push({clock:T0+5});
atomic([],[{key:"expire",exists:true}]);
add("records");
atomic([set("expire","new",{ttl:15})],[{key:"expire",exists:false}]);
atomic([set("to-delete","old",{ttl:0})]);
atomic([del("to-delete")],[{key:"to-delete",exists:false}]);
add("records");
atomic([hset("h","f","1",20),hincr("h","f",3),hset("h","other",buf,35)]);
add("hget","h","f");
steps.push({clock:T0+40});
add("cas","obj",undef,"reset");
add("get","obj");
add("sweep");
runScript("core-atomic",steps);
