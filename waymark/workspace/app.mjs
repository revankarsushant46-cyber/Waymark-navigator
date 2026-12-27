import {LIMITS,parseArtifact,validateGraph,validateRoute,findRoute,artifactJSON} from "/lib/model.mjs";
import {analyzeContingencies,planWithoutDocument} from "/lib/contingency.mjs";
import {auditRoute} from "/lib/audit.mjs";
const $=id=>document.getElementById(id);
const E=(tag,text,cls)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node;};
const S=(tag,attrs={})=>{const n=document.createElementNS("http://www.w3.org/2000/svg",tag);for(const [k,v]of Object.entries(attrs))n.setAttribute(k,String(v));return n;};
let graph=null,start=null,destination=null,role="start",route=null,source="",savedRoute=null,audit=null,graphLoad=0,routeLoad=0,blockedPath=null,contingencies=null;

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
  graph=validateGraph(value);source=label;blockedPath=null;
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
  blockedPath=null;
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
  for(const [id,fill]of [["arrow","#8aa69b"],["route-arrow","#14685e"]]){
    const m=S("marker",{id,markerWidth:8,markerHeight:8,refX:6,refY:3,orient:"auto",markerUnits:"strokeWidth"});
    m.append(S("path",{d:"M0 0 L6 3 L0 6 Z",fill}));defs.append(m);
  }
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
    const shape=S("path",{d,fill:"none",stroke:selected?"#14685e":"#93aaa0","stroke-width":selected?3:1.35,
      "stroke-linecap":"round","marker-end":"url(#"+(selected?"route-arrow":"arrow")+")"});
    const title=S("title");title.textContent=edge.from+" → "+edge.href+" → "+edge.to+" ("+edge.cost+" GET hops)";shape.append(title);
    svg.append(shape);
  };
  for(const edge of graph.edges.filter(e=>!chosen.has(e.from+"\n"+e.href)))drawEdge(edge);
  for(const edge of graph.edges.filter(e=>chosen.has(e.from+"\n"+e.href)))drawEdge(edge);
  const routeNodes=new Set(route?[route.start,...route.steps.map(s=>s.to)]:[]);
  for(const [path,{x,y}]of coords){
    const endpoint=path===start||path===destination,selected=routeNodes.has(path);
    const g=S("g",{tabindex:0,role:"button","aria-label":"Set "+role+" to "+path});
    g.classList.add("graph-node");
    g.append(S("rect",{x,y,width:W,height:H,rx:9,fill:endpoint?"#dceee6":selected?"#eef7f1":"#fff",
      stroke:endpoint?"#14685e":selected?"#5f9f8d":"#9fb6ab","stroke-width":endpoint?2:1}));
    const label=S("text",{x:x+11,y:y+21,fill:"#203a31","font-size":12,"font-weight":endpoint?650:500,"font-family":"ui-monospace, Consolas, monospace"});
    label.textContent=path.length>19?path.slice(0,17)+"…":path;g.append(label);
    const info=S("text",{x:x+11,y:y+36,fill:"#486d60","font-size":10});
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
  route=start&&destination?(blockedPath?planWithoutDocument(graph,start,destination,blockedPath):findRoute(graph,start,destination)):null;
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
function render(){renderRoute();renderList();renderMap();renderContingencies();}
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
  start=audit.start;destination=audit.destination;blockedPath=null;render();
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
    button.addEventListener("click",()=>{blockedPath=c.path;render();});
    list.append(button);
  }
}
$("contingency-reset").addEventListener("click",()=>{blockedPath=null;render();});
$("contingency-export").addEventListener("click",()=>{
  if(!contingencies)return;
  const url=URL.createObjectURL(new Blob([artifactJSON(contingencies)],{type:"application/json"}));
  const a=E("a");a.href=url;a.download="route-contingency.json";document.body.append(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
});
example();
