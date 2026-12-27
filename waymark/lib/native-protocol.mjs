import {LIMITS,WaymarkError,localOrigin,safePath,validateGraph,validateRoute,ERROR_CODES} from "./model.mjs";
export const NATIVE_NAME="com.waymark.navigator";
export const NATIVE_MAX_BYTES=512*1024;
export const NATIVE_OPTIONS=Object.freeze({maxRequests:48,maxBodyBytes:8*1024*1024,maxNetworkMs:10000,maxPages:16});
const exact=(o,keys)=>o&&typeof o==="object"&&!Array.isArray(o)&&Object.keys(o).sort().join(",")===keys.sort().join(",");
const bad=()=>{throw new WaymarkError("FORMAT_INVALID","Invalid native runner message.");};
export function validateNativeConfig(c){
  if(!exact(c,["schema","version","extensionOrigin","ownedOrigins"])||c.schema!=="waymark.native-config"||c.version!==1||
     typeof c.extensionOrigin!=="string"||!/^chrome-extension:\/\/[a-p]{32}\/$/.test(c.extensionOrigin)||
     !Array.isArray(c.ownedOrigins)||c.ownedOrigins.length<1||c.ownedOrigins.length>4||new Set(c.ownedOrigins).size!==c.ownedOrigins.length)bad();
  c.ownedOrigins.forEach(localOrigin);return c;
}
export function validateNativeRequest(r,config=null){
  if(!r||!["capture","verify"].includes(r.action)||!exact(r,["schema","version","action","ownership","origin",r.action==="capture"?"start":"route"])
     ||r.schema!=="waymark.native"||r.version!==1||r.ownership!=="owned-loopback")bad();
  localOrigin(r.origin);
  if(config&&!validateNativeConfig(config).ownedOrigins.includes(r.origin))throw new WaymarkError("ORIGIN_BLOCKED","Origin not in installed owned-fixture allowlist.");
  if(r.action==="capture")safePath(r.start);
  else{validateRoute(r.route);if(r.route.origin!==r.origin)bad();}
  return r;
}
export function validateNativeResponse(result,request){
  validateNativeRequest(request);
  if(!result||result.schema!=="waymark.native-result"||result.version!==1||result.action!==request.action)bad();
  if(result.status==="error"){
    if(!exact(result,["schema","version","action","status","code"])||!["FORMAT_INVALID","ORIGIN_BLOCKED","RUNNER_TIMEOUT","RUNNER_CANCELLED","RUNNER_UNAVAILABLE","RESPONSE_TOO_LARGE"].includes(result.code))bad();
    return result;
  }
  if(result.status!=="completed"||!exact(result,["schema","version","action","status","result"]))bad();
  const payload=result.result;
  if(request.action==="capture"){
    validateGraph(payload);if(payload.origin!==request.origin||payload.nodes.length>NATIVE_OPTIONS.maxPages||payload.diagnostics.requests>NATIVE_OPTIONS.maxRequests)bad();
  }else{
    if(!exact(payload,["schema","version","status","reason","verifiedSteps","lastVerified","requests"])||
      payload.schema!=="waymark.replay"||payload.version!==1||!["stopped","verified"].includes(payload.status)||
      !ERROR_CODES.includes(payload.reason)||(payload.status==="verified")!==(payload.reason==="NONE")||
      !Number.isSafeInteger(payload.verifiedSteps)||payload.verifiedSteps<0||payload.verifiedSteps>request.route.steps.length||
      !Number.isSafeInteger(payload.requests)||payload.requests<0||payload.requests>NATIVE_OPTIONS.maxRequests)bad();
    if(payload.lastVerified!==null)safePath(payload.lastVerified);
    const expected=payload.verifiedSteps?request.route.steps[payload.verifiedSteps-1].to:request.route.start;
    if((payload.lastVerified!==null&&payload.lastVerified!==expected)||(payload.verifiedSteps>0&&payload.lastVerified===null))bad();
    const minimum=payload.lastVerified===null?0:1+request.route.steps.slice(0,payload.verifiedSteps).reduce((sum,step)=>sum+step.cost,0);
    if(payload.requests<minimum)bad();
    if(payload.status==="verified"&&(payload.lastVerified!==request.route.destination||payload.verifiedSteps!==request.route.steps.length||payload.requests!==request.route.cost+1))bad();
  }
  return result;
}
