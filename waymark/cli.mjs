import {fileURLToPath} from "node:url";
import {LIMITS,WaymarkError,localOrigin,safePath,validateGraph,validateRoute,findRoute,artifactJSON} from "./lib/model.mjs";
import {analyzeContingencies,planWithoutDocument} from "./lib/contingency.mjs";
import {auditRoute} from "./lib/audit.mjs";
import {discover,replayRoute} from "./lib/engine.mjs";
import {readArtifact,ensureNewOutput,writeArtifact} from "./lib/artifacts.mjs";
import {createWorkspaceServer} from "./lib/workspace-server.mjs";

const usage=`Waymark Navigator · local experiment v0.7
  node cli.mjs discover --origin http://127.0.0.1:4180 --start / --owned-local --out map.json [--max-pages 16] [--max-requests 24] [--max-body-bytes 1048576] [--max-network-ms 10000]
  node cli.mjs plan --graph map.json --from / --to /guide --out guide.waymark [--avoid-path /docs]
  node cli.mjs contingency --graph map.json --from / --to /guide --out contingency.json
  node cli.mjs audit --graph updated.json --route guide.waymark --out audit.json
  node cli.mjs replay --origin http://127.0.0.1:4180 --owned-local --route guide.waymark [--out replay.json] [--max-requests 24]
  node cli.mjs workspace [--port 4175]
Only explicitly owned, read-only numeric-loopback HTTP fixtures. No external sites, auth, forms, downloads or CAPTCHA work.
`;
function parseArgs(args,required,optional=[],boolean=[]){
  const allowed=new Set([...required,...optional,...boolean]),result={};
  for(let i=0;i<args.length;i++){
    const token=args[i];
    if(!token.startsWith("--"))throw new WaymarkError("FORMAT_INVALID","Expected named arguments.");
    const key=token.slice(2);
    if(!allowed.has(key)||Object.hasOwn(result,key))throw new WaymarkError("FORMAT_INVALID","Unexpected or duplicate option.");
    if(boolean.includes(key)){result[key]=true;continue;}
    const value=args[++i];
    if(!value||value.startsWith("--"))throw new WaymarkError("FORMAT_INVALID","Missing option value.");
    result[key]=value;
  }
  for(const key of required)if(!Object.hasOwn(result,key))throw new WaymarkError("FORMAT_INVALID","Missing --"+key);
  return result;
}
function parseIntRange(raw,defaultValue,min,max){
  if(raw===undefined)return defaultValue;
  if(!/^[0-9]+$/.test(raw))throw new WaymarkError("FORMAT_INVALID","Expected bounded integer.");
  const value=Number(raw);
  if(!Number.isSafeInteger(value)||value<min||value>max)throw new WaymarkError("FORMAT_INVALID","Integer outside allowed range.");
  return value;
}
export async function main(argv){
  const [command,...args]=argv;
  if(!command||command==="--help"||command==="help"){process.stdout.write(usage);return 0;}
  if(command==="workspace"){
    const o=parseArgs(args,[],["port"]);const port=parseIntRange(o.port,4175,1024,65535);
    const server=createWorkspaceServer();
    await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(port,"127.0.0.1",resolve);});
    console.log("Waymark workspace: http://127.0.0.1:"+port+" (local files only; Ctrl+C to stop)");
    return 0;
  }
  if(command==="plan"){
    const o=parseArgs(args,["graph","from","to","out"],["avoid-path"]);
    await ensureNewOutput(o.out,".waymark");
    const graph=validateGraph(await readArtifact(o.graph));
    const route=o["avoid-path"]?planWithoutDocument(graph,o.from,o.to,o["avoid-path"]):findRoute(graph,o.from,o.to);
    if(!route)throw new WaymarkError("MISSING_LINK","No verified route in this graph.");
    await writeArtifact(o.out,route);process.stdout.write(artifactJSON(route));return 0;
  }
  if(command==="contingency"){
    const o=parseArgs(args,["graph","from","to","out"]);
    await ensureNewOutput(o.out,".json");
    const result=analyzeContingencies(await readArtifact(o.graph),o.from,o.to);
    await writeArtifact(o.out,result);process.stdout.write(artifactJSON(result));
    return result.baseline?0:2;
  }
  if(command==="audit"){
    const o=parseArgs(args,["graph","route","out"]);
    await ensureNewOutput(o.out,".json");
    const result=auditRoute(await readArtifact(o.route),await readArtifact(o.graph));
    await writeArtifact(o.out,result);
    process.stdout.write(artifactJSON(result));
    return result.status==="matched"?0:2;
  }
  if(command==="discover"||command==="replay"){
    const o=command==="discover"?parseArgs(args,["origin","start","out","owned-local"],["max-pages","max-requests","max-body-bytes","max-network-ms"],["owned-local"])
      :parseArgs(args,["origin","route","owned-local"],["out","max-requests","max-body-bytes","max-network-ms"],["owned-local"]);
    localOrigin(o.origin);
    if(command==="discover"){safePath(o.start);await ensureNewOutput(o.out,".json");}
    else if(o.out)await ensureNewOutput(o.out,".json");
    const route=command==="replay"?validateRoute(await readArtifact(o.route)):null;
    if(route&&route.origin!==o.origin)throw new WaymarkError("ORIGIN_BLOCKED","Route does not match explicitly declared origin.");
    const maxPages=parseIntRange(o["max-pages"],LIMITS.pages,1,LIMITS.pages);
    const maxRequests=parseIntRange(o["max-requests"],LIMITS.requests,1,LIMITS.requests);
    const maxBodyBytes=parseIntRange(o["max-body-bytes"],LIMITS.defaultBodyBytes,1,LIMITS.totalBodyBytes);
    const maxNetworkMs=parseIntRange(o["max-network-ms"],LIMITS.defaultNetworkMs,1,LIMITS.totalNetworkMs);
    if(route&&route.cost+1>maxRequests){
      const result={schema:"waymark.replay",version:1,status:"stopped",reason:"REQUEST_BUDGET",verifiedSteps:0,lastVerified:null,requests:0};
      if(o.out)await writeArtifact(o.out,result);
      process.stdout.write(artifactJSON(result));return 2;
    }
    // Do not load/start Chromium until arguments and artifacts pass checks.
    const {createBrowserAdapter}=await import("./lib/browser.mjs");
    const adapter=await createBrowserAdapter(o.origin,{maxRequests,maxBodyBytes,maxNetworkMs});
    let result;
    try{
      result=command==="discover"?await discover(adapter,{origin:o.origin,start:o.start,maxPages}):await replayRoute(adapter,route);
    }finally{await adapter.close();}
    if(o.out)await writeArtifact(o.out,result);
    process.stdout.write(artifactJSON(result));
    return (result.diagnostics?.status||result.status)==="stopped"?2:0;
  }
  throw new WaymarkError("FORMAT_INVALID","Unknown command. Use --help.");
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
  main(process.argv.slice(2)).then(code=>{process.exitCode=code;}).catch(error=>{
    // Never echo arbitrary page content, URLs or unknown exception details.
    const known=error instanceof WaymarkError;
    process.stderr.write((known?error.code+": "+error.message:"WAYMARK_ERROR: operation could not be completed (check installation and file paths).")+"\n");
    process.exitCode=2;
  });
}
