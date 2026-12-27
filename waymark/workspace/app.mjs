import {LIMITS,parseArtifact,validateGraph,validateRoute,findRoute,artifactJSON} from "/lib/model.mjs";
import {analyzeContingencies,planWithoutDocument} from "/lib/contingency.mjs";
import {emptyStudio,readStudio,updateStudio,traceRoute} from "/lib/studio.mjs";
import {excludedGraph,routeLanes,isRejected,sameRoute} from "/lib/routes.mjs";
import {auditRoute} from "/lib/audit.mjs";
const $=id=>document.getElementById(id);
const E=(tag,text,cls)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node;};
const S=(tag,attrs={})=>{const n=document.createElementNS("http://www.w3.org/2000/svg",tag);for(const [k,v]of Object.entries(attrs))n.setAttribute(k,String(v));return n;};
let graph=null,start=null,destination=null,role="start",route=null,source="",savedRoute=null,audit=null,graphLoad=0,routeLoad=0,blockedPath=null,contingencies=null,forcedRoute=null,traceToken=0,studio=emptyStudio(),libraryUnavailable=false,manualFlags=new Set();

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
  graph=validateGraph(value);source=label;blockedPath=null;forcedRoute=null;manualFlags=new Set();$("flag-filter").value="";
  const nodes=[...graph.nodes].sort();
  start=graph.nodes.includes(graph.entry)?graph.entry:nodes[0]??null;
  destination=nodes.includes("/guide")?"/guide":nodes.findLast(x=>x!==start)??start;
  $("source").textContent=label;$("origin").textContent=graph.origin;
  $("page-count").textContent=String(nodes.length);$("metric-pages").textContent=String(nodes.length);$("metric-links").textContent=String(graph.edges.length);$("metric-requests").textContent=String(graph.diagnostics.requests);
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
function routeFlags(){return [...new Set([...manualFlags,...(blockedPath?[blockedPath]:[])])];}
function eligibleGraph(){return excludedGraph(graph,routeFlags());}
function routeTargets(value){return [value.start,...value.steps.flatMap(s=>[s.href,...s.redirects])];}
function renderMap(){
  const svg=$("graph");svg.replaceChildren();svg.setAttribute("role","group");
  const flags=routeFlags(),display=[];
  if(graph?.nodes.length&&start&&destination){
    if(route)display.push({route,status:"chosen"});
    for(const candidate of routeLanes(graph,start,destination,flags,4))
      if(!display.some(x=>sameRoute(x.route,candidate)))display.push({route:candidate,status:"alternate"});
    if(flags.length)for(const candidate of routeLanes(graph,start,destination,[],4)){
      if(display.filter(x=>x.status==="excluded").length>=2)break;
      if(routeTargets(candidate).some(p=>flags.includes(p))&&!display.some(x=>sameRoute(x.route,candidate)))display.push({route:candidate,status:"excluded"});
    }
  }
  const H=43,P=20,rowHeight=112;
  const maxTargets=Math.max(1,...display.map(item=>routeTargets(item.route).length));
  const available=$("map-scroll").clientWidth;
  // Fit ordinary desktop lanes into the actual center panel, not the window.
  // Narrow layouts and long routes keep readable nodes and inner scrolling.
  const fit=available>=480&&maxTargets<=5;
  const gap=fit?Math.max(18,Math.min(30,Math.floor(available/23))):42;
  const W=fit?Math.max(64,Math.min(132,Math.floor((available-P*2-gap*(maxTargets-1))/maxTargets))):132;
  const DX=W+gap,contentWidth=P*2+(maxTargets-1)*DX+W;
  const width=Math.max(fit?available:700,contentWidth),height=Math.max(180,display.length*rowHeight+P);
  svg.setAttribute("viewBox","0 0 "+width+" "+height);svg.setAttribute("width",width);svg.setAttribute("height",height);
  if(!display.length){const msg=S("text",{x:P,y:70,fill:"#d1cbd0","font-size":15});msg.textContent="No observed route for these endpoints and exclusions.";svg.append(msg);return;}
  const defs=S("defs");
  const colors={chosen:"#57cf9a",alternate:"#a9a6ad",excluded:"#ff667e"};
  for(const [status,color] of Object.entries(colors)){
    const marker=S("marker",{id:"lane-"+status,markerWidth:8,markerHeight:8,refX:6,refY:3,orient:"auto",markerUnits:"strokeWidth"});
    marker.append(S("path",{d:"M0 0 L6 3 L0 6 Z",fill:color}));defs.append(marker);
  }
  svg.append(defs);
  for(const [index,item] of display.entries()){
    const {route:lane,status}=item,targets=routeTargets(lane),y=P+index*rowHeight,color=colors[status];
    const heading=S("text",{x:P,y:y+13,fill:color,"font-size":13,"font-weight":700});
    heading.textContent=(status==="chosen"?"Selected · recorded checks passed":status==="alternate"?"Observed alternate":"Excluded by your scenario / flag")+" · "+lane.cost+" GET hops";svg.append(heading);
    const positions=targets.map((path,i)=>({path,x:P+i*DX,y:y+29}));
    let hopIndex=0;
    for(const step of lane.steps){
      const requested=[step.href,...step.redirects];
      for(const [j,target] of requested.entries()){
        const a=positions[hopIndex],b=positions[hopIndex+1],line=S("path",{d:"M"+(a.x+W+3)+" "+(a.y+H/2)+" H"+(b.x-4),fill:"none",stroke:color,
          "stroke-width":status==="chosen"?2.8:1.6,"stroke-dasharray":status==="alternate"?"4 4":status==="excluded"?"6 3":"none",
          "marker-end":"url(#lane-"+status+")","stroke-linecap":"round"});
        line.setAttribute("data-link",step.from+"|"+step.href);
        const tip=S("title");tip.textContent=(j===0?"Observed hyperlink: ":"Observed redirect: ")+target;line.append(tip);svg.append(line);hopIndex++;
      }
    }
    for(const [i,{path,x,y:ny}] of positions.entries()){
      const flagged=flags.includes(path),known=graph.nodes.includes(path),endpoint=i===0||i===positions.length-1;
      const g=S("g",{"data-path":path});
      g.classList.add("graph-node","lane-"+status);if(known){g.setAttribute("tabindex","0");g.setAttribute("role","button");g.setAttribute("aria-label","Set "+role+" to "+path);g.addEventListener("click",()=>choose(path));g.addEventListener("keydown",event=>{if(event.key==="Enter"||event.key===" "){event.preventDefault();choose(path);}});}
      const border=flagged?"#ff667e":status==="chosen"?"#4fae85":status==="excluded"?"#9d3a4c":"#66636b";
      g.append(S("rect",{x,y:ny,width:W,height:H,rx:7,fill:flagged?"#300a13":status==="chosen"?"#0c1b15":"#1d1c21",stroke:border,"stroke-width":endpoint?1.8:1}));
      const label=S("text",{x:x+10,y:ny+17,fill:"#f3f2f3","font-size":12,"font-family":"ui-monospace,Consolas,monospace"});const chars=Math.max(6,Math.floor((W-19)/7));label.textContent=path.length>chars?path.slice(0,chars-1)+"…":path;g.append(label);
      const info=S("text",{x:x+10,y:ny+32,fill:flagged?"#ffc0cd":color,"font-size":10});info.textContent=flagged?"USER EXCLUDED":i===0?"START":i===positions.length-1?"DESTINATION":known?"OBSERVED PAGE":"REDIRECT HOP";g.append(info);
      const tip=S("title");tip.textContent=path;g.append(tip);svg.append(g);
    }
  }
}
function renderEvidence(){
  const target=$("rejections");target.replaceChildren();
  if(!graph){target.append(E("p","Load a graph to review evidence."));return;}
  for(const r of graph.rejections??[]){
    const row=E("div",undefined,isRejected(r.reason)?"evidence-row blocked-evidence":"evidence-row unknown-evidence");
    row.append(E("strong",isRejected(r.reason)?"Rejected by checks":"Not observed"),E("code",r.from),E("span",r.reason.replaceAll("_"," ").toLowerCase()+" · "+r.count));target.append(row);
  }
  for(const path of manualFlags){
    const row=E("div",undefined,"evidence-row blocked-evidence");row.append(E("strong","Excluded by you"),E("code",path),E("span","Planner excludes every dependent hop."));target.append(row);
  }
  if(!target.childElementCount)target.append(E("p",graph.version===1?"Older capture: individual rejection causes unknown.":"No rejection details recorded in this capture."));
  $("flag-count").textContent=manualFlags.size+" excluded";
}
function renderFlags(){
  const root=$("flag-list");root.replaceChildren();if(!graph)return;
  const paths=[...new Set([...graph.nodes,...graph.edges.flatMap(e=>[e.href,...e.redirects])])].sort();
  const filter=$("flag-filter").value.toLowerCase();
  for(const path of paths.filter(x=>x.toLowerCase().includes(filter)).slice(0,128)){
    const button=E("button",manualFlags.has(path)?"Unflag "+path:"Flag "+path,"minor flag-option");button.type="button";
    button.setAttribute("aria-pressed",String(manualFlags.has(path)));
    button.addEventListener("click",()=>{
      if(manualFlags.has(path))manualFlags.delete(path);else if(manualFlags.size<31)manualFlags.add(path);else{announce("Maximum 31 manual document exclusions.",true);return;}
      forcedRoute=null;render();
    });root.append(button);
  }
}
function renderRoute(){
  $("start").textContent=start??"—";$("destination").textContent=destination??"—";
  const steps=$("steps");steps.replaceChildren();
  route=forcedRoute??(start&&destination?(routeFlags().includes(start)||routeFlags().includes(destination)?null:findRoute(eligibleGraph(),start,destination)):null);
  $("cost").textContent=route?String(route.cost):"—";$("metric-cost").textContent=route?String(route.cost):"—";$("export").disabled=!route;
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
function render(){traceToken++;renderRoute();renderList();renderMap();renderContingencies();renderEvidence();renderFlags();$("trace").disabled=!graph||!start||!destination||!!blockedPath||!!forcedRoute||routeFlags().includes(start)||routeFlags().includes(destination);$("preset-save").disabled=!route||libraryUnavailable;$("trace-status").textContent="Actual settled-node and edge-relaxation sequence.";}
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
  }catch{if(token===graphLoad)announce("Graph import rejected. Select a valid, bounded Waymark graph v1 or v2 JSON file. Existing selection preserved.",true);}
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
  contingencies=graph&&start&&destination&&!manualFlags.has(start)&&!manualFlags.has(destination)?analyzeContingencies(excludedGraph(graph,[...manualFlags]),start,destination):null;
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
      E("p",item.route.cost+" GET hops · "+item.graph.diagnostics.status+" capture · "+(item.excludedPaths?.length??0)+" exclusions · "+(item.flag==="review"?"Flagged for review":"No manual flag")));
    const actions=E("div",undefined,"preset-actions");
    actions.append(makeButton("Load",()=>{setGraph(item.graph,"Saved preset");start=item.route.start;destination=item.route.destination;manualFlags=new Set(item.excludedPaths??[]);forcedRoute=item.route;render();saveStudio(updateStudio(studio,"loaded",item.id,Date.now()));}),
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
  try{const next=updateStudio(studio,"saved",{id:crypto.randomUUID(),name,graph:structuredClone(graph),route:structuredClone(route),flag:"clear",excludedPaths:[...manualFlags]},Date.now());
    if(saveStudio(next))$("preset-name").value="";}
  catch{setLibraryMessage("Could not save: library cap reached or route evidence inconsistent.");}
});
$("trace").addEventListener("click",async()=>{
  if(!graph||!start||!destination||blockedPath||forcedRoute)return;
  const token=++traceToken,{frames,route:result}=traceRoute(eligibleGraph(),start,destination);
  const nodes=[...$("graph").querySelectorAll("[data-path]")];
  const edges=[...$("graph").querySelectorAll("[data-link]")];
  for(const n of nodes)n.classList.remove("settled","current");
  for(const n of edges)n.classList.remove("relaxed");
  const reduce=matchMedia("(prefers-reduced-motion: reduce)").matches;
  for(const [i,frame] of frames.entries()){
    if(token!==traceToken)return;
    for(const n of nodes)n.classList.remove("current");
    for(const n of nodes.filter(n=>n.getAttribute("data-path")===frame.node))n.classList.add("settled","current");
    for(const e of frame.relaxed)for(const line of edges.filter(n=>n.getAttribute("data-link")===e.from+"|"+e.href))line.classList.add("relaxed");
    $("trace-status").textContent=(i+1)+" / "+frames.length+" · Settled "+frame.node+" · cost "+frame.cost+" · "+frame.relaxed.length+" relaxed edges";
    if(!reduce)await new Promise(resolve=>setTimeout(resolve,190));
  }
  if(token===traceToken){for(const n of nodes)n.classList.remove("current");for(const line of edges)line.classList.remove("relaxed");$("trace-status").textContent=result?"Search complete · "+result.cost+" GET hops · "+frames.length+" settled nodes":"Search complete · no observed route";}
});
$("flag-filter").addEventListener("input",renderFlags);
$("clear-flags").addEventListener("click",()=>{manualFlags.clear();forcedRoute=null;render();});
window.addEventListener("resize",()=>{traceToken++;renderMap();});
renderLibrary();
example();

// Sidebar links remain ordinary fragment navigation; reflect deliberate navigation.
const navigation=[...document.querySelectorAll(".sidebar nav a")];
function updateNavigation(){const active=location.hash||"#overview";for(const link of navigation){if(link.hash===active)link.setAttribute("aria-current","location");else link.removeAttribute("aria-current");}}
window.addEventListener("hashchange",updateNavigation);updateNavigation();
