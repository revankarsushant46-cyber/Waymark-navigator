import {LIMITS,validateGraph,validateRoute,findRoute,safePath,WaymarkError} from "./model.mjs";
const key=e=>e.from+"\n"+e.href;
const sig=r=>r.steps.map(e=>key(e)+"\n"+e.to).join("\n");
const compare=(a,b)=>a.cost-b.cost||(sig(a)<sig(b)?-1:sig(a)>sig(b)?1:0);
export function excludedGraph(graph,flags=[]){
  validateGraph(graph);
  if(!Array.isArray(flags)||flags.length>LIMITS.pages||new Set(flags).size!==flags.length)throw new WaymarkError("FORMAT_INVALID","Invalid document exclusions.");
  flags.forEach(safePath);const blocked=new Set(flags);
  return {...graph,edges:graph.edges.filter(e=>!blocked.has(e.from)&&!blocked.has(e.href)&&!e.redirects.some(p=>blocked.has(p)))};
}
/** Yen's bounded k shortest loopless observed routes. Parallel aliases are
 * distinct directed edges; deterministic Dijkstra supplies each spur path.
 * No network activity or synthetic paths. */
export function routeLanes(graph,start,destination,flags=[],limit=4){
  const g=excludedGraph(graph,flags);safePath(start);safePath(destination);
  if(!g.nodes.includes(start)||!g.nodes.includes(destination))throw new WaymarkError("FORMAT_INVALID","Unknown route endpoint.");
  if(!Number.isSafeInteger(limit)||limit<1||limit>4)throw new WaymarkError("FORMAT_INVALID","Invalid lane limit.");
  if(flags.includes(start)||flags.includes(destination))return [];
  const first=findRoute(g,start,destination);if(!first)return [];
  const accepted=[first],candidates=new Map();
  for(let k=1;k<limit;k++){
    const prior=accepted.at(-1);
    for(let i=0;i<prior.steps.length;i++){
      const prefix=prior.steps.slice(0,i),spur=prior.steps[i].from;
      const priorNodes=new Set(prefix.map(e=>e.from));
      const removed=new Set();
      for(const a of accepted){
        if(a.steps.length>i&&prefix.every((edge,j)=>key(edge)===key(a.steps[j])))removed.add(key(a.steps[i]));
      }
      const edges=g.edges.filter(e=>!priorNodes.has(e.from)&&!priorNodes.has(e.to)&&!removed.has(key(e)));
      const suffix=findRoute({...g,edges},spur,destination);if(!suffix)continue;
      const steps=[...prefix,...suffix.steps],route=validateRoute({schema:"waymark.route",version:1,origin:g.origin,start,destination,steps,
        cost:steps.reduce((total,e)=>total+e.cost,0)});
      if(!accepted.some(a=>sig(a)===sig(route)))candidates.set(sig(route),route);
    }
    const next=[...candidates.values()].sort(compare)[0];if(!next)break;
    candidates.delete(sig(next));accepted.push(next);
  }
  return accepted;
}
export const isRejected=reason=>!["HTTP_STATUS","RESPONSE_TOO_LARGE","NON_HTML","NETWORK_ERROR","TIMED_OUT","REQUEST_BUDGET","BODY_BUDGET","NETWORK_TIME_BUDGET","BROWSER_ERROR","RATE_LIMITED"].includes(reason);
export const sameRoute=(a,b)=>a&&b&&a.start===b.start&&a.destination===b.destination&&sig(a)===sig(b);
