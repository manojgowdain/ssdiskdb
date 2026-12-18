"use strict";
// Compare a fresh Node restore with the original dump, including derived rows.
const {dist,root}=require("./sdk-dir.cjs");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {connect}=require(dist("core/index.js"));
(async()=>{
 const corpus=path.join(root,"conformance/corpus");
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"ssdb-restore-reference-"));
 const dir=path.join(tmp,"db");
 try{
 fs.cpSync(path.join(corpus,"v0.5-full"),dir,{recursive:true});
 const db=await connect(dir,{ttl:{cleanupInterval:1e9}});
 const lines=[];
 try{
 await db.restore(path.join(corpus,"backups/v0.5-full.plain.ssdbak"),{mode:"replace"});
 for await(const [k,v] of db.db.iterator({valueEncoding:"buffer"}))lines.push(Buffer.from(k).toString("hex")+"\t"+v.toString("hex"));
 }finally{await db.close();}
 const original=fs.readFileSync(path.join(corpus,"v0.5-full.dump"),"utf8").trim().split(/\r?\n/);
 const missing=original.filter(l=>!lines.includes(l));
 const extra=lines.filter(l=>!original.includes(l));
 console.log({rows:lines.length,missing:missing.map(l=>Buffer.from(l.split("\t")[0],"hex").toString()),extra:extra.length});
 if(extra.length||missing.some(l=>!Buffer.from(l.split("\t")[0],"hex").toString().startsWith("ttl/")))throw Error("Unexpected dump difference");
 fs.writeFileSync(path.join(__dirname,"restore-omitted.json"),JSON.stringify(missing,null,2)+"\n");
 }finally{fs.rmSync(tmp,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1});
