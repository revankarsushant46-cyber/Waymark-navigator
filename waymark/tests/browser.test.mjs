import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {mkdtemp,readFile,rm,mkdir} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright";
import {createFixture,listen,close} from "../examples/fixture.mjs";
import {createBrowserAdapter} from "../lib/browser.mjs";
import {discover,replayRoute} from "../lib/engine.mjs";
import {findRoute,validateGraph,validateRoute} from "../lib/model.mjs";
import {createWorkspaceServer} from "../lib/workspace-server.mjs";

test("actual Chromium isolated discovery, redirect graph, replay, and stop conditions",{timeout:90000},async()=>{
  let trapHits=0;const trap=http.createServer((_req,res)=>{trapHits++;res.end("trap");});
  const other=await listen(trap),{server,state}=createFixture({otherOrigin:other}),origin=await listen(server);
  let adapter;
  async function fresh(){await adapter?.close();adapter=await createBrowserAdapter(origin);return adapter;}
  try{
    const g=await discover(await fresh(),{origin,start:"/"});
    assert.equal(g.diagnostics.status,"complete");
    assert.equal(g.version,2);assert.ok(g.rejections.some(r=>r.reason==="OFF_ORIGIN"));assert.ok(g.rejections.some(r=>r.reason==="INTERACTION_EXCLUDED"));
    assert.ok(g.rejections.every(r=>Object.keys(r).sort().join(",")==="count,from,reason"));
    assert.ok(!JSON.stringify(g.rejections).includes("secret="));
    assert.deepEqual([...g.nodes].sort(),["/","/docs","/guide","/quick-start","/reference","/tutorial"]);
    assert.deepEqual(g.edges.find(e=>e.href==="/old-guide").redirects,["/moved-guide","/guide"]);
    assert.ok(g.edges.some(e=>e.from==="/tutorial"&&e.to==="/docs"));
    assert.equal(findRoute(g,"/","/guide").cost,2);
    const route=findRoute(g,"/","/guide");
    assert.equal((await replayRoute(await fresh(),route)).status,"verified");
    assert.equal(state.effects,0);assert.equal(trapHits,0);
    assert.ok(state.events.every(e=>e.method==="GET"&&!e.hasCookie&&!e.hasAuthorization));

    state.guidePresent=false;state.events.length=0;
    const missing=await replayRoute(await fresh(),route);
    assert.equal(missing.reason,"MISSING_LINK");assert.equal(missing.lastVerified,"/docs");
    assert.ok(!state.events.some(e=>e.path==="/guide"));
    state.guidePresent=true;
    const alias={schema:"waymark.route",version:1,origin,start:"/",destination:"/guide",cost:3,
      steps:[g.edges.find(e=>e.href==="/old-guide")]};
    state.redirectTarget="/tutorial";state.events.length=0;
    const changed=await replayRoute(await fresh(),alias);
    assert.equal(changed.reason,"DESTINATION_CHANGED");assert.equal(changed.lastVerified,"/");
    assert.ok(!state.events.some(e=>e.path==="/tutorial"),"unverified redirect must not be requested");state.redirectTarget="/guide";

    for(const [url,code]of [["/test-off-origin","OFF_ORIGIN"],["/test-auth-page","AUTH_REQUIRED"],
          ["/test-challenge-page","CHALLENGE"],["/test-restricted","AUTH_REQUIRED"],["/test-rate","RATE_LIMITED"]]){
      const current=await fresh();
      await assert.rejects(current.visit(url),e=>e.code===code);
    }
    const refresh=await fresh();
    await assert.rejects(refresh.visit("/test-refresh"),e=>["META_REFRESH","UNSOLICITED_NAVIGATION"].includes(e.code));
    const popup=await (await fresh()).visit("/test-popup");
    assert.deepEqual(popup.links,[]);assert.equal(state.effects,0);assert.equal(trapHits,0);
  }finally{await adapter?.close();await close(server);await close(trap);}
});

