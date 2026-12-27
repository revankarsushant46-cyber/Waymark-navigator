import {LIMITS,parseArtifact,validateGraph,validateRoute,findRoute,artifactJSON} from "/lib/model.mjs";
import {analyzeContingencies,planWithoutDocument} from "/lib/contingency.mjs";
import {emptyStudio,readStudio,updateStudio,traceRoute} from "/lib/studio.mjs";
import {auditRoute} from "/lib/audit.mjs";
const $=id=>document.getElementById(id);
const E=(tag,text,cls)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node;};
const S=(tag,attrs={})=>{const n=document.createElementNS("http://www.w3.org/2000/svg",tag);for(const [k,v]of Object.entries(attrs))n.setAttribute(k,String(v));return n;};
let graph=null,start=null,destination=null,role="start",route=null,source="",savedRoute=null,audit=null,graphLoad=0,routeLoad=0,blockedPath=null,contingencies=null,forcedRoute=null,traceToken=0,studio=emptyStudio(),libraryUnavailable=false;

function announce(text,warn=false){
  $("status").textContent=text;$("status").classList.toggle("warn",warn);
}
function normalStatus(){
  if(!graph)return;
  const {status,reason,skipped}=graph.diagnostics;
  const detail=status==="complete"?"Discovery finished within declared limits.":status==="bounded"?
    "Graph is partial: "+reason+". Known paths remain usable.":"Discovery stopped: "+reason+". Only verified nodes are shown.";
  announce((source==="Illustrative example"?"Illustrative graph, not a measured crawl. ":"")+detail+" "+skipped+" ineligible links or failed observations recorded.",status!=="complete");
}
function setGraph(value,label){
  // Validation first: invalid imports never replace the current usable graph.
  graph=validateGraph(value);source=label;blockedPath=null;forcedRoute=null;
  const nodes=[...graph.nodes].sort();
  start=graph.nodes.includes(graph.entry)?graph.entry:nodes[0]??null;
  destination=nodes.includes("/guide")?"/guide":nodes.findLast(x=>x!==start)??start;
  $("source").textContent=label;$("origin").textContent=graph.origin;
  $("page-count").textContent=String(nodes.length);
  $("edge-count").textContent=graph.edges.length+" edges";
  $("request-count").textContent=graph.diagnostics.requests+" GETs";
  $("filter").value="";
  normalStatus();render();renderAudit();
}
function setRole(value){
  role=value;
  $("set-start").setAttribute("aria-pressed",String(role==="start"));
  $("set-goal").setAttribute("aria-pressed",String(role==="destination"));
}
function choose(path){
  if(!graph?.nodes.includes(path))return;
  if(role==="start")start=path;else destination=path;
  blockedPath=null;forcedRoute=null;
  render();
}
function renderList(){
  const match=$("filter").value.toLowerCase(),list=$("nodes");list.replaceChildren();
  if(!graph)return;
  for(const path of [...graph.nodes].sort().filter(p=>p.toLowerCase().includes(match))){
    const button=E("button");button.type="button";
    const isStart=path===start,isGoal=path===destination;
    button.classList.toggle("selected",isStart||isGoal);
    button.setAttribute("aria-label","Set "+role+" to "+path+(isStart?" (current start)":"")+(isGoal?" (current destination)":""));
    button.append(E("code",path));
    if(isStart||isGoal)button.append(E("span",isStart&&isGoal?"Start and destination":isStart?"Start":"Destination"));
    button.addEventListener("click",()=>choose(path));list.append(button);
  }
  if(!list.childElementCount)list.append(E("p","No matching verified pages."));
}
function renderMap(){
  const svg=$("graph");svg.replaceChildren();svg.setAttribute("role","group");
  if(!graph?.nodes.length){
    svg.setAttribute("viewBox","0 0 700 420");svg.setAttribute("width","700");svg.setAttribute("height","420");
    const msg=S("text",{x:350,y:210,"text-anchor":"middle",fill:"#587065"});msg.textContent="No verified pages to map";svg.append(msg);return;
  }
  const depth=new Map([[graph.entry,0]]),queue=[graph.entry];
  while(queue.length){
    const from=queue.shift(),d=depth.get(from);
    for(const edge of graph.edges.filter(e=>e.from===from)){
      if(!depth.has(edge.to)){depth.set(edge.to,d+1);queue.push(edge.to);}
    }
  }
  const extra=Math.max(0,...depth.values())+1;
  for(const node of graph.nodes)if(!depth.has(node))depth.set(node,extra);
  const groups=new Map();
  for(const node of [...graph.nodes].sort()){const d=depth.get(node);if(!groups.has(d))groups.set(d,[]);groups.get(d).push(node);}
  const W=162,H=48,DX=225,DY=93,P=35,columns=Math.max(...groups.keys())+1;
  const width=Math.max(700,columns*DX+2*P),height=Math.max(450,Math.max(...[...groups.values()].map(g=>g.length))*DY+2*P);
  svg.setAttribute("viewBox","0 0 "+width+" "+height);svg.setAttribute("width",width);svg.setAttribute("height",height);
  const coords=new Map();
  for(const [col,nodes]of groups){
    const top=Math.max(P,(height-nodes.length*DY)/2+20);
    nodes.forEach((node,i)=>coords.set(node,{x:P+col*DX,y:top+i*DY}));
  }
  const defs=S("defs");
  for(const [id,fill]of [["arrow","#743349"],["route-arrow","#f44260"]]){
    const m=S("marker",{id,markerWidth:8,markerHeight:8,refX:6,refY:3,orient:"auto",markerUnits:"strokeWidth"});
    m.append(S("path",{d:"M0 0 L6 3 L0 6 Z",fill}));defs.append(m);
  }
  const signal=S("linearGradient",{id:"route-signal",gradientUnits:"userSpaceOnUse",x1:0,y1:0,x2:width,y2:height});
  signal.append(S("stop",{offset:"0%","stop-color":"#e5338a"}),S("stop",{offset:"100%","stop-color":"#f44454"}));defs.append(signal);
  svg.append(defs);
  const chosen=new Set(route?.steps.map(e=>e.from+"\n"+e.href)||[]);
  const drawEdge=(edge)=>{
    const a=coords.get(edge.from),b=coords.get(edge.to),selected=chosen.has(edge.from+"\n"+edge.href);
    const x1=a.x+W,y1=a.y+H/2,x2=b.x,y2=b.y+H/2;
    let d;
    if(edge.from===edge.to){
      d="M"+x1+" "+y1+" C"+(x1+45)+" "+y1+" "+(x1+45)+" "+(a.y-28)+" "+(a.x+W/2)+" "+a.y;
    }else if(b.x>a.x){
      const mid=(x1+x2)/2;d="M"+x1+" "+y1+" C"+mid+" "+y1+" "+mid+" "+y2+" "+x2+" "+y2;
    }else{
      const bend=Math.max(a.x,b.x)+W+29;
      d="M"+x1+" "+y1+" C"+bend+" "+y1+" "+bend+" "+(y2-37)+" "+(b.x+W/2)+" "+b.y;
    }
    const shape=S("path",{d,fill:"none",stroke:selected?"url(#route-signal)":"#623047","stroke-width":selected?3:1.35,
      "stroke-linecap":"round","marker-end":"url(#"+(selected?"route-arrow":"arrow")+")"});
    shape.setAttribute("data-link",edge.from+"|"+edge.href);
    const title=S("title");title.textContent=edge.from+" → "+edge.href+" → "+edge.to+" ("+edge.cost+" GET hops)";shape.append(title);
    svg.append(shape);
  };
  for(const edge of graph.edges.filter(e=>!chosen.has(e.from+"\n"+e.href)))drawEdge(edge);
  for(const edge of graph.edges.filter(e=>chosen.has(e.from+"\n"+e.href)))drawEdge(edge);
  const routeNodes=new Set(route?[route.start,...route.steps.map(s=>s.to)]:[]);
  for(const [path,{x,y}]of coords){
    const endpoint=path===start||path===destination,selected=routeNodes.has(path);
    const g=S("g",{tabindex:0,role:"button","aria-label":"Set "+role+" to "+path});
    g.classList.add("graph-node");g.setAttribute("data-path",path);
    g.append(S("rect",{x,y,width:W,height:H,rx:9,fill:endpoint?"#321024":selected?"#210c18":"#0c060c",
      stroke:endpoint?"#ee538e":selected?"#a93964":"#57233d","stroke-width":endpoint?2:1}));
    const label=S("text",{x:x+11,y:y+21,fill:"#fff4f8","font-size":12,"font-weight":endpoint?650:500,"font-family":"ui-monospace, Consolas, monospace"});
    label.textContent=path.length>19?path.slice(0,17)+"…":path;g.append(label);
    const info=S("text",{x:x+11,y:y+36,fill:"#e2b5c7","font-size":10});
    info.textContent=path===start&&path===destination?"Start / destination":path===start?"Start":path===destination?"Destination":"Verified page";g.append(info);
    const title=S("title");title.textContent=path;g.append(title);
    g.addEventListener("click",()=>choose(path));g.addEventListener("keydown",event=>{
      if(event.key==="Enter"||event.key===" "){event.preventDefault();choose(path);}
    });svg.append(g);
  }
}
function renderRoute(){
  $("start").textContent=start??"—";$("destination").textContent=destination??"—";
  const steps=$("steps");steps.replaceChildren();
  route=forcedRoute??(start&&destination?(blockedPath?planWithoutDocument(graph,start,destination,blockedPath):findRoute(graph,start,destination)):null);
  $("cost").textContent=route?String(route.cost):"—";$("export").disabled=!route;
  $("route-caption").textContent=route?route.steps.length+" link step"+(route.steps.length===1?"":"s")+". Cost is document GET hops, not latency.":"No verified route in the current bounded graph.";
  if(!route||!route.steps.length){
    steps.append(E("li",route?"Already at the selected destination.":"Choose endpoints connected in the verified graph.","empty"));return;
  }
  for(const step of route.steps){
    const item=E("li");item.append(E("code",step.from+" → "+step.href));
    for(const path of step.redirects)item.append(E("code","↳ "+path));
    item.append(E("p","Verified "+step.to+" · "+step.cost+" GET hop"+(step.cost===1?"":"s")));steps.append(item);
  }
}
function render(){traceToken++;renderRoute();renderList();renderMap();renderContingencies();$("trace").disabled=!graph||!start||!destination||!!blockedPath||!!forcedRoute;$("preset-save").disabled=!route||libraryUnavailable;$("trace-status").textContent="Actual settled-node and edge-relaxation sequence.";}
$("set-start").addEventListener("click",()=>{setRole("start");renderList();renderMap();});
$("set-goal").addEventListener("click",()=>{setRole("destination");renderList();renderMap();});
$("filter").addEventListener("input",renderList);
$("import").addEventListener("click",()=>$("file").click());
$("file").addEventListener("change",async event=>{
  const file=event.target.files?.[0];
  if(!file)return;
  const token=++graphLoad;
  try{
    if(file.size>LIMITS.artifactBytes)throw Error();
    const content=new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer());
    if(token===graphLoad)setGraph(parseArtifact(content),"Imported local graph");
  }catch{if(token===graphLoad)announce("Graph import rejected. Select a valid, bounded Waymark graph v1 JSON file. Existing selection preserved.",true);}
  finally{event.target.value="";}
});
async function example(){
  const token=++graphLoad;
  try{
    const r=await fetch("/workspace/example.json",{cache:"no-store"});
    if(!r.ok)throw Error();
    const value=parseArtifact(await r.text());
    if(token===graphLoad)setGraph(value,"Illustrative example");
  }catch{if(token===graphLoad)announce("Example unavailable. Import a local Waymark graph to continue.",true);}
}
$("example").addEventListener("click",example);
$("export").addEventListener("click",()=>{
  if(!route)return;
  const blob=new Blob([artifactJSON(route)],{type:"application/json"});
  const url=URL.createObjectURL(blob);const anchor=E("a");anchor.href=url;anchor.download="route.waymark";
  document.body.append(anchor);anchor.click();anchor.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  announce("Route file exported. CLI replay will require the same explicit loopback origin.");
});
function renderAudit(){
  audit=null;const list=$("audit-steps");list.replaceChildren();
  $("audit-plan").disabled=true;$("audit-export").disabled=true;
  if(!savedRoute){$("audit-status").textContent="Import a saved .waymark to compare it with the graph above.";return;}
  if(!graph){$("audit-status").textContent="Load a graph first.";return;}
  try{audit=auditRoute(savedRoute,graph);}catch{
    $("audit-status").textContent="Route origin does not match the current graph. Choose a matching graph.";
    return;
  }
  $("audit-status").textContent={matched:"Matched against this capture only.",changed:"Observed route drift.",inconclusive:"Inconclusive: the current capture lacks some route evidence."}[audit.status]+" Capture: "+audit.captureStatus+".";
  for(const check of audit.checks){
    const row=E("li");row.append(E("strong",check.status),E("code",check.from+" → "+check.href));
    row.append(E("p","Expected: "+[check.expected.href,...check.expected.redirects].join(" → ")));
    row.append(E("p",check.observed?"Observed: "+[check.observed.href,...check.observed.redirects].join(" → "):"No matching edge observed."));
    list.append(row);
  }
  $("audit-plan").disabled=!audit.candidate;$("audit-export").disabled=false;
  if(audit.candidate)list.append(E("li","Candidate: "+audit.candidate.steps.length+" steps · "+audit.candidate.cost+" GET hops. Review before selecting."));
}
$("audit-import").addEventListener("click",()=>$("route-file").click());
$("route-file").addEventListener("change",async event=>{
  const file=event.target.files?.[0];if(!file)return;
  const token=++routeLoad;
  try{
    if(file.size>LIMITS.artifactBytes)throw Error();
    const value=validateRoute(parseArtifact(new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer())));
    if(token!==routeLoad)return;
    savedRoute=value;renderAudit();
  }catch{if(token===routeLoad)$("audit-status").textContent="Route import rejected. Previous route and graph preserved.";}
  finally{event.target.value="";}
});
$("audit-plan").addEventListener("click",()=>{
  if(!audit?.candidate)return;
  start=audit.start;destination=audit.destination;blockedPath=null;forcedRoute=null;render();
  announce("Candidate selected. Inspect and export separately; no navigation performed.");
});
$("audit-export").addEventListener("click",()=>{
  if(!audit)return;
  const url=URL.createObjectURL(new Blob([artifactJSON(audit)],{type:"application/json"}));
  const a=E("a");a.href=url;a.download="route-audit.json";document.body.append(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
});
function renderContingencies(){
  const list=$("contingency-cases");list.replaceChildren();
  contingencies=graph&&start&&destination?analyzeContingencies(graph,start,destination):null;
  $("contingency-export").disabled=!contingencies;
  $("contingency-reset").disabled=blockedPath===null;
  if(!contingencies?.baseline){
    $("contingency-status").textContent="Choose connected endpoints to evaluate single-document outages.";
    return;
  }
  const alt=contingencies.cases.filter(c=>c.status==="alternate-observed").length;
  $("contingency-status").textContent=blockedPath?"Simulating unavailable "+blockedPath+"; selected replacement is only graph evidence.":
    alt+" of "+contingencies.cases.length+" baseline document targets have an observed alternate. Includes the start and destination.";
  for(const c of contingencies.cases){
    const button=E("button");button.type="button";button.className="minor contingency-row";
    button.setAttribute("aria-pressed",String(blockedPath===c.path));
    button.append(E("code",c.path),E("span",c.status==="alternate-observed"?c.cost+" GET hops (+"+c.extraCost+")":"No observed alternate"));
    button.setAttribute("aria-label","Simulate unavailable "+c.path);
    button.addEventListener("click",()=>{blockedPath=c.path;forcedRoute=null;render();});
    list.append(button);
  }
}
$("contingency-reset").addEventListener("click",()=>{blockedPath=null;forcedRoute=null;render();});
$("contingency-export").addEventListener("click",()=>{
  if(!contingencies)return;
  const url=URL.createObjectURL(new Blob([artifactJSON(contingencies)],{type:"application/json"}));
  const a=E("a");a.href=url;a.download="route-contingency.json";document.body.append(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
});
const libraryKey="waymark.studio.v1";
function setLibraryMessage(message){$("library-status").textContent=message;}
try{studio=readStudio(localStorage.getItem(libraryKey));}catch{libraryUnavailable=true;setLibraryMessage("Stored library is invalid or unavailable. Nothing was overwritten.");}
function saveStudio(next){
  try{localStorage.setItem(libraryKey,JSON.stringify(next));studio=next;renderLibrary();return true;}
  catch{setLibraryMessage("Local storage is unavailable or full. Existing presets preserved.");return false;}
}
function makeButton(label,action){const b=E("button",label,"minor");b.type="button";b.addEventListener("click",action);return b;}
function renderLibrary(){
  const list=$("presets");list.replaceChildren();
  for(const item of studio.presets){
    const box=E("article",undefined,"preset-row");const details=E("div");details.append(E("h3",item.name),E("code",item.route.destination),
      E("p",item.route.cost+" GET hops · "+item.graph.diagnostics.status+" capture · "+(item.flag==="review"?"Flagged for review":"No manual flag")));
    const actions=E("div",undefined,"preset-actions");
    actions.append(makeButton("Load",()=>{setGraph(item.graph,"Saved preset");start=item.route.start;destination=item.route.destination;forcedRoute=item.route;render();saveStudio(updateStudio(studio,"loaded",item.id,Date.now()));}),
      makeButton(item.flag==="review"?"Clear flag":"Flag",()=>saveStudio(updateStudio(studio,item.flag==="review"?"cleared":"flagged",item.id,Date.now()))),
      makeButton("Remove",()=>{if(confirm("Remove this local preset?"))saveStudio(updateStudio(studio,"removed",item.id,Date.now()));}));
    box.append(details,actions);list.append(box);
  }
  const hist=$("history");hist.replaceChildren();
  for(const h of studio.history)hist.append(E("li",h.action+" · "+h.name+" · "+new Date(h.at).toLocaleString()));
  if(!libraryUnavailable)setLibraryMessage(studio.presets.length+" / 8 local presets · "+studio.history.length+" recorded actions");
}
$("preset-form").addEventListener("submit",event=>{
  event.preventDefault();if(!graph||!route||libraryUnavailable)return;
  const name=$("preset-name").value.trim();if(!name)return;
  try{const next=updateStudio(studio,"saved",{id:crypto.randomUUID(),name,graph:structuredClone(graph),route:structuredClone(route),flag:"clear"},Date.now());
    if(saveStudio(next))$("preset-name").value="";}
  catch{setLibraryMessage("Could not save: library cap reached or route evidence inconsistent.");}
});
$("trace").addEventListener("click",async()=>{
  if(!graph||!start||!destination||blockedPath||forcedRoute)return;
  const token=++traceToken,{frames,route:result}=traceRoute(graph,start,destination);
  const nodes=new Map([...$("graph").querySelectorAll("[data-path]")].map(n=>[n.getAttribute("data-path"),n]));
  const edges=new Map([...$("graph").querySelectorAll("[data-link]")].map(n=>[n.getAttribute("data-link"),n]));
  for(const n of nodes.values())n.classList.remove("settled","current");
  for(const n of edges.values())n.classList.remove("relaxed");
  const reduce=matchMedia("(prefers-reduced-motion: reduce)").matches;
  for(const [i,frame] of frames.entries()){
    if(token!==traceToken)return;
    for(const n of nodes.values())n.classList.remove("current");
    nodes.get(frame.node)?.classList.add("settled","current");
    for(const e of frame.relaxed)edges.get(e.from+"|"+e.href)?.classList.add("relaxed");
    $("trace-status").textContent=(i+1)+" / "+frames.length+" · Settled "+frame.node+" · cost "+frame.cost+" · "+frame.relaxed.length+" relaxed edges";
    if(!reduce)await new Promise(resolve=>setTimeout(resolve,190));
  }
  if(token===traceToken){for(const n of nodes.values())n.classList.remove("current");$("trace-status").textContent=result?"Search complete · "+result.cost+" GET hops · "+frames.length+" settled nodes":"Search complete · no observed route";}
});
renderLibrary();
example();
