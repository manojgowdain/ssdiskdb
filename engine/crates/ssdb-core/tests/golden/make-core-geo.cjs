"use strict";
const {T0,runScript}=require("./run-script.cjs");
const steps=[{clock:T0}];
const add=(op,...args)=>steps.push({op,args});
const entry=(longitude,latitude,member)=>({longitude,latitude,member});
add("geodist","missing","a","b");
add("geosearch","missing",0,0,1);
add("geoadd","empty",[]);
add("geoadd","world",[entry(0,0,"a"),entry(1,0,"b"),entry(0,1,"c"),entry(-180,85.05112878,"edge"),entry(1,0,"b")]);
for(const unit of ["m","km","mi","other"]){
 add("geodist","world","a","b",unit);
 add("geodist","world","b","b",unit);
 add("geosearch","world",0,0,112/unitScale(unit),unit);
}
function unitScale(u){return u==="m"||u==="other"?0.001:u==="km"?1:1.609344;}
add("geodist","world","a","missing");
add("geosearch","world",0,0,-1);
add("geoadd","world",[entry(2,0,"b"),{member:"d",latitude:1,longitude:0,extra:true}]);
add("geosearch","world",0,0,112,"km");
for(const bad of [entry(181,0,"x"),entry(0,86,"x"),entry("0",0,"x"),entry(0,0,5)])add("geoadd","world",[entry(3,3,"valid"),bad]);
add("geoadd","world",{});
add("pexpire","world",100);
add("geoadd","world",[entry(0,0,"last")]);
add("pttl","world");
steps.push({clock:T0+100});
add("geodist","world","a","b");
add("geosearch","world",0,0,1);
add("geoadd","world",[entry(77.5946,12.9716,"Bangalore"),entry(77.6,13,"near")]);
add("geodist","world","Bangalore","near","km");
runScript("core-geo",steps);
