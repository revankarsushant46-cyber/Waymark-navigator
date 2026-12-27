/** Offline single-document outage sensitivity on observed graph evidence only. */
import {validateGraph,findRoute,safePath,WaymarkError} from "./model.mjs";
export function planWithoutDocument(graph,start,destination,blockedPath){
  validateGraph(graph);safePath(start);safePath(destination);safePath(blockedPath);
  if(!graph.nodes.includes(start)||!graph.nodes.includes(destination))throw new WaymarkError("FORMAT_INVALID","Both endpoints must be observed graph nodes.");
  // Keep node identity and capture metadata; exclude all edges which either
  // originate at, or issue a document GET to, the unavailable path.
  // Aliases can share indirect redirect hops; deleting just one edge is unsound.
  if(blockedPath===start||blockedPath===destination)return null;
  const edges=graph.edges.filter(e=>e.from!==blockedPath&&e.href!==blockedPath&&!e.redirects.includes(blockedPath));
  return findRoute({...graph,edges},start,destination);
}
export function analyzeContingencies(graph,start,destination){
  validateGraph(graph);const baseline=findRoute(graph,start,destination);
  const report={schema:"waymark.contingency",version:1,origin:graph.origin,start,destination,
    captureStatus:graph.diagnostics.status,captureReason:graph.diagnostics.reason,baseline,cases:[]};
  if(!baseline)return report;
  const paths=new Set([start,...baseline.steps.flatMap(e=>[e.href,...e.redirects])]);
  // Each baseline GET target, including endpoints, is considered once.
  // No measured availability, probability or network requests are implied.
  for(const path of paths){
    const alternate=planWithoutDocument(graph,start,destination,path);
    report.cases.push({path,status:alternate?"alternate-observed":"no-observed-alternate",
      cost:alternate?.cost??null,steps:alternate?.steps.length??null,
      extraCost:alternate?alternate.cost-baseline.cost:null});
  }
  return report;
}