test("actual CLI discovers, plans and verifies a route from artifact files",{timeout:90000},async()=>{
  const {server,state}=createFixture(),origin=await listen(server);
  const tmp=await mkdtemp(path.join(os.tmpdir(),"waymark-cli-"));
  const cli=fileURLToPath(new URL("../cli.mjs",import.meta.url));
  const run=args=>new Promise((resolve,reject)=>{
    const p=spawn(process.execPath,[cli,...args],{cwd:tmp});
    let stdout="",stderr="";
    p.stdout.on("data",c=>stdout+=c);p.stderr.on("data",c=>stderr+=c);
    p.once("error",reject);p.once("exit",code=>resolve({code,stdout,stderr}));
  });
  try{
    const invalid=await run(["discover","--origin",origin,"--start","/","--out","graph.json"]);
    assert.equal(invalid.code,2);assert.equal(state.events.length,0);
    const crawl=await run(["discover","--origin",origin,"--start","/","--owned-local","--out","graph.json"]);
    assert.equal(crawl.code,0,crawl.stderr);
    validateGraph(JSON.parse(await readFile(path.join(tmp,"graph.json"),"utf8")));
    const plan=await run(["plan","--graph","graph.json","--from","/","--to","/guide","--out","guide.waymark"]);
    assert.equal(plan.code,0,plan.stderr);
    const route=validateRoute(JSON.parse(await readFile(path.join(tmp,"guide.waymark"),"utf8")));
    assert.equal(route.cost,2);
    const replay=await run(["replay","--origin",origin,"--owned-local","--route","guide.waymark","--out","verified.json"]);
    assert.equal(replay.code,0,replay.stderr);assert.equal(JSON.parse(replay.stdout).status,"verified");
    const requests=state.events.length;
    const tooFew=await run(["replay","--origin",origin,"--owned-local","--route","guide.waymark","--max-requests","2"]);
    assert.equal(tooFew.code,2,tooFew.stderr);assert.equal(JSON.parse(tooFew.stdout).requests,0);assert.equal(state.events.length,requests);
    const bodyLimit=await run(["discover","--origin",origin,"--start","/","--owned-local","--out","body-limit.json","--max-body-bytes","1"]);
    assert.equal(bodyLimit.code,2,bodyLimit.stderr);assert.equal(JSON.parse(bodyLimit.stdout).diagnostics.reason,"BODY_BUDGET");
    assert.equal(state.events.length,requests+1);
    state.events.length=requests;
    const analysis=await run(["contingency","--graph","graph.json","--from","/","--to","/guide","--out","contingency.json"]);
    assert.equal(analysis.code,0,analysis.stderr);assert.equal(JSON.parse(analysis.stdout).cases.find(c=>c.path==="/docs").cost,3);
    const alternate=await run(["plan","--graph","graph.json","--from","/","--to","/guide","--avoid-path","/docs","--out","alternate.waymark"]);
    assert.equal(alternate.code,0,alternate.stderr);assert.equal(JSON.parse(alternate.stdout).cost,3);
    const audit=await run(["audit","--graph","graph.json","--route","guide.waymark","--out","audit.json"]);
    assert.equal(audit.code,0,audit.stderr);assert.equal(JSON.parse(audit.stdout).status,"matched");
    assert.equal(state.events.length,requests,"offline audit must not issue network requests");
    const budget=await run(["discover","--origin",origin,"--start","/","--owned-local","--out","limited.json","--max-requests","1"]);
    assert.equal(budget.code,0,budget.stderr);assert.equal(JSON.parse(budget.stdout).diagnostics.reason,"REQUEST_BUDGET");
    assert.equal(state.events.length,requests+1);
    state.events.length=requests;
    const collision=await run(["discover","--origin",origin,"--start","/","--owned-local","--out","graph.json"]);
    assert.equal(collision.code,2);assert.equal(state.events.length,requests);
    assert.equal(state.effects,0);
  }finally{await close(server);await rm(tmp,{recursive:true,force:true});}
});

