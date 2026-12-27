import {sessionKey,scopeOf,routeAllowed} from "./inspector.mjs";
import {NATIVE_NAME,validateNativeRequest,validateNativeResponse} from "./native-protocol.mjs";
import {LIBRARY_KEY,validateLibrary,changeLibrary} from "./session-library.mjs";
const jobKey=id=>"waymark-job:"+id,captureKey=id=>"waymark-capture:"+id,jobs=new Map();
const metadata=request=>({action:request.action,origin:request.origin,...(request.action==="verify"?{route:request.route}:{})});
let libraryQueue=Promise.resolve();
const reply=(ok,code=null)=>({ok,code});
function validTab(id){return Number.isInteger(id)&&id>=0;}
function storeJob(id,value){return chrome.storage.session.set({[jobKey(id)]:value});}
function cancelJob(id,remove=false){
  const job=jobs.get(id);if(job){jobs.delete(id);clearTimeout(job.timer);try{job.port?.disconnect();}catch{}}
  if(remove)return chrome.storage.session.remove([jobKey(id),captureKey(id)]);
  if(job)return storeJob(id,{status:"cancelled",...metadata(job.request),code:"RUNNER_CANCELLED"});
  return chrome.storage.session.get(jobKey(id)).then(data=>{const old=data[jobKey(id)];if(old?.status==="running"&&!jobs.has(id))return storeJob(id,{...old,status:"cancelled",code:"RUNNER_CANCELLED"});});
}
async function complete(id,job,value){
  if(jobs.get(id)!==job||job.completing)return;
  job.completing=true;clearTimeout(job.timer);
  try{
    const tab=await chrome.tabs.get(id).catch(()=>null),scope=scopeOf(tab?.url);
    if(jobs.get(id)!==job||!tab||tab.status==="loading"||scope?.origin!==job.request.origin)return;
    const record={...value,...metadata(job.request)};
    const changes={[jobKey(id)]:record};
    if(record.status==="completed"&&record.action==="capture")changes[captureKey(id)]=record.result;
    await chrome.storage.session.set(changes);
  }finally{if(jobs.get(id)===job)jobs.delete(id);try{job.port?.disconnect();}catch{}}
}
async function begin(id,raw){
  if(!validTab(id)||jobs.has(id)||jobs.size>=2)return reply(false,"BUSY");
  let request;try{request=validateNativeRequest(raw);}catch{return reply(false,"INVALID_REQUEST");}
  if(!await chrome.permissions.contains({permissions:["nativeMessaging"]}))return reply(false,"PERMISSION_REQUIRED");
  const tab=await chrome.tabs.get(id).catch(()=>null),scope=scopeOf(tab?.url);
  const stored=(await chrome.storage.session.get(sessionKey(id)))[sessionKey(id)];
  if(!tab?.active||tab.status==="loading"||!scope||scope.kind!=="loopback"||scope.origin!==request.origin||!stored||stored.origin!==request.origin||stored.stopped||
     (request.action==="capture"&&(stored.stale||request.start!==scope.path))||
     (request.action==="verify"&&(JSON.stringify(request.route)!==JSON.stringify(stored.route)||!routeAllowed(request.route,stored.excludedPaths??[]))))return reply(false,"ORIGIN_BLOCKED");
  // Reserve before connection; a second popup cannot race the same tab.
  if(jobs.has(id)||jobs.size>=2)return reply(false,"BUSY");
  const job={request,port:null,timer:null};jobs.set(id,job);
  try{
    await storeJob(id,{status:"running",...metadata(request)});
    if(jobs.get(id)!==job)return reply(false,"RUNNER_CANCELLED");
    const port=chrome.runtime.connectNative(NATIVE_NAME);job.port=port;
    job.timer=setTimeout(()=>void complete(id,job,{status:"error",action:request.action,origin:request.origin,code:"RUNNER_TIMEOUT"}).catch(()=>{}),50000);
    port.onMessage.addListener(rawResult=>{
      let value;
      try{value=validateNativeResponse(rawResult,request);}
      catch{void complete(id,job,{status:"error",action:request.action,origin:request.origin,code:"INVALID_RESPONSE"}).catch(()=>{});return;}
      void complete(id,job,value.status==="completed"?{status:"completed",action:request.action,origin:request.origin,result:value.result}:
        {status:"error",action:request.action,origin:request.origin,code:value.code}).catch(()=>{});
    });
    port.onDisconnect.addListener(()=>{void chrome.runtime.lastError;void complete(id,job,{status:"error",action:request.action,origin:request.origin,code:"RUNNER_UNAVAILABLE"}).catch(()=>{});});
    port.postMessage(request);return reply(true);
  }catch{await complete(id,job,{status:"error",action:request.action,origin:request.origin,code:"RUNNER_UNAVAILABLE"}).catch(()=>{});return reply(false,"RUNNER_UNAVAILABLE");}
}
chrome.runtime.onMessage.addListener((message,sender,sendResponse)=>{
  if(sender.id!==chrome.runtime.id||sender.url!==chrome.runtime.getURL("popup.html")||!message||typeof message!=="object")return false;
  if(message.type==="start-native"){
    void begin(message.tabId,message.request).then(sendResponse,()=>sendResponse(reply(false,"RUNNER_UNAVAILABLE")));return true;
  }
  if(message.type==="read-native"&&validTab(message.tabId)){
    const id=message.tabId;void chrome.storage.session.get([jobKey(id),captureKey(id)]).then(async data=>{let value=data[jobKey(id)]??null;if(value?.status==="running"&&!jobs.has(id)){value={...value,status:"error",code:"RUNNER_UNAVAILABLE"};await storeJob(id,value);}return {ok:true,job:value,capture:data[captureKey(id)]??null};}).then(sendResponse,()=>sendResponse(reply(false,"RUNNER_UNAVAILABLE")));return true;
  }
  if(message.type==="cancel-native"&&validTab(message.tabId)){
    void cancelJob(message.tabId).then(()=>sendResponse(reply(true)),()=>sendResponse(reply(false,"RUNNER_UNAVAILABLE")));return true;
  }
  if(message.type==="clear-native"&&validTab(message.tabId)){
    void cancelJob(message.tabId,true).then(()=>sendResponse(reply(true)),()=>sendResponse(reply(false,"RUNNER_UNAVAILABLE")));return true;
  }
  if(message.type==="route-library"&&["save","remove","merge"].includes(message.action)){
    const op=libraryQueue.then(async()=>{const before=validateLibrary((await chrome.storage.local.get(LIBRARY_KEY))[LIBRARY_KEY]??[]);
      const next=changeLibrary(before,message.action,message.item);await chrome.storage.local.set({[LIBRARY_KEY]:next});return reply(true);});
    libraryQueue=op.catch(()=>{});void op.then(sendResponse,()=>sendResponse(reply(false,"LIBRARY_LIMIT")));return true;
  }
  return false;
});
chrome.tabs.onRemoved.addListener(id=>{void cancelJob(id,true).catch(()=>{});void chrome.storage.session.remove(sessionKey(id));});
chrome.tabs.onUpdated.addListener((id,change)=>{
  if(change.status!=="loading")return;
  void cancelJob(id).catch(()=>{});
  const key=sessionKey(id);chrome.storage.session.get(key).then(data=>{if(data[key])return chrome.storage.session.set({[key]:{...data[key],stale:true}});}).catch(()=>{});
});
chrome.permissions.onRemoved.addListener(p=>{if(p.permissions?.includes("nativeMessaging"))for(const id of [...jobs.keys()])void cancelJob(id).catch(()=>{});});
