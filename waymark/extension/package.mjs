import {cp,mkdir,copyFile} from "node:fs/promises";
import {resolve,dirname} from "node:path";
import {fileURLToPath} from "node:url";
const root=dirname(fileURLToPath(import.meta.url)),dest=resolve(process.argv[2]||"waymark-extension-dist");
if(dest===root||dest===dirname(root))throw Error("Choose a separate output directory.");
await mkdir(dest,{recursive:false});
for(const file of ["manifest.json","popup.html","popup.css","popup.mjs","worker.mjs","inspector.mjs","README.md"])await copyFile(resolve(root,file),resolve(dest,file));
await copyFile(resolve(root,"../lib/model.mjs"),resolve(dest,"model.mjs"));

await cp(resolve(root,"../workspace/assets"),resolve(dest,"assets"),{recursive:true});
