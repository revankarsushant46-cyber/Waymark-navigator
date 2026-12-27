/** One request per native process. No HTTP listener, shell or arbitrary URLs. */
import {readFile,stat} from "node:fs/promises";
import {parseArtifact,WaymarkError} from "../lib/model.mjs";
import {NATIVE_MAX_BYTES,NATIVE_OPTIONS,validateNativeConfig,validateNativeRequest,validateNativeResponse} from "../lib/native-protocol.mjs";
import {discover,replayRoute} from "../lib/engine.mjs";
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const result=(action,status,value)=>({schema:"waymark.native-result",version:1,action,status,...value});
let started=false,finished=false,buffer=Buffer.alloc(0),adapter=null,abortRun=null,aborted=false;
function frame(value){
  const body=Buffer.from(JSON.stringify(value),"utf8");
  if(body.length>NATIVE_MAX_BYTES)return frame(result(value.action??"capture","error",{code:"RESPONSE_TOO_LARGE"}));
  const header=Buffer.alloc(4);header.writeUInt32LE(body.length);return Buffer.concat([header,body]);
}
function finish(value){
  if(finished)return;finished=true;
  process.stdout.write(frame(value),()=>process.exit(0));
}
async function abort(code){
  aborted=true;
  if(abortRun)abortRun(code);
  if(adapter)await Promise.race([adapter.close().catch(()=>{}),sleep(1500)]);
}
async function run(raw){
  let action="capture",timer;
  try{
    const decoded=parseArtifact(new TextDecoder("utf-8",{fatal:true}).decode(raw));if(decoded?.action==="verify")action="verify";
    const configPath=process.argv[2],caller=process.argv[3];
    if(!configPath||!caller)throw new WaymarkError("FORMAT_INVALID","Missing native host registration.");
    const info=await stat(configPath);if(!info.isFile()||info.size>4096)throw new WaymarkError("FORMAT_INVALID","Invalid host registration file.");
    const config=validateNativeConfig(parseArtifact(await readFile(configPath,"utf8")));
    if(config.extensionOrigin!==caller)throw new WaymarkError("ORIGIN_BLOCKED","Caller does not match host registration.");
    const request=validateNativeRequest(decoded,config);if(aborted)throw new WaymarkError("RUNNER_CANCELLED","Native job stopped.");
    const cancelled=new Promise((_,reject)=>{abortRun=code=>reject(new WaymarkError(code,"Native job stopped."));timer=setTimeout(()=>abortRun("RUNNER_TIMEOUT"),45000);});
    const work=(async()=>{
      if(request.action==="verify"&&request.route.cost+1>NATIVE_OPTIONS.maxRequests)return {schema:"waymark.replay",version:1,status:"stopped",reason:"REQUEST_BUDGET",verifiedSteps:0,lastVerified:null,requests:0};
      const {createBrowserAdapter}=await import("../lib/browser.mjs");
      adapter=await createBrowserAdapter(request.origin,NATIVE_OPTIONS);
      if(finished||aborted){await adapter.close();throw new WaymarkError("RUNNER_CANCELLED","Native job stopped.");}
      return request.action==="capture"?await discover(adapter,{origin:request.origin,start:request.start,maxPages:NATIVE_OPTIONS.maxPages}):await replayRoute(adapter,request.route);
    })();
    const payload=await Promise.race([work,cancelled]);
    const envelope=validateNativeResponse(result(action,"completed",{result:payload}),request);
    if(adapter)await Promise.race([adapter.close().catch(()=>{}),sleep(1500)]);
    finish(envelope);
  }catch(e){
    if(adapter)await Promise.race([adapter.close().catch(()=>{}),sleep(1500)]);
    const code=e instanceof WaymarkError&&["FORMAT_INVALID","ORIGIN_BLOCKED","RUNNER_TIMEOUT","RUNNER_CANCELLED"].includes(e.code)?e.code:"RUNNER_UNAVAILABLE";
    finish(result(action,"error",{code}));
  }finally{clearTimeout(timer);abortRun=null;}
}
process.stdin.on("data",chunk=>{
  if(finished)return;
  if(started){abort("RUNNER_CANCELLED");return;}
  if(buffer.length+chunk.length>NATIVE_MAX_BYTES+4){finish(result("capture","error",{code:"FORMAT_INVALID"}));return;}
  buffer=Buffer.concat([buffer,chunk]);
  if(buffer.length<4)return;
  const length=buffer.readUInt32LE(0);
  if(length<1||length>NATIVE_MAX_BYTES||buffer.length>length+4){finish(result("capture","error",{code:"FORMAT_INVALID"}));return;}
  if(buffer.length===length+4){started=true;const body=buffer.subarray(4);buffer=Buffer.alloc(0);void run(body);}
});
process.stdin.on("end",()=>{if(!started&&!finished)finish(result("capture","error",{code:"FORMAT_INVALID"}));else if(started&&!finished)void abort("RUNNER_CANCELLED");});
process.stdin.on("error",()=>void abort("RUNNER_CANCELLED"));
process.on("SIGTERM",()=>{void abort("RUNNER_CANCELLED").finally(()=>process.exit(0));});
