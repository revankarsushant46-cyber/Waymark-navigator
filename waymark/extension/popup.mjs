import {LIMITS,parseArtifact,validateRoute,validateGraph,artifactJSON} from "./model.mjs";
import {sessionKey,scopeOf,newSession,bindRoute,evaluateSession,armManual,inspectDocument,routeAllowed} from "./inspector.mjs";
import {reviewRoute} from "./route-review.mjs";
import {routeLanes,isRejected} from "./routes.mjs";
import {LIBRARY_KEY,validateLibrary,validateBackup,backupLibrary,BACKUP_MAX_BYTES} from "./session-library.mjs";
const $=id=>document.getElementById(id);let active=null,scope=null,session=null,observation=null,busy=false,job=null,capture=null,goal=null,library=[];
function message(s,warn=false){$("status").textContent=s;$("status").classList.toggle("warn",warn);}
async function getActive(){
  const [tab]=await chrome.tabs.query({active:true,currentWindow:true});return tab?.id===undefined?null:tab;
}
async function persist(next){if(!active)throw Error("No tab bound.");await chrome.storage.session.set({[sessionKey(active.id)]:next});session=next;}
function render(){
  $("scope").textContent=session?session.origin:"No bound origin";
  $("import").disabled=!session||session.kind!=="loopback"||session.stopped||!scope||scope.origin!==session.origin;
  const step=session?.route?.steps[session.index];
  $("arm").disabled=!step||!observation||session.stopped||session.stale||session.pending||observation.barrier;
  $("guide").textContent=session?.stopped?"Sequence stopped. Clear this tab session to rebind.":session?.pending?
    "Manually follow "+step.href+". Reopen and inspect the destination. No click or redirect is performed by Waymark.":
    step?"Step "+(session.index+1)+" · observe "+step.from+" then follow "+step.href+" to "+step.to+" manually.":"No route loaded, or final destination observed. Redirect history unverified.";
  $("tab-mode").textContent=session?.kind==="loopback"?"Owned local session":session?.kind==="https"?"Passive HTTPS session":"Current-tab session";
  $("route-export").disabled=!session?.route;$("save").disabled=!session?.route;
  renderRunner();renderLibrary();renderReview();
}
$("inspect").addEventListener("click",async()=>{
  if(busy)return;busy=true;$("inspect").disabled=true;$("reset").disabled=true;$("import").disabled=true;$("arm").disabled=true;$("evidence").hidden=true;observation=null;
  try{
    active=await getActive();scope=scopeOf(active?.url);
    if(!active||!scope){message("Unsupported or unavailable page. Use an explicitly opened HTTPS page or owned loopback fixture.",true);return;}
    const key=sessionKey(active.id),stored=await chrome.storage.session.get(key);session=stored[key]??newSession(scope);
    if(session.origin!==scope.origin||session.kind!==scope.kind||session.stopped){message("This tab has a stopped or different-origin session. Clear it before inspecting.",true);render();return;}
    const needle=$("query").value.trim().slice(0,80);$("query").value="";
    const result=await chrome.scripting.executeScript({target:{tabId:active.id},world:"ISOLATED",func:inspectDocument,args:[{origin:scope.origin,kind:scope.kind,needle}]});
    const after=await chrome.tabs.get(active.id);
    if(after.url!==active.url||after.status==="loading"||!result[0]?.result||result[0].result.mismatch){message("Page changed during inspection. Try again.",true);return;}
    observation=result[0].result;await persist(evaluateSession(session,scope,observation));
    $("counts").textContent=observation.same+" eligible links · "+observation.cross+" cross-origin · "+observation.unsupported+" excluded"+(observation.linkTruncated?" · partial":"");
    $("match").textContent=observation.barrier?"Possible auth/challenge marker observed. Waymark stops its own route.":
      observation.queryChecked?observation.count+" literal match(es) in "+observation.characters+" inspected characters"+(observation.truncated?" (partial)":"")+". Not authentication.":"No text search performed.";
    $("evidence").hidden=false;message(session.stopped?"Sequence stopped: barrier or unexpected/missing route evidence.":"Current tab inspected. Observation only, not a security verdict.",session.stopped);render();
  }catch{message("Inspection unavailable. Open the extension from the tab toolbar and retry.",true);}
  finally{busy=false;$("inspect").disabled=false;$("reset").disabled=false;render();}
});
$("import").addEventListener("click",()=>$("file").click());
$("file").addEventListener("change",async e=>{
  try{
    const file=e.target.files?.[0];if(!file||file.size>LIMITS.artifactBytes||!session||session.kind!=="loopback")return;
    const route=validateRoute(parseArtifact(new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer())));
    await persist(bindRoute(session,route));observation=null;message("Route imported. Inspect its start tab before preparing a step.");render();
  }catch{message("Route import rejected. Use a validated route for this exact owned origin.",true);}
  finally{e.target.value="";}
});
$("arm").addEventListener("click",async()=>{
  if(!active||!scope||!session||!observation)return;
  const now=await chrome.tabs.get(active.id),fresh=await getActive(),stored=(await chrome.storage.session.get(sessionKey(active.id)))[sessionKey(active.id)];if(fresh?.id!==active.id||!stored||stored.stale||now.url!==active.url||now.status==="loading"){message("Tab changed. Re-inspect before a next step.",true);return;}
  await persist(armManual(session,scope,observation));message("Manual next-step guidance only. No navigation was triggered.");render();
});
$("reset").addEventListener("click",async()=>{
  const tab=await getActive();if(tab)await chrome.storage.session.remove(sessionKey(tab.id));
  if(tab)await chrome.runtime.sendMessage({type:"clear-native",tabId:tab.id});
  active=null;scope=null;session=null;observation=null;job=null;capture=null;goal=null;$("evidence").hidden=true;message("This tab session cleared. Inspect again to bind.");render();
});

