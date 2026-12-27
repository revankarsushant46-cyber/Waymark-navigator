import {open,lstat,writeFile} from "node:fs/promises";
import {constants as C} from "node:fs";
import {LIMITS,WaymarkError,parseArtifact,artifactJSON} from "./model.mjs";
const bad=(message)=>new WaymarkError("FORMAT_INVALID",message);
export async function readArtifact(path){
  // Avoid FIFO/device hangs, including a pathname replaced between checks.
  const before=await lstat(path);
  if(!before.isFile())throw bad("Artifact input must be a regular file.");
  const fh=await open(path,C.O_RDONLY|(C.O_NONBLOCK||0)|(C.O_NOFOLLOW||0));
  try{
    const stat=await fh.stat();
    if(!stat.isFile()||stat.size>LIMITS.artifactBytes)throw bad("Artifact exceeds bounded regular-file input.");
    const buffer=Buffer.alloc(LIMITS.artifactBytes+1);
    let offset=0;
    while(offset<buffer.length){
      const {bytesRead}=await fh.read(buffer,offset,buffer.length-offset,null);
      if(!bytesRead)break;offset+=bytesRead;
    }
    if(offset>LIMITS.artifactBytes)throw bad("Artifact exceeds input limit.");
    let text;try{text=new TextDecoder("utf-8",{fatal:true}).decode(buffer.subarray(0,offset));}
    catch{throw bad("Artifact must be UTF-8.");}
    return parseArtifact(text);
  }finally{await fh.close();}
}
export async function ensureNewOutput(path,suffix){
  if(typeof path!=="string"||!path.endsWith(suffix))throw bad("Output must use "+suffix);
  try{await lstat(path);throw bad("Output exists; choose a new filename.");}
  catch(e){if(e.code!=="ENOENT")throw e;}
}
export async function writeArtifact(path,value){
  const text=artifactJSON(value);
  if(Buffer.byteLength(text)>LIMITS.artifactBytes)throw bad("Artifact exceeds output limit.");
  // Exclusive creation is the final safety check even if destination changed.
  const fh=await open(path,"wx",0o600);
  try{await fh.writeFile(text,"utf8");}finally{await fh.close();}
}
