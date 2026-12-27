import test from "node:test";
import assert from "node:assert/strict";
import {LIMITS,WaymarkError,localOrigin,safePath,resolveLink,validateGraph,validateRoute,findRoute,parseArtifact,artifactJSON} from "../lib/model.mjs";
import {discover,replayRoute} from "../lib/engine.mjs";
const origin="http://127.0.0.1:4180";
const e=(from,href,to,redirects=[])=>({from,href,to,redirects,cost:1+redirects.length});
const graph=(nodes,edges,entry="/")=>({schema:"waymark.graph",version:1,origin,entry,nodes,edges,
 diagnostics:{status:"complete",reason:"NONE",requests:0,skipped:0}});
const fixture=()=>graph(["/","/docs","/guide","/other"],[
  e("/","/archived","/guide",["/moved","/guide"]),e("/","/docs","/docs"),
  e("/docs","/guide","/guide"),e("/guide","/","/"),e("/","/other","/other"),e("/other","/guide","/guide")]);
test("strict numeric loopback and public path grammar",()=>{
  assert.equal(localOrigin(origin),origin);
  for(const candidate of ["https://example.org","http://localhost:4180","http://127.0.0.2:4180","http://127.0.0.1:80","http://127.0.0.1:65536","http://127.0.0.1:04180","http://127.0.0.1:4180/","http://u@127.0.0.1:4180","http://127.0.0.1:4180?x=1"])
    assert.throws(()=>localOrigin(candidate));
  for(const candidate of ["/login","/settings","/checkout","/a/../b","//bad","/a?secret=1","/a#fragment","/a%2f","/abc\\def","/password.txt"])
    assert.throws(()=>safePath(candidate));
  assert.equal(resolveLink(origin,"/docs/chapter","index.html"),"/docs/index.html");
  assert.equal(resolveLink(origin,"/",origin+"/guide"),"/guide");
  for(const raw of ["https://example.org","//example.org/a","../guide","/a?query=1","/a#x","javascript:alert(1)","/a%2fb","http://127.0.0.1:4181/a","/login"])
    assert.throws(()=>resolveLink(origin,"/",raw));
});
test("strict v1 schema, duplicate JSON keys, and bounded artifacts",()=>{
  const g=fixture();
  assert.deepEqual(validateGraph(parseArtifact(artifactJSON(g))),g);
  assert.throws(()=>validateGraph({...g,script:"alert(1)"}));
  assert.throws(()=>validateGraph({...g,nodes:[...g.nodes,"/"]}));
  assert.throws(()=>validateGraph({...g,edges:[...g.edges,g.edges[0]]}));
  assert.throws(()=>validateGraph({...g,edges:[e("/","/nonexistent","/nonexistent")]}));
  assert.throws(()=>validateGraph({...g,edges:[{...g.edges[0],cost:0}]}));
  assert.throws(()=>validateGraph({...g,edges:[e("/","/docs","/docs",["/docs"])]}));
  assert.throws(()=>parseArtifact('{"x":1,"\\u0078":2}'));
  assert.throws(()=>parseArtifact('{"nested":{"x":1,"x":2}}'));
  assert.throws(()=>parseArtifact("[".repeat(20)+"0"+"]".repeat(20)));
  assert.throws(()=>parseArtifact(" ".repeat(LIMITS.artifactBytes+1)));
});
test("Dijkstra selects lower HTTP-hop cost and deterministic lexical ties",()=>{
  const g=fixture(),r=findRoute(g,"/","/guide");
  assert.equal(r.cost,2);assert.deepEqual(r.steps.map(s=>s.href),["/docs","/guide"]);
  assert.deepEqual(findRoute({...g,edges:[...g.edges].reverse()},"/","/guide"),r);
  assert.equal(findRoute(g,"/","/").cost,0);
  assert.equal(findRoute(graph(["/","/guide"],[]),"/","/guide"),null);
  assert.throws(()=>findRoute(g,"/","/unknown"));
  assert.deepEqual(validateRoute(parseArtifact(artifactJSON(r))),r);
  assert.throws(()=>validateRoute({...r,command:"curl"}));
  assert.throws(()=>validateRoute({...r,cost:3}));
  assert.throws(()=>validateRoute({...r,steps:r.steps.slice(1)}));
  assert.throws(()=>validateRoute({...r,steps:[e("/","/docs","/docs"),e("/docs","/","/")],destination:"/",cost:2}));
});
test("seeded graph shortest costs vs exhaustive independent simple paths",()=>{
  let seed=193;
  const rnd=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2**32);
  for(let iteration=0;iteration<80;iteration++){
    const nodes=["/","/a","/b","/c","/d","/e"],edges=[];
    for(const from of nodes)for(const to of nodes)if(from!==to&&rnd()<.3){
      const n=Math.floor(rnd()*3), href=n?"/r"+edges.length:to;
      const redirects=n===0?[]:n===1?[to]:["/r"+edges.length+"m",to];
      edges.push(e(from,href,to,redirects));
    }
    const g=graph(nodes,edges);
    function brute(from,goal,seen){
      if(from===goal)return 0;
      let result=Infinity;
      for(const edge of edges)if(edge.from===from&&!seen.has(edge.to))
        result=Math.min(result,edge.cost+brute(edge.to,goal,new Set([...seen,edge.to])));
      return result;
    }
    for(const from of nodes)for(const to of nodes){
      const expected=brute(from,to,new Set([from]));
      const r=findRoute(g,from,to);
      assert.equal(r?.cost??Infinity,expected);
    }
  }
});
function adapter(pages){
  let requests=0;return {origin,get requests(){return requests;},async visit(href){
    requests++;const o=pages[href];if(!o)throw new WaymarkError("HTTP_STATUS","Missing");
    if(o.error)throw new WaymarkError(o.error,"Stopped");
    return {path:o.path??href,redirects:o.redirects??[],links:o.links??[],skipped:0,truncated:false};
  }};
}
test("discovery deduplicates loops/aliases and bounds pages",async()=>{
  const pages={"/":{links:["/old","/docs","/docs"]},"/old":{path:"/docs",redirects:["/docs"],links:["/"]},"/docs":{links:["/"]}};
  const a=adapter(pages),g=await discover(a,{origin,start:"/"});
  assert.deepEqual(g.nodes,["/","/docs"]);assert.equal(g.edges.length,3);assert.equal(a.requests,3);
  const bounded=await discover(adapter(pages),{origin,start:"/",maxPages:1});
  assert.equal(bounded.diagnostics.status,"bounded");assert.equal(bounded.diagnostics.reason,"PAGE_BUDGET");
});
test("auth/challenge stops discovery safely and missing replay link stops before a visit",async()=>{
  const a=adapter({"/":{links:["/barrier","/docs"]},"/barrier":{error:"CHALLENGE"},"/docs":{}});
  const found=await discover(a,{origin,start:"/"});
  assert.equal(found.diagnostics.status,"stopped");assert.equal(found.diagnostics.reason,"CHALLENGE");assert.equal(a.requests,2);
  const r=findRoute(fixture(),"/","/guide");
  const b=adapter({"/":{links:["/docs"]},"/docs":{links:[]},"/guide":{}});
  const result=await replayRoute(b,r);
  assert.equal(result.status,"stopped");assert.equal(result.reason,"MISSING_LINK");assert.equal(result.lastVerified,"/docs");assert.equal(b.requests,2);
  const c=adapter({"/":{links:["/docs"]},"/docs":{path:"/other",redirects:["/other"]}});
  const changed=await replayRoute(c,r);
  assert.equal(changed.reason,"DESTINATION_CHANGED");assert.equal(changed.verifiedSteps,0);
  const good=adapter({"/":{links:["/docs"]},"/docs":{links:["/guide"]},"/guide":{}});
  assert.equal((await replayRoute(good,r)).status,"verified");
});