const E=(tag,text,cls)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(cls)el.className=cls;return el;};
function button(text,fn){const el=E("button",text);el.type="button";el.addEventListener("click",fn);return el;}
function view(name){
  for(const key of ["inspect","runner","routes"]){$("view-"+key).setAttribute("aria-pressed",String(key===name));$(key+"-panel").hidden=key!==name;}
}
for(const key of ["inspect","runner","routes"])$("view-"+key).addEventListener("click",()=>view(key));
const compatible=()=>active&&scope&&session&&scope.kind==="loopback"&&session.origin===scope.origin&&!session.stopped;
function graphFromJob(){
  if(!compatible())return null;
  const graph=capture??(job?.status==="completed"&&job.action==="capture"?job.result:null);
  try{const valid=validateGraph(graph);return valid.origin===session.origin?valid:null;}catch{return null;}
}
function renderRunner(){
  const enabled=!!compatible(),running=job?.status==="running";
  $("capture").disabled=!enabled||!!session?.stale||running||!$("owned").checked;
  $("verify").disabled=!enabled||running||!session?.route||!$("owned").checked;
  $("cancel").disabled=!running;
  const codes={RUNNER_UNAVAILABLE:"Native runner not installed or unavailable. Follow the local setup instructions.",RUNNER_TIMEOUT:"Isolated runner stopped at its time limit.",RUNNER_CANCELLED:"Isolated job cancelled.",ORIGIN_BLOCKED:"Origin does not match the installed owned fixture.",FORMAT_INVALID:"Runner rejected invalid input.",INVALID_RESPONSE:"Runner response rejected.",RESPONSE_TOO_LARGE:"Result exceeds the bounded message size."};
  $("job-status").textContent=!job||job.origin!==session?.origin?"No isolated job started.":running?"Isolated "+job.action+" running… no page in this tab is being navigated.":job.status==="cancelled"?"Isolated job cancelled.":job.status==="error"?(codes[job.code]??"Runner stopped; no fallback attempted."):
    job.action==="verify"?(JSON.stringify(job.route)!==JSON.stringify(session?.route)?"Previous route verification; current route has not been verified.":job.result.status==="verified"?"Route verified in isolated owned fixture · "+job.result.requests+" GETs. Recorded checks only.":"Isolated verification stopped · "+job.result.reason+" · "+job.result.verifiedSteps+" steps"):"Capture "+job.result.diagnostics.status+" · "+job.result.diagnostics.requests+" GETs";
  const graph=graphFromJob();$("capture-result").hidden=!graph;if(!graph)return;
  $("capture-count").textContent=graph.nodes.length+" observed pages · "+graph.edges.length+" edges · "+graph.diagnostics.status;
  const rejected=$("capture-rejections");rejected.replaceChildren();
  for(const row of graph.rejections??[]){const e=E("div",undefined,"result-row");e.append(E("strong",isRejected(row.reason)?"Rejected by checks":"Not observed",isRejected(row.reason)?"blocked":"unknown"),E("code",row.from),E("p",row.reason.replaceAll("_"," ").toLowerCase()+" · "+row.count));rejected.append(e);}
  if(!rejected.childElementCount)rejected.append(E("p","No redacted rejection details recorded."));
  if(!goal&&session?.route?.origin===graph.origin&&graph.nodes.includes(session.route.destination))goal=session.route.destination;
  const filter=$("destination-filter").value.toLowerCase();const destinations=$("destinations");destinations.replaceChildren();
  for(const path of graph.nodes.filter(x=>x.toLowerCase().includes(filter)).sort()){
    const b=button(path,()=>{goal=path;renderRunner();});b.setAttribute("aria-pressed",String(goal===path));destinations.append(b);
  }
  const flags=session.excludedPaths??[],flagList=$("flag-list");flagList.replaceChildren();
  const paths=[...new Set([...graph.nodes,...graph.edges.flatMap(e=>[e.href,...e.redirects])])].sort().slice(0,128);
  for(const path of paths)flagList.append(button((flags.includes(path)?"Unflag ":"Flag ")+path,async()=>{
    if(!session)return;const next=flags.includes(path)?flags.filter(p=>p!==path):[...flags,path];
    if(next.length>31){message("Maximum 31 local document flags.",true);return;}
    const route=session.route&&routeAllowed(session.route,next)?session.route:null;
    await persist({...session,excludedPaths:next,route,index:route?session.index:0,pending:route?session.pending:false});render();
  }));
  const plans=$("planned-routes");plans.replaceChildren();
  if(!goal||!graph.nodes.includes(goal)||!graph.nodes.includes(graph.entry)){plans.append(E("p","Select a destination in the captured graph."));return;}
  const lanes=routeLanes(graph,graph.entry,goal,flags,4);
  if(!lanes.length){plans.append(E("p","No observed eligible route after exclusions."));return;}
  for(const [i,route] of lanes.entries()){
    const row=E("div",undefined,"result-row");
    row.append(E("strong",(i===0?"Shortest observed":"Observed alternate")+" · "+route.cost+" GET hops",i===0?"good":"unknown"),
      E("code",[route.start,...route.steps.flatMap(s=>[s.href,...s.redirects])].join(" → ")),
      button("Use this route",async()=>{try{await persist(bindRoute(session,route));observation=null;message("Saved as this tab’s selected route. Verify it in the isolated runner or guide manually.");render();view("routes");}catch{message("Route selection rejected.",true);}}));
    plans.append(row);
  }
}
$("owned").addEventListener("change",renderRunner);
$("destination-filter").addEventListener("input",renderRunner);
async function startNative(action){
  if(!compatible()||!$("owned").checked)return;
  const request={schema:"waymark.native",version:1,action,ownership:"owned-loopback",origin:scope.origin,...(action==="capture"?{start:scope.path}:{route:session.route})};
  if(action==="verify"&&(!session.route||!routeAllowed(session.route,session.excludedPaths??[])))return;
  try{
    // Direct user gesture; requesting optional permission does not add host access.
    const allowed=await chrome.permissions.request({permissions:["nativeMessaging"]});
    if(!allowed){message("Native permission declined. Passive inspection remains available.",true);return;}
    const reply=await chrome.runtime.sendMessage({type:"start-native",tabId:active.id,request});
    if(!reply?.ok){message("Isolated job not started: "+(reply?.code??"unavailable"),true);return;}
    if(action==="capture")goal=null;message("Isolated job requested. The signed-in tab will not be navigated.");
  }catch{message("Native runner unavailable. Follow the local setup instructions.",true);}
}
$("capture").addEventListener("click",()=>startNative("capture"));
$("verify").addEventListener("click",()=>startNative("verify"));
$("cancel").addEventListener("click",async()=>{if(active)await chrome.runtime.sendMessage({type:"cancel-native",tabId:active.id});});
function download(value,name,compact=false){
  const url=URL.createObjectURL(new Blob([compact?JSON.stringify(value)+"\n":artifactJSON(value)],{type:"application/json"})),a=E("a");a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
$("graph-export").addEventListener("click",()=>{const graph=graphFromJob();if(graph)download(graph,"waymark-capture.json");});
$("route-export").addEventListener("click",()=>{if(session?.route)download(session.route,"route.waymark");});
function renderLibrary(){
  const root=$("saved-routes");root.replaceChildren();
  const matches=library;$("backup-export").disabled=!library.length;
  for(const item of matches){const row=E("div",undefined,"result-row"),actions=E("div",undefined,"actions");
    row.append(E("strong",item.name),E("code",item.route.origin+" · "+item.route.start+" → "+item.route.destination));
    const loadButton=button("Load",async()=>{try{await persist(bindRoute(session,item.route));observation=null;message("Route loaded for this exact local origin.");render();}catch{message("Route blocked by origin or document exclusions.",true);}});loadButton.disabled=!compatible()||item.route.origin!==session?.origin;
    actions.append(loadButton,button("Remove",async()=>{if(confirm("Remove this saved local route?"))await chrome.runtime.sendMessage({type:"route-library",action:"remove",item:item.id});}));
    row.append(actions);root.append(row);}
  if(!matches.length)root.append(E("p","No saved routes."));
}
$("save-route").addEventListener("submit",async event=>{
  event.preventDefault();const name=$("route-name").value.trim();if(!name||!session?.route)return;
  const response=await chrome.runtime.sendMessage({type:"route-library",action:"save",item:{id:crypto.randomUUID(),name,route:session.route}});
  if(response?.ok){$("route-name").value="";message("Route saved on this device.");}else message("Local route library is full or unavailable.",true);
});
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area==="session"&&active){const key="waymark-job:"+active.id;const ck="waymark-capture:"+active.id;if(changes[ck])capture=changes[ck].newValue??null;if(changes[key])job=changes[key].newValue??null;if(changes[ck]||changes[key]){renderRunner();renderReview();}}
  if(area==="local"&&changes[LIBRARY_KEY]){try{library=validateLibrary(changes[LIBRARY_KEY].newValue??[]);}catch{library=[];}renderLibrary();}
});
(async()=>{try{
  active=await getActive();scope=scopeOf(active?.url);
  if(active){const key=sessionKey(active.id);const stored=await chrome.storage.session.get(key);session=stored[key]??null;const state=await chrome.runtime.sendMessage({type:"read-native",tabId:active.id});if(state?.ok){job=state.job;capture=state.capture;}}
  library=validateLibrary((await chrome.storage.local.get(LIBRARY_KEY))[LIBRARY_KEY]??[]);render();
}catch{message("Local session/library unavailable.",true);render();}})();

