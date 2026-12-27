import {auditRoute} from "./audit.mjs";
import {routeLanes} from "./routes.mjs";
import {validateRoute,validateGraph} from "./model.mjs";
/** Offline evidence comparison on an explicitly captured local graph. */
export function reviewRoute(route,graph,flags=[]){
  validateRoute(route);validateGraph(graph);
  const audit=auditRoute(route,graph);
  const candidate=audit.status!=="matched"&&graph.nodes.includes(route.start)&&graph.nodes.includes(route.destination)?
    routeLanes(graph,route.start,route.destination,flags,1)[0]??null:null;
  return {...audit,candidate};
}