test("direct canonical provenance is retrieved rather than inferred from an alias",async()=>{
  const a=adapter({"/":{links:["/a-alias","/z"]},
    "/a-alias":{path:"/z",redirects:["/z"],links:["/"]},
    "/z":{path:"/other",redirects:["/other"],links:[]}});
  const g=await discover(a,{origin,start:"/"});
  assert.equal(a.requests,3);
  assert.deepEqual(g.edges.find(x=>x.href==="/z"),e("/","/z","/other",["/other"]));
  const conflict=await discover(adapter({"/":{links:["/a-alias","/z"]},
    "/a-alias":{path:"/z",redirects:["/z"],links:["/"]},"/z":{links:["/extra"]}}),{origin,start:"/"});
  assert.equal(conflict.diagnostics.status,"stopped");
  assert.equal(conflict.diagnostics.reason,"DESTINATION_CHANGED");
  assert.equal(conflict.edges.filter(x=>x.href==="/z").length,0);
});
test("recoverable missing links are memoized, not repeatedly requested",async()=>{
  const a=adapter({"/":{links:["/a","/b"]},"/a":{links:["/missing"]},"/b":{links:["/missing"]}});
  const found=await discover(a,{origin,start:"/"});
  assert.equal(a.requests,4);assert.equal(found.diagnostics.skipped,2);
});
test("offline route audit distinguishes changed, unobserved and matched without auto-repair",async()=>{
  const {auditRoute}=await import("../lib/audit.mjs");
  const source=fixture(),route=findRoute(source,"/","/guide");
  assert.equal(auditRoute(route,source).status,"matched");
  const modified={...source,edges:source.edges.map(edge=>edge.href==="/docs"&&edge.from==="/"?e("/","/docs","/other",["/other"]):edge)};
  const changed=auditRoute(route,modified);
  assert.equal(changed.status,"changed");assert.equal(changed.checks[0].status,"changed");
  assert.deepEqual(changed.candidate.steps.map(s=>s.href),["/other","/guide"]);
  const partial={...source,edges:source.edges.filter(edge=>edge.from!=="/docs"),diagnostics:{status:"bounded",reason:"PAGE_BUDGET",requests:4,skipped:0}};
  const uncertain=auditRoute(route,partial);
  assert.equal(uncertain.status,"inconclusive");assert.equal(uncertain.checks[1].status,"not-observed");
  assert.equal(uncertain.captureStatus,"bounded");
  assert.throws(()=>auditRoute(route,{...source,origin:"http://127.0.0.1:4170"}));
  const zero=findRoute(source,"/","/");
  assert.equal(auditRoute(zero,source).status,"matched");
});

