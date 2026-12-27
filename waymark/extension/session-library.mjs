import {validateRoute,safePath,WaymarkError} from "./model.mjs";
export const LIBRARY_KEY="waymark-local-routes-v1";
const bad=()=>{throw new WaymarkError("FORMAT_INVALID","Invalid local route library.");};
export function validateLibrary(value){
  if(!Array.isArray(value)||value.length>8)bad();
  const ids=new Set();
  for(const item of value){
    if(!item||Object.keys(item).sort().join(",")!=="id,name,route"||typeof item.id!=="string"||!/^[a-f0-9-]{36}$/.test(item.id)||ids.has(item.id)||
       typeof item.name!=="string"||!item.name.trim()||item.name.length>64)bad();
    ids.add(item.id);validateRoute(item.route);
  }
  if(new TextEncoder().encode(JSON.stringify(value)).length>256*1024)bad();
  return value;
}
export function changeLibrary(value,action,item){
  validateLibrary(value);let next;
  if(action==="save"){next=[...value,item];}
  else if(action==="remove"&&typeof item==="string"&&value.some(x=>x.id===item)){next=value.filter(x=>x.id!==item);}
  else bad();
  return validateLibrary(next);
}
