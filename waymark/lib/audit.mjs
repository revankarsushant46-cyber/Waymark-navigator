/** Offline comparison: graph capture evidence, not proof of live reachability. */
import { WaymarkError, validateRoute, validateGraph, findRoute } from "./model.mjs";
export function auditRoute(route, graph) {
  validateRoute(route); validateGraph(graph);
  if(route.origin!==graph.origin)
    throw new WaymarkError("ORIGIN_BLOCKED","Route and graph origins differ.");
  const nodes=new Set(graph.nodes);
  const byLink=new Map(graph.edges.map(edge=>[edge.from+"\n"+edge.href,edge]));
  const checks=route.steps.map((step,index)=>{
    const seen=byLink.get(step.from+"\n"+step.href);
    const status=!seen?"not-observed":
      seen.to!==step.to || seen.cost!==step.cost ||
      JSON.stringify(seen.redirects)!==JSON.stringify(step.redirects)?"changed":"matched";
    return {index,from:step.from,href:step.href,status,expected:step,observed:seen??null};
  });
  const endpoints=nodes.has(route.start)&&nodes.has(route.destination);
  const status=!endpoints || checks.some(c=>c.status==="not-observed")?
    (checks.some(c=>c.status==="changed")?"changed":"inconclusive"):
    checks.some(c=>c.status==="changed")?"changed":"matched";
  const candidate=status!=="matched"&&endpoints?findRoute(graph,route.start,route.destination):null;
  return {schema:"waymark.audit",version:1,origin:route.origin,start:route.start,destination:route.destination,
    status,captureStatus:graph.diagnostics.status,captureReason:graph.diagnostics.reason,checks,candidate};
}
