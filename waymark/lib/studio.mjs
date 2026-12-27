import {artifactJSON,validateGraph,validateRoute,findRoute,parseArtifact,WaymarkError} from "./model.mjs";
import {excludedGraph} from "./routes.mjs";
import {auditRoute} from "./audit.mjs";
export const STUDIO_LIMIT=1024*1024;
const bad=()=>{throw new WaymarkError("FORMAT_INVALID","Invalid or oversized local studio library.");};
const exact=(o,keys)=>o&&typeof o==="object"&&!Array.isArray(o)&&Object.keys(o).sort().join(",")===keys.sort().join(",");
export function emptyStudio(){return {schema:"waymark.studio",version:1,presets:[],history:[]};}
export function validateStudio(s){
  if(!exact(s,["schema","version","presets","history"])||s.schema!=="waymark.studio"||s.version!==1||
    !Array.isArray(s.presets)||s.presets.length>8||!Array.isArray(s.history)||s.history.length>40)bad();
  const ids=new Set();
  for(const item of s.presets){
    if(!exact(item,["id","name","graph","route","flag",...(Object.hasOwn(item,"excludedPaths")?["excludedPaths"]:[])])||typeof item.id!=="string"||!/^[a-f0-9-]{36}$/.test(item.id)||ids.has(item.id)||
      typeof item.name!=="string"||item.name.length<1||item.name.length>64||!["clear","review"].includes(item.flag))bad();
    ids.add(item.id);validateGraph(item.graph);validateRoute(item.route);
    const flags=item.excludedPaths??[];
    if(!Array.isArray(flags)||flags.length>31||flags.includes(item.route.start)||flags.includes(item.route.destination))bad();
    if(auditRoute(item.route,excludedGraph(item.graph,flags)).status!=="matched")bad();
  }
  for(const h of s.history){
    if(!exact(h,["action","name","at"])||!["saved","loaded","flagged","cleared","removed"].includes(h.action)||
       typeof h.name!=="string"||h.name.length<1||h.name.length>64||!Number.isSafeInteger(h.at)||h.at<0)bad();
  }
  if(new TextEncoder().encode(artifactJSON(s)).length>STUDIO_LIMIT)bad();
  return s;
}
export function readStudio(raw){return raw===null?emptyStudio():validateStudio(parseArtifact(raw));}
export function updateStudio(state,action,item,at){
  validateStudio(state);const next=structuredClone(state);
  let name;
  if(action==="saved"){
    if(next.presets.length>=8)bad();
    if(!item?.id||next.presets.some(p=>p.id===item.id))bad();
    next.presets.push(item);name=item.name;
  }else{
    const found=next.presets.find(p=>p.id===item);
    if(!found)bad();name=found.name;
    if(action==="removed")next.presets=next.presets.filter(p=>p.id!==item);
    else if(action==="flagged"||action==="cleared")found.flag=action==="flagged"?"review":"clear";
    else if(action!=="loaded")bad();
  }
  next.history.unshift({action,name,at});next.history=next.history.slice(0,40);
  return validateStudio(next);
}
export function traceRoute(graph,start,destination){
  const frames=[];const route=findRoute(graph,start,destination,frame=>frames.push(frame));
  return {route,frames};
}