test("real workspace import, graph selection, route export and small viewport",{timeout:45000},async()=>{
  const server=createWorkspaceServer(),origin=await listen(server);
  const browser=await chromium.launch({headless:true});const context=await browser.newContext({viewport:{width:1440,height:900},acceptDownloads:true});
  const page=await context.newPage();
  try{
    await page.goto(origin);
    await page.getByText("Illustrative example",{exact:true}).waitFor();
    const brand=await page.evaluate(async()=>{
      const faces=[...await document.fonts.load('700 28px "DM Sans"'),...await document.fonts.load('400 16px "DM Sans"')];
      const logo=document.querySelector(".waymark-mark"),primary=document.querySelector(".primary");
      await logo.decode();return {fonts:faces.map(f=>[f.family,f.status]),logo:logo.naturalWidth,bg:getComputedStyle(document.body).backgroundColor,gradient:getComputedStyle(primary).backgroundImage};
    });
    assert.ok(brand.fonts.length>=2&&brand.fonts.every(f=>f[0].includes("DM Sans")&&f[1]==="loaded"));
    assert.ok(brand.logo>0);assert.equal(brand.bg,"rgb(8, 7, 9)");assert.match(brand.gradient,/linear-gradient/);
    assert.equal(await page.locator("#cost").textContent(),"2");
    assert.equal(await page.locator("#page-count").textContent(),"6");
    assert.equal(await page.locator("#metric-pages").textContent(),"6");
    assert.equal(await page.locator("#metric-cost").textContent(),"2");
    assert.equal(await page.locator("#metric-links").textContent(),(await page.locator("#edge-count").textContent()).split(" ")[0]);
    assert.equal(await page.locator("#metric-requests").textContent(),(await page.locator("#request-count").textContent()).split(" ")[0]);
    await page.locator('.sidebar nav a[href="#saved"]').click();await page.locator('.sidebar nav a[href="#saved"][aria-current="location"]').waitFor();
    await page.locator('.sidebar nav a[href="#overview"]').click();await page.locator('.sidebar nav a[href="#overview"][aria-current="location"]').waitFor();
    await page.locator("#trace").click();
    await page.getByText(/Search complete · 2 GET hops/).waitFor();
    assert.ok(await page.locator("#graph .settled").count()>1);
    await page.locator("#preset-name").fill("Fixture preference");
    await page.locator("#preset-save").click();
    await page.getByText("Fixture preference",{exact:true}).waitFor();
    await page.locator("#presets").getByRole("button",{name:"Flag",exact:true}).click();
    await page.getByText(/Flagged for review/).waitFor();
    await page.reload();await page.getByText("Fixture preference",{exact:true}).waitFor();
    await page.locator("#presets").getByRole("button",{name:"Load",exact:true}).click();
    assert.equal(await page.locator("#cost").textContent(),"2");
    await page.locator("#example").click();
    await page.getByText("Illustrative example",{exact:true}).waitFor();
    const scenarioRequests=[];page.on("request",req=>scenarioRequests.push(req.url()));
    await page.getByRole("button",{name:"Simulate unavailable /docs",exact:true}).click();
    assert.equal(await page.locator("#cost").textContent(),"3");
    assert.match(await page.locator("#contingency-status").textContent(),/Simulating unavailable \/docs/);
    await page.getByRole("button",{name:"Simulate unavailable /guide",exact:true}).click();
    assert.equal(await page.locator("#cost").textContent(),"—");assert.equal(await page.locator("#metric-cost").textContent(),"—");
    assert.equal(await page.locator("#export").isDisabled(),true);
    await page.locator("#contingency-reset").click();assert.equal(await page.locator("#cost").textContent(),"2");
    assert.deepEqual(scenarioRequests,[]);
    const contingencyDownload=page.waitForEvent("download");
    await page.locator("#contingency-export").click();
    const sensitivity=JSON.parse(await readFile(await (await contingencyDownload).path(),"utf8"));
    assert.equal(sensitivity.cases.find(c=>c.path==="/docs").extraCost,1);
    assert.equal(await page.locator("#graph .graph-node").count(),7);
    await page.getByText("Selected · recorded checks passed · 2 GET hops",{exact:true}).waitFor();
    await page.getByText("Observed alternate · 3 GET hops",{exact:true}).waitFor();
    const desktopAllVisible=await page.evaluate(()=>{const view=document.querySelector("#map-scroll").getBoundingClientRect();return [...document.querySelectorAll("#graph .graph-node rect")].every(n=>{const b=n.getBoundingClientRect();return b.left>=view.left-1&&b.right<=view.right+1;});});assert.equal(desktopAllVisible,true);
    assert.ok(await page.locator(".blocked-evidence").count()>0);
    assert.ok(await page.locator(".unknown-evidence").count()>0);
    await page.locator(".flag-drawer summary").click();
    await page.getByRole("button",{name:"Flag /docs",exact:true}).click();
    assert.equal(await page.locator("#cost").textContent(),"3");
    await page.getByText("Excluded by your scenario / flag · 2 GET hops",{exact:true}).waitFor();
    await page.getByRole("button",{name:"Unflag /docs",exact:true}).click();
    assert.equal(await page.locator("#cost").textContent(),"2");
    await page.locator(".flag-drawer summary").click();
    assert.deepEqual(scenarioRequests,[]);
    await page.getByRole("button",{name:"Set destination",exact:true}).click();
    await page.locator("#nodes").getByRole("button",{name:"Set destination to /tutorial",exact:true}).click();
    assert.equal(await page.locator("#cost").textContent(),"3");
    const promise=page.waitForEvent("download");
    await page.getByRole("button",{name:"Export .waymark"}).click();
    const download=await promise;
    const route=validateRoute(JSON.parse(await readFile(await download.path(),"utf8")));
    assert.equal(route.destination,"/tutorial");assert.equal(route.cost,3);
    await page.locator("#file").setInputFiles({name:"bad.json",mimeType:"application/json",buffer:Buffer.from('{"schema":"bad"}')});
    await page.getByText(/Graph import rejected/).waitFor();
    assert.equal(await page.locator("#cost").textContent(),"3");
    const requests=[];page.on("request",req=>requests.push(req.url()));
    const originalGraph=JSON.parse(await readFile(new URL("../workspace/example.json",import.meta.url),"utf8"));
    const auditInput={name:"original.waymark",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(route))};
    await page.locator("#route-file").setInputFiles(auditInput);
    await page.getByText("Matched against this capture only.",{exact:false}).waitFor();
    const altered={...originalGraph,edges:originalGraph.edges.filter(e=>!(e.from===route.steps[0].from&&e.href===route.steps[0].href))};
    await page.locator("#file").setInputFiles({name:"new.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(altered))});
    await page.getByText(/Inconclusive: the current capture/).waitFor();
    assert.ok(await page.locator("#audit-plan").isEnabled());
    await page.locator("#audit-plan").click();
    assert.equal(await page.locator("#destination").textContent(),route.destination);
    const auditDownload=page.waitForEvent("download");
    await page.locator("#audit-export").click();
    const report=JSON.parse(await readFile(await (await auditDownload).path(),"utf8"));
    assert.equal(report.status,"inconclusive");assert.ok(report.candidate);
    assert.deepEqual(requests,[],"graph and route import / audit must be browser local");
    await page.locator("#file").setInputFiles({name:"original.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(originalGraph))});
    await page.getByText("Matched against this capture only.",{exact:false}).waitFor();
    // The example fetch must never overwrite a graph chosen while it was in flight.
    let release,requested;
    const waiting=new Promise(resolve=>{requested=resolve;});
    const hold=new Promise(resolve=>{release=resolve;});
    await page.route("**/workspace/example.json",async intercepted=>{
      requested();await hold;await intercepted.fulfill({status:200,contentType:"application/json",body:JSON.stringify(originalGraph)});
    });
    await page.locator("#example").click();await waiting;
    await page.locator("#file").setInputFiles({name:"new.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(altered))});
    await page.getByText(/Inconclusive: the current capture/).waitFor();
    const response=page.waitForResponse(r=>r.url().endsWith("/workspace/example.json"));release();await (await response).finished();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.match(await page.locator('#audit-status').textContent(),/Inconclusive/);
    await page.unroute("**/workspace/example.json");
    await page.locator("#file").setInputFiles({name:"original.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(originalGraph))});
    await page.getByText("Matched against this capture only.",{exact:false}).waitFor();
    await page.locator("#nodes").getByRole("button",{name:"Set destination to /tutorial",exact:true}).click();
    const screenshotDir=process.env.WAYMARK_SCREENSHOTS;
    const desktopFinalVisible=await page.evaluate(()=>{const view=document.querySelector("#map-scroll").getBoundingClientRect();return [...document.querySelectorAll("#graph .graph-node rect")].every(n=>n.getBoundingClientRect().right<=view.right+1);});assert.equal(desktopFinalVisible,true);
    if(screenshotDir){await mkdir(screenshotDir,{recursive:true});await page.evaluate(()=>scrollTo(0,0));await page.screenshot({path:path.join(screenshotDir,"workspace-desktop.png")});}
    await page.setViewportSize({width:390,height:844});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
    await page.waitForFunction(()=>{const el=document.querySelector("#map-scroll");return el.scrollWidth>el.clientWidth;});
    assert.equal(await page.evaluate(()=>getComputedStyle(document.querySelector("#map-scroll")).overflowX),"auto");
    assert.equal(await page.locator("#cost").textContent(),"3");
    if(screenshotDir){await page.evaluate(()=>scrollTo(0,0));await page.screenshot({path:path.join(screenshotDir,"workspace-mobile.png"),fullPage:true});}
  }finally{await context.close();await browser.close();await close(server);}
});