test("single-document outage removes every alias sharing a redirect dependency",async()=>{
  const {analyzeContingencies,planWithoutDocument}=await import("../lib/contingency.mjs");
  const g=graph(["/","/goal","/backup"],[
    e("/","/alias-a","/goal",["/shared","/goal"]),
    e("/","/alias-b","/goal",["/shared","/goal"]),
    e("/","/reserve","/backup",["/res-hop","/backup"]),
    e("/backup","/goal","/goal")]);
  const report=analyzeContingencies(g,"/","/goal");
  assert.equal(report.baseline.steps[0].href,"/alias-a");
  assert.deepEqual(report.cases.map(c=>[c.path,c.cost]),[["/",null],["/alias-a",3],["/shared",4],["/goal",null]]);
  assert.equal(planWithoutDocument(g,"/","/goal","/shared").steps[0].href,"/reserve");
  assert.throws(()=>planWithoutDocument(g,"/unknown","/goal","/unknown"));
  const partial={...g,diagnostics:{status:"bounded",reason:"PAGE_BUDGET",requests:3,skipped:0}};
  assert.equal(analyzeContingencies(partial,"/","/goal").captureStatus,"bounded");
  assert.equal(analyzeContingencies(g,"/goal","/goal").cases[0].cost,null);
});
test("contingency costs equal exhaustive simple paths under independently modeled document outages",async()=>{
  const {analyzeContingencies,planWithoutDocument}=await import("../lib/contingency.mjs");
  let seed=610;const rnd=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2**32);
  for(let iteration=0;iteration<75;iteration++){
    const nodes=["/","/a","/b","/c","/d","/e"],edges=[];
    for(const from of nodes)for(const to of nodes)if(from!==to&&rnd()<.35){
      const href=rnd()<.5?to:"/alias"+edges.length;
      const redirects=href===to?[]:[...(rnd()<.5?["/shared"]:[]),to];
      edges.push(e(from,href,to,redirects));
    }
    const g=graph(nodes,edges);
    function brute(from,goal,blocked,seen){
      if(from===blocked||goal===blocked)return Infinity;
      if(from===goal)return 0;
      let best=Infinity;
      for(const link of edges)if(link.from===from&&!seen.has(link.to)){
        const requests=[link.href,...link.redirects];
        if(requests.some(target=>target===blocked))continue;
        best=Math.min(best,requests.length+brute(link.to,goal,blocked,new Set([...seen,link.to])));
      }
      return best;
    }
    for(const from of nodes)for(const to of nodes){
      const report=analyzeContingencies(g,from,to);
      const baseline=brute(from,to,null,new Set([from]));
      assert.equal(report.baseline?.cost??Infinity,baseline);
      const expectedPaths=report.baseline?new Set([from,...report.baseline.steps.flatMap(link=>[link.href,...link.redirects])]):new Set();
      assert.deepEqual(new Set(report.cases.map(c=>c.path)),expectedPaths);
      for(const c of report.cases){
        const expected=brute(from,to,c.path,new Set([from]));
        assert.equal(c.cost??Infinity,expected);
        assert.equal(planWithoutDocument(g,from,to,c.path)?.cost??Infinity,expected);
        assert.equal(c.extraCost,Number.isFinite(expected)?expected-baseline:null);
      }
    }
  }
});

test("resource exhaustion produces bounded capture diagnostics and preflight replay stop",async()=>{
  for(const code of ["BODY_BUDGET","NETWORK_TIME_BUDGET"]){
    const a=adapter({"/":{links:["/docs"]},"/docs":{error:code}});
    const g=await discover(a,{origin,start:"/"});
    assert.equal(g.diagnostics.status,"bounded");assert.equal(g.diagnostics.reason,code);
    const stopped=await discover(adapter({"/":{error:code}}),{origin,start:"/"});
    assert.equal(stopped.diagnostics.status,"stopped");assert.equal(stopped.diagnostics.reason,code);
  }
  const route=findRoute(fixture(),"/","/guide"),a=adapter({"/":{links:["/docs"]}});
  a.remainingRequests=route.cost;
  const result=await replayRoute(a,route);
  assert.equal(result.reason,"REQUEST_BUDGET");assert.equal(result.requests,0);
});

