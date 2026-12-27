
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,readFile,mkdir} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath,pathToFileURL} from "node:url";
import {chromium} from "playwright";
import {createFixture,listen,close} from "../examples/fixture.mjs";
test("package and load actual MV3 extension; pure per-tab guard and bounded real DOM observation",{timeout:90000},async()=>{
  const tmp=await mkdtemp(path.join(os.tmpdir(),"waymark-extension-"));
  const dest=path.join(tmp,"extension"),script=fileURLToPath(new URL("../extension/package.mjs",import.meta.url));
  const packaged=spawnSync(process.execPath,[script,dest]);assert.equal(packaged.status,0,packaged.stderr.toString());
  const manifest=JSON.parse(await readFile(path.join(dest,"manifest.json"),"utf8"));
  assert.deepEqual(manifest.permissions,["activeTab","scripting","storage"]);assert.equal(manifest.host_permissions,undefined);assert.equal(manifest.version,"0.9.1");assert.deepEqual(manifest.optional_permissions,["nativeMessaging"]);
  for(const filename of Object.values(manifest.icons)){const icon=await readFile(path.join(dest,filename));assert.equal(icon.subarray(1,4).toString(),"PNG");}
  const {scopeOf,newSession,bindRoute,evaluateSession,armManual,inspectDocument,sessionKey}=await import(pathToFileURL(path.join(dest,"inspector.mjs")));
  const {server}=createFixture(),origin=await listen(server);
  const local=scopeOf(origin+"/"),remote=scopeOf("https://example.test/private?token=synthetic");
  assert.equal(remote.path,null);assert.equal(remote.origin,"https://example.test");assert.equal(scopeOf("http://example.test"),null);
  const second=newSession(remote),first=bindRoute(newSession(local),{schema:"waymark.route",version:1,origin,start:"/",destination:"/docs",steps:[{from:"/",href:"/docs",to:"/docs",redirects:[],cost:1}],cost:1});
  const obs={barrier:false,links:["/docs"]},ready=evaluateSession(first,local,obs),armed=armManual(ready,local,obs);
  const {reviewRoute}=await import(pathToFileURL(path.join(dest,"route-review.mjs")));
  const graph={schema:"waymark.graph",version:1,origin,entry:"/",nodes:["/","/docs","/guide"],edges:[...first.route.steps],diagnostics:{status:"complete",reason:"NONE",requests:3,skipped:0}};
  assert.equal(reviewRoute(first.route,graph).status,"matched");
  const changed={...graph,edges:[{from:"/",href:"/docs",to:"/guide",redirects:["/guide"],cost:2},{from:"/guide",href:"/docs",to:"/docs",redirects:[],cost:1}]};
  const drift=reviewRoute(first.route,changed);
  assert.equal(drift.status,"changed");assert.equal(drift.checks[0].observed.to,"/guide");
  // A second observed direct edge is independent of the now-changed alias.
  const alternative={...changed,edges:[...changed.edges,{from:"/",href:"/guide",to:"/guide",redirects:[],cost:1}]};
  assert.equal(reviewRoute(first.route,alternative).candidate.cost,2);
  assert.equal(reviewRoute(first.route,alternative,["/guide"]).candidate,null);
  assert.equal(reviewRoute(first.route,{...graph,edges:[],diagnostics:{status:"bounded",reason:"PAGE_BUDGET",requests:1,skipped:0}}).status,"inconclusive");
  assert.equal(armed.pending,true);assert.equal(evaluateSession(armed,scopeOf(origin+"/docs"),obs).index,1);
  assert.equal(evaluateSession(armed,local,obs).stopped,true);assert.equal(second.route,null);
  assert.notEqual(sessionKey(11),sessionKey(12));assert.equal(evaluateSession(ready,remote,obs).stopped,true);
  assert.equal(evaluateSession(ready,local,{barrier:true,links:[]}).stopped,true);
  const context=await chromium.launchPersistentContext(path.join(tmp,"profile"),{channel:"chromium",headless:true,args:["--disable-extensions-except="+dest,"--load-extension="+dest]});
  try{
    const worker=context.serviceWorkers()[0]??await context.waitForEvent("serviceworker");
    const id=new URL(worker.url()).host;
    const page=await context.newPage();await page.goto(origin);
    const observation=await page.evaluate(inspectDocument,{origin,kind:"loopback",needle:"Waymark"});
    assert.ok(observation.links.includes("/docs"));assert.ok(observation.count>=1);assert.ok(observation.unsupported>0);
    await page.evaluate(()=>{const f=document.createElement("form");f.textContent="NEVERMATCH";document.body.append(f);const hidden=document.createElement("p");hidden.hidden=true;hidden.textContent="NEVERMATCH";document.body.append(hidden);});
    const filtered=await page.evaluate(inspectDocument,{origin,kind:"loopback",needle:"NEVERMATCH"});
    assert.equal(filtered.count,0);
    const counts=await page.evaluate(inspectDocument,{origin,kind:"https",needle:""});
    assert.deepEqual(counts.links,[]);assert.ok(counts.same>0);
    const popup=await context.newPage();await popup.goto("chrome-extension://"+id+"/popup.html");
    await popup.getByRole("heading",{name:"Waymark."}).waitFor();
    const brand=await popup.evaluate(async()=>{const faces=[...await document.fonts.load('700 28px "DM Sans"'),...await document.fonts.load('400 16px "DM Sans"')];const logo=document.querySelector(".waymark-mark");await logo.decode();return {fonts:faces.map(f=>[f.family,f.status]),logo:logo.naturalWidth,bg:getComputedStyle(document.body).backgroundColor,gradient:getComputedStyle(document.querySelector(".primary")).backgroundImage};});
    assert.ok(brand.fonts.length>=2&&brand.fonts.every(f=>f[0].includes("DM Sans")&&f[1]==="loaded"));assert.ok(brand.logo>0);assert.equal(brand.bg,"rgb(8, 7, 9)");assert.match(brand.gradient,/linear-gradient/);
    assert.equal(await popup.locator("#arm").isDisabled(),true);
    await popup.locator("#view-runner").click();assert.equal(await popup.locator("#capture").isDisabled(),true);
    const denied=await popup.evaluate(async origin=>chrome.runtime.sendMessage({type:"start-native",tabId:999999,request:{schema:"waymark.native",version:1,action:"capture",ownership:"owned-loopback",origin,start:"/"}}),origin);
    assert.equal(denied.code,"PERMISSION_REQUIRED");
    await popup.locator("#view-routes").click();assert.equal(await popup.locator("#save").isDisabled(),true);assert.equal(await popup.locator("#route-review").isHidden(),true);
    const entry={id:"00000000-0000-4000-8000-000000000001",name:"Portable route",route:first.route};
    const backup={schema:"waymark.route-library",version:1,items:[entry]};
    popup.on("dialog",d=>d.accept());
    await popup.locator("#backup-file").setInputFiles({name:"backup.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(backup))});
    await popup.getByText("Portable route",{exact:true}).waitFor();
    assert.equal(await popup.getByRole("button",{name:"Load",exact:true}).isDisabled(),true);
    assert.equal(await popup.locator("#backup-export").isEnabled(),true);
    const conflict={...backup,items:[{...entry,name:"Must not overwrite"}]};
    await popup.locator("#backup-file").setInputFiles({name:"conflict.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(conflict))});
    await popup.getByText(/Backup rejected/).waitFor();
    assert.equal(await popup.getByText("Portable route",{exact:true}).count(),1);
    const current=await worker.evaluate(()=>chrome.storage.local.get("waymark-local-routes-v1"));
    assert.deepEqual(current["waymark-local-routes-v1"],[entry]);
    // Seed a valid, bounded captured graph separately from a verification record.
    const synthetic={schema:"waymark.graph",version:1,origin,entry:"/",nodes:["/","/docs"],edges:first.route.steps,diagnostics:{status:"complete",reason:"NONE",requests:2,skipped:0}};
    const popupTabId=await worker.evaluate(async()=>{const tabs=await chrome.tabs.query({active:true,currentWindow:true});return tabs[0].id;});
    await worker.evaluate(async ({id,graph,route})=>chrome.storage.session.set({["waymark-capture:"+id]:graph,["waymark-job:"+id]:{status:"running",action:"verify",origin:route.origin,route}}),{id:popupTabId,graph:synthetic,route:first.route});
    const recovered=await popup.evaluate(async id=>chrome.runtime.sendMessage({type:"read-native",tabId:id}),popupTabId);
    assert.equal(recovered.job.status,"error");assert.equal(recovered.job.code,"RUNNER_UNAVAILABLE");assert.deepEqual(recovered.capture,synthetic);
    await popup.evaluate(async id=>chrome.runtime.sendMessage({type:"clear-native",tabId:id}),popupTabId);
    const cleared=await popup.evaluate(async id=>chrome.runtime.sendMessage({type:"read-native",tabId:id}),popupTabId);
    assert.equal(cleared.job,null);assert.equal(cleared.capture,null);
    await popup.locator("#view-inspect").click();
    if(process.env.WAYMARK_SCREENSHOTS){await mkdir(process.env.WAYMARK_SCREENSHOTS,{recursive:true});await popup.setViewportSize({width:360,height:740});await popup.screenshot({path:path.join(process.env.WAYMARK_SCREENSHOTS,"extension-popup.png"),fullPage:true});}
    // Actual toolbar invocation requires a real user gesture; exercise extension
    // package loading, worker and popup here, and run the exact DOM function in
    // a real local page. Never grant all-host permissions to make automation pass.
    const tabs=await worker.evaluate(async()=>{const one=await chrome.tabs.create({url:"about:blank"}),two=await chrome.tabs.create({url:"about:blank"});await chrome.storage.session.set({["waymark-tab:"+one.id]:{origin:"one"},["waymark-tab:"+two.id]:{origin:"two"}});await chrome.tabs.remove(one.id);return [one.id,two.id];});
    const values=await worker.evaluate(async ids=>{let v;for(let i=0;i<30;i++){v=await chrome.storage.session.get(ids.map(id=>"waymark-tab:"+id));if(!v["waymark-tab:"+ids[0]])break;await new Promise(r=>setTimeout(r,50));}return v;},tabs);
    assert.equal(values["waymark-tab:"+tabs[0]],undefined);assert.equal(values["waymark-tab:"+tabs[1]].origin,"two");
  }finally{await context.close();await close(server);await rm(tmp,{recursive:true,force:true});}
});
