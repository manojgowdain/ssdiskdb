// Run the existing Node Redis suites against Rust by replacing only the
// test's embedded-database fixture with an admin-backed database on a temp path.
const {mkdtempSync,readFileSync,rmSync}=require("node:fs");
const path=require("node:path");
const os=require("node:os");
const {spawn,execFileSync}=require("node:child_process");
const {once}=require("node:events");
const readline=require("node:readline");
const root=path.resolve(__dirname,"../../..");
const target=path.join(root,"engine","target");
const suffix=process.platform==="win32"?".exe":"";
const exe=path.join(target,"debug","ssdiskdb-server"+suffix);
const grpcurl=path.join(target,"grpcurl"+suffix);
const {toWire,fromWire}=require(path.join(root,"legacy","node-0.x","dist","cjs","core","wire-json.js"));
async function openDb(t){
    const storagePath=mkdtempSync(path.join(os.tmpdir(),"ssdb-redis-suite-"));
    let child,address,token,respAddress;
    const rpc=(method,body={})=>{
        const stdout=execFileSync(grpcurl,["-plaintext","-import-path",path.join(root,"proto"),"-proto","ssdiskdb/v1/admin.proto","-H","authorization: Bearer "+token,"-d",JSON.stringify(body),address,"ssdiskdb.admin.v1.SSDiskDBAdmin/"+method],{encoding:"utf8",maxBuffer:16*1024*1024});
        return JSON.parse(stdout||"{}");
    };
    const db=new Proxy({
        async startRespServer(options){
            if(child)return respAddress;
            const args=["--path",storagePath,"--host","127.0.0.1","--port","0","--grpc-port","0","--admin-port","0","--resp-host","127.0.0.1","--resp-port","0"];
            if(options.password)args.push("--resp-password",options.password);
            child=spawn(exe,args,{stdio:["ignore","pipe","pipe"],windowsHide:true});
            const lines=readline.createInterface({input:child.stdout});
            let line;
            for await(const l of lines){if(l.includes("SSDiskDB engine started")){line=l;break;}}
            lines.close();
            if(!line)throw Error("Rust engine did not start");
            address=line.match(/admin_address=(127\.0\.0\.1:\d+)/)[1];
            respAddress=line.match(/resp_address=Some\((127\.0\.0\.1:\d+)\)/)[1];
            token=readFileSync(path.join(storagePath,"admin.token"),"utf8").trim();
            return respAddress;
        },
        config:{
            upsertServer(address,{apiKey}){return rpc("UpsertServer",{address,apiKey});},
            toggleServerBlocked(address){return rpc("ToggleServerBlocked",{address});},
        },
        async publish(channel,message){return Number(rpc("Publish",{channel,message}).count||0);},
        async stats(){return fromWire(JSON.parse(rpc("Stats").json));},
        async metricsText(){return rpc("MetricsText").text;},
    },{
        get(target,name){if(name in target)return target[name];if(name==="then")return undefined;
            return async (...args)=>fromWire(JSON.parse(rpc("CallUnscoped",{method:name,argsJson:JSON.stringify(toWire(args)),confirmed:true}).resultJson))
        }
    });
    t.after(async()=>{
        if(child&&child.exitCode===null){
            try{rpc("Shutdown");await Promise.race([once(child,"exit"),new Promise(r=>setTimeout(r,3000))]);}catch{}
            if(child.exitCode===null){child.kill();await once(child,"exit");}
        }
        rmSync(storagePath,{recursive:true,force:true,maxRetries:10,retryDelay:100});
    });
    return {db,storagePath};
}
const helper=require.resolve(path.join(root,"legacy","node-0.x","tests","helpers.cjs"));
require.cache[helper]={id:helper,filename:helper,loaded:true,exports:{openDb}};
