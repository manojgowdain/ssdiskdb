"use strict";
const {spawnSync} = require("node:child_process");
const assert = require("node:assert/strict");
const path = require("node:path");
const requests = [
  {op:"set",args:["k",42,{ttl:100}]},
  {op:"get",args:["k"]},
  {op:"get",args:["k"],now:1700000000100},
  {op:"restore",args:["not-allowed"]},
  {op:"set",args:["x",{$ssdb:"buffer",base64:"AP8="}]},
  {op:"get",args:["x"]},
  {op:"$dump"},
  {op:"$catalog"}
];
const run=spawnSync(process.execPath,[path.join(__dirname,"node-driver.cjs")],{
  input:requests.map(r=>JSON.stringify(r)).join("\n"),encoding:"utf8"
});
assert.equal(run.status,0,run.stderr);
const rows=run.stdout.trim().split("\n").map(line=>JSON.parse(line));
assert.equal(rows.length,requests.length);
assert.deepEqual(rows.slice(0,6),[
  {ok:1},{ok:42},{ok:{$ssdb:"undefined"}},{error:"TypeError: Unknown data operation"},
  {ok:1},{ok:{$ssdb:"buffer",base64:"AP8="}}
]);
assert.equal(rows[6].ok.length,3);
assert(rows[6].ok.includes("733a78\t000100ff"));
assert(rows[7].ok.some(([name])=>name==="rateLimit"));
console.log(rows.length,"responses,",rows[7].ok.length,"data operations");
