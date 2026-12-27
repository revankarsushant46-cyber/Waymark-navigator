import {LIMITS,parseArtifact,validateRoute} from "./model.mjs";
import {sessionKey,scopeOf,newSession,bindRoute,evaluateSession,armManual,inspectDocument} from "./inspector.mjs";
const $=id=>document.getElementById(id);let active=null,scope=null,session=null,observation=null,busy=false;
function message(s,warn=false){$("status").textContent=s;$("status").classList.toggle("warn",warn);}
async function getActive(){
  const [tab]=await chrome.tabs.query({active:true,currentWindow:true});return tab?.id===undefined?null:tab;
}
async function persist(next){await chrome.storage.session.set({[sessionKey(active.id)]:next});session=next;}
function render(){
  $("scope").textContent=session?session.origin:"No bound origin";
  $("import").disabled=!session||session.kind!=="loopback"||session.stopped||!scope||scope.origin!==session.origin;
  const step=session?.route?.steps[session.index];
  $("arm").disabled=!step||!observation||session.stopped||session.stale||session.pending||observation.barrier;
  $("guide").textContent=session?.stopped?"Sequence stopped. Clear this tab session to rebind.":session?.pending?
    "Manually follow "+step.href+". Reopen and inspect the destination. No click or redirect is performed by Waymark.":
    step?"Step "+(session.index+1)+" · observe "+step.from+" then follow "+step.href+" to "+step.to+" manually.":"No route loaded, or final destination observed. Redirect history unverified.";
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
  active=null;scope=null;session=null;observation=null;$("evidence").hidden=true;message("This tab session cleared. Inspect again to bind.");render();
});
(async()=>{try{active=await getActive();scope=scopeOf(active?.url);if(active){const key=sessionKey(active.id);session=(await chrome.storage.session.get(key))[key]??null;}render();}catch{}})();