test("studio validates matched presets and bounds flags/history; trace is actual settled Dijkstra",async()=>{
  const {emptyStudio,updateStudio,readStudio,traceRoute}=await import("../lib/studio.mjs");
  const g=fixture(),route=findRoute(g,"/","/guide"),id="12345678-1234-1234-1234-123456789abc";
  const item={id,name:"Fixture",graph:g,route,flag:"clear"};
  const s=updateStudio(emptyStudio(),"saved",item,1);
  assert.equal(readStudio(JSON.stringify(s)).presets[0].route.cost,2);
  assert.equal(updateStudio(s,"flagged",id,2).presets[0].flag,"review");
  let history=s;for(let i=0;i<50;i++)history=updateStudio(history,"loaded",id,i);
  assert.equal(history.history.length,40);assert.equal(s.presets[0].flag,"clear");
  assert.throws(()=>updateStudio(s,"saved",item,2));
  assert.throws(()=>readStudio(JSON.stringify({...s,presets:[{...item,route:{...route,cost:99}}]})));
  const trace=traceRoute(g,"/","/guide");assert.deepEqual(trace.route,route);
  assert.equal(trace.frames[0].node,"/");assert.equal(trace.frames.at(-1).node,"/guide");
  assert.equal(trace.frames.at(-1).cost,route.cost);
  assert.equal(new Set(trace.frames.map(f=>f.node)).size,trace.frames.length);
  for(let i=1;i<trace.frames.length;i++)assert.ok(trace.frames[i].cost>=trace.frames[i-1].cost);
  for(const frame of trace.frames)for(const x of frame.relaxed){
    const edge=g.edges.find(e=>e.from===x.from&&e.href===x.href);
    assert.equal(x.cost,frame.cost+edge.cost);
  }
});

test("Yen lanes match independent exhaustive loopless route oracle and exclude shared redirect targets",async()=>{
 const {routeLanes,excludedGraph}=await import("../lib/routes.mjs");
 let seed=9157;const rnd=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2**32);
 const signature=steps=>steps.map(x=>x.from+"\n"+x.href+"\n"+x.to).join("\n");
 for(let i=0;i<65;i++){
  const nodes=["/","/a","/b","/c","/d"],edges=[];
  for(const from of nodes)for(const to of nodes)if(from!==to&&rnd()<.43){
   edges.push(e(from,to,to));
   if(rnd()<.5)edges.push(e(from,"/alias"+edges.length,to,rnd()<.5?["/shared",to]:[to]));
  }
  const g=graph(nodes,edges);
  for(const flags of [[],["/shared"],["/b"]])for(const start of nodes)for(const goal of nodes){
   const paths=[];
   function visit(from,seen,steps){
    if(flags.includes(from)||flags.includes(goal))return;
    if(from===goal){paths.push(steps);return;}
    for(const edge of edges)if(edge.from===from&&!seen.has(edge.to)&&![edge.href,...edge.redirects].some(p=>flags.includes(p)))visit(edge.to,new Set([...seen,edge.to]),[...steps,edge]);
   }
   visit(start,new Set([start]),[]);
   const cost=steps=>steps.reduce((a,e)=>a+e.cost,0);
   paths.sort((a,b)=>cost(a)-cost(b)||(signature(a)<signature(b)?-1:signature(a)>signature(b)?1:0));
   assert.deepEqual(routeLanes(g,start,goal,flags).map(r=>[r.cost,signature(r.steps)]),paths.slice(0,4).map(s=>[cost(s),signature(s)]));
  }
 }
 const g=fixture(),route=findRoute(g,"/","/guide"),v2={...g,version:2,rejections:[{from:"/",reason:"OFF_ORIGIN",count:1}]};
 assert.equal(validateGraph(v2).rejections.length,1);
 assert.throws(()=>validateGraph({...v2,rejections:[{from:"/",reason:"OFF_ORIGIN",count:1,raw:"https://example.test/?secret=synthetic"}]}));
 assert.throws(()=>validateGraph({...v2,rejections:[{from:"/unknown",reason:"OFF_ORIGIN",count:1}]}));
 assert.throws(()=>validateGraph({...v2,rejections:[...v2.rejections,...v2.rejections]}));
 const {emptyStudio,updateStudio}=await import("../lib/studio.mjs");
 assert.throws(()=>updateStudio(emptyStudio(),"saved",{id:"12345678-1234-1234-1234-123456789abc",name:"invalid",graph:g,route,flag:"clear",excludedPaths:["/docs"]},1));
});
