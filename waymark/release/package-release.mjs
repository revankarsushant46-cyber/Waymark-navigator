import {mkdtemp,readFile,readdir,rm,writeFile} from "node:fs/promises";
import {resolve,join,relative} from "node:path";
import {tmpdir} from "node:os";
import {fileURLToPath} from "node:url";
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {makeStoredZip} from "./zip.mjs";
const output=resolve(process.argv[2]??"Waymark-Navigator-v0.9.1.zip"),root=fileURLToPath(new URL("../",import.meta.url)),temp=await mkdtemp(join(tmpdir(),"waymark-release-"));
try{
 for(const [script,name] of [["extension/package.mjs","waymark-extension"],["native/package.mjs","waymark-runner"]]){
  const child=spawnSync(process.execPath,[join(root,script),join(temp,name)],{stdio:"inherit"});if(child.status!==0)throw Error("Packaging failed.");
 }
 const entries=[];async function walk(dir){for(const item of await readdir(dir,{withFileTypes:true})){const p=join(dir,item.name);if(item.isDirectory())await walk(p);else if(item.isFile())entries.push({name:relative(temp,p).replaceAll("\\","/"),bytes:await readFile(p)});else throw Error("Unpackaged special file.");}}
 await walk(temp);const zip=makeStoredZip(entries);await writeFile(output,zip);console.log(createHash("sha256").update(zip).digest("hex")+"  "+output);
}finally{await rm(temp,{recursive:true,force:true});}
