"use strict";
const fs=require("node:fs");
const path=require("node:path");
const root=path.resolve(__dirname,"../../..");
const spec=require(path.join(root,"api-spec/openapi.json"));
const catalog=require(path.join(root,"legacy/node-0.x/dist/cjs/core/operation-catalog.js"));
const publicOperations=Object.entries(spec.paths).filter(([route,value])=>route==="/v1/"+value.post?.operationId).map(([,value])=>value.post.operationId);
const data=catalog.DATA_OPERATIONS.map(({name,readOnly,requiresConfirmation=false,adminOnly=false})=>({name,readOnly,requiresConfirmation,adminOnly}));
if(data.length!==95||publicOperations.length!==data.length||data.some(o=>!publicOperations.includes(o.name)))throw Error("OpenAPI and Node data catalog differ");
const admin=catalog.ADMIN_OPERATIONS.map(({name,requiresConfirmation=false})=>({name,requiresConfirmation}));
if(admin.length!==17)throw Error("Admin catalog changed");
const output=JSON.stringify({data,admin},null,2)+"\n";
const target=path.join(__dirname,"catalog.json");
if(process.argv.includes("--check")){if(fs.readFileSync(target,"utf8").replace(/\r\n/g,"\n")!==output)throw Error("Rust catalog drift");}
else fs.writeFileSync(target,output);