$("backup-export").addEventListener("click",()=>{if(library.length)download(backupLibrary(library),"waymark-library.json",true);});
$("backup-import").addEventListener("click",()=>$("backup-file").click());
$("backup-file").addEventListener("change",async e=>{
  try{const file=e.target.files?.[0];if(!file||file.size>BACKUP_MAX_BYTES)throw Error("Invalid size");
    const backup=validateBackup(parseArtifact(new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer())));
    if(!confirm("Merge "+backup.items.length+" saved route(s) into this device’s library? Existing routes are not overwritten."))return;
    const result=await chrome.runtime.sendMessage({type:"route-library",action:"merge",item:backup});
    if(!result?.ok)throw Error("Merge rejected");message("Backup merged into this device’s library.");
  }catch{message("Backup rejected: invalid data, conflicting route ID, or library limit. No entries changed.",true);}
  finally{e.target.value="";}
});

let reviewed=null;
function renderReview(){
  reviewed=null;const route=session?.route;
  $("route-review").hidden=!route;$("review-export").disabled=true;$("review-alternate").hidden=true;
  const rows=$("review-steps");rows.replaceChildren();
  if(!route)return;
  $("review-summary").textContent=route.start+" → "+route.destination+" · "+route.cost+" GET hops";
  const graph=graphFromJob();
  if(!graph){$("review-status").textContent="No matching isolated capture. Capture your owned fixture to compare this route.";return;}
  try{reviewed=reviewRoute(route,graph,session.excludedPaths??[]);}catch{$("review-status").textContent="Recorded graph or route is unavailable.";return;}
  const names={matched:"Matched recorded evidence",changed:"Changed document path",inconclusive:"Incomplete evidence"};
  $("review-status").textContent=names[reviewed.status]+" · capture "+reviewed.captureStatus+". Not live reachability or a security verdict.";
  for(const row of reviewed.checks){
    const section=E("div",undefined,"result-row"),status=row.status==="matched"?"Matched":row.status==="changed"?"Changed":"Not observed";
    section.append(E("strong",status,row.status==="changed"?"blocked":row.status==="matched"?"good":"unknown"),
      E("code",row.from+" → "+row.href),
      E("p","Expected: "+[row.expected.href,...row.expected.redirects].join(" → ")),
      E("p",row.observed?"Observed: "+[row.observed.href,...row.observed.redirects].join(" → "):"No matching link recorded."));
    rows.append(section);
  }
  $("review-export").disabled=false;
  $("review-alternate").hidden=!reviewed.candidate;
}
$("review-export").addEventListener("click",()=>{if(reviewed)download(reviewed,"waymark-drift.json");});
$("review-alternate").addEventListener("click",async()=>{
  if(!reviewed?.candidate||!session||!compatible())return;
  try{const candidate=reviewed.candidate;await persist(bindRoute(session,candidate));observation=null;message("Observed alternative selected. Verify explicitly in the isolated runner.");render();}
  catch{message("Alternative no longer matches this session.",true);}
});
