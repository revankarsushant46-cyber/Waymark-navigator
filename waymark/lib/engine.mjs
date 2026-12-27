import { LIMITS, ERROR_CODES, REJECTION_CODES, WaymarkError, safePath, localOrigin, validateGraph, validateRoute } from "./model.mjs";

const recoverableDiscovery = new Set(["HTTP_STATUS","NON_HTML","NETWORK_ERROR","TIMED_OUT","RESPONSE_TOO_LARGE"]);
const errorCode = error => error instanceof WaymarkError && ERROR_CODES.includes(error.code) ? error.code : "BROWSER_ERROR";
function ensureAdapter(adapter, origin) {
  if (!adapter || adapter.origin !== origin || typeof adapter.visit !== "function")
    throw new WaymarkError("ORIGIN_BLOCKED","Adapter origin does not match requested scope.");
}
function validateObservation(observation, href) {
  if (!observation || !Array.isArray(observation.links) ||
      !Array.isArray(observation.redirects) || observation.redirects.length > LIMITS.redirects ||
      observation.links.length > LIMITS.linksPerPage ||
      !Number.isSafeInteger(observation.skipped) || observation.skipped<0 || observation.skipped>LIMITS.linksPerPage ||
      typeof observation.truncated!=="boolean")
    throw new WaymarkError("BROWSER_ERROR","Adapter returned an invalid observation.");
  [observation.path,...observation.links,...observation.redirects].forEach(safePath);
  if (observation.path !== (observation.redirects.at(-1) ?? href) ||
      new Set([href,...observation.redirects]).size !== 1 + observation.redirects.length)
    throw new WaymarkError("BROWSER_ERROR","Adapter returned inconsistent redirect provenance.");
  if(observation.rejections!==undefined){
    if(!Array.isArray(observation.rejections)||observation.rejections.length>REJECTION_CODES.length)throw new WaymarkError("BROWSER_ERROR","Invalid rejection counts.");
    const reasons=new Set();for(const r of observation.rejections){if(!r||Object.keys(r).sort().join(",")!=="count,reason"||!REJECTION_CODES.includes(r.reason)||reasons.has(r.reason)||!Number.isSafeInteger(r.count)||r.count<1||r.count>LIMITS.linksPerPage*4)throw new WaymarkError("BROWSER_ERROR","Invalid rejection counts.");reasons.add(r.reason);}
  }
  return observation;
}

/** Discovery explores only eligible read-only links. Successful observations are
 * cached, loops deduplicated, and protected/interrupted navigation stops the run. */
export async function discover(adapter,{origin,start,maxPages=LIMITS.pages}) {
  localOrigin(origin); safePath(start); ensureAdapter(adapter, origin);
  if (!Number.isSafeInteger(maxPages) || maxPages<1 || maxPages>LIMITS.pages)
    throw new WaymarkError("FORMAT_INVALID","Invalid page budget.");
  const nodes=[], edges=[], visited=new Map(), cache=new Map(), failed=new Map(), queue=[],rejections=new Map();
  function reject(from,reason,count=1){if(!REJECTION_CODES.includes(reason))return;const key=from+"\n"+reason,prev=rejections.get(key);rejections.set(key,{from,reason,count:Math.min(LIMITS.linksPerPage*5,(prev?.count||0)+count)});}
  let status="complete",reason="NONE",skipped=0, entry=start;
  async function visit(href) {
    if (cache.has(href)) return cache.get(href);
    if (failed.has(href)) throw failed.get(href);
    let observation;
    try { observation=validateObservation(await adapter.visit(href),href); }
    catch(error) {
      if(recoverableDiscovery.has(errorCode(error))) failed.set(href,error);
      throw error;
    }
    // A direct canonical GET must be observed as such, not inferred from an alias.
    // Refuse to merge contradictory observed link snapshots into one graph node.
    const previous=visited.get(observation.path);
    if(previous && (previous.truncated!==observation.truncated ||
       JSON.stringify([...new Set(previous.links)].sort())!==JSON.stringify([...new Set(observation.links)].sort())))
      throw new WaymarkError("DESTINATION_CHANGED","A verified page changed during discovery.");
    cache.set(href,observation);
    return observation;
  }
  function markVisited(observation) {
    if (!visited.has(observation.path)) {
      visited.set(observation.path,observation);
      nodes.push(observation.path); queue.push(observation.path);
      for(const r of observation.rejections??[])reject(observation.path,r.reason,r.count);
      skipped += Math.min(LIMITS.linksPerPage,observation.skipped || 0);
      if (observation.truncated && status==="complete") {status="bounded";reason="LINK_BUDGET";}
    }
  }
  function stop(error) {
    const code=errorCode(error);
    status=["REQUEST_BUDGET","BODY_BUDGET","NETWORK_TIME_BUDGET"].includes(code) ? "bounded" : "stopped";
    reason=code;
    if(nodes.length===0) status="stopped";
  }
  try {
    const initial=await visit(start);
    entry=initial.path;markVisited(initial);
  } catch(error) {stop(error);}
  scan:
  while(queue.length && status!=="stopped") {
    const from=queue.shift();
    const links=[...new Set(visited.get(from).links)].sort();
    for (const href of links) {
      if (!cache.has(href) && !failed.has(href) && nodes.length>=maxPages) {
        status="bounded";reason="PAGE_BUDGET";break scan;
      }
      let result;
      try { result=await visit(href); }
      catch(error) {
        const code=errorCode(error);
        reject(from,code);
        if(recoverableDiscovery.has(code)) { skipped++; continue; }
        stop(error);break scan;
      }
      if (!visited.has(result.path) && nodes.length>=maxPages) {
        status="bounded";reason="PAGE_BUDGET";break scan;
      }
      markVisited(result);
      edges.push({from,href,to:result.path,redirects:[...result.redirects],cost:1+result.redirects.length});
      if(edges.length>=LIMITS.edges) {status="bounded";reason="LINK_BUDGET";break scan;}
    }
  }
  return validateGraph({schema:"waymark.graph",version:2,origin,entry,nodes,edges,rejections:[...rejections.values()],
    diagnostics:{status,reason,requests:adapter.requests,skipped:Math.min(skipped,LIMITS.edges*2)}});
}

/** Replay verifies current document, link presence, redirect trace and destination.
 * No fallback route is invented. Each failure stops before the next action.
 * Successful results report paths/counters only, never page content. */
export async function replayRoute(adapter, route) {
  validateRoute(route); ensureAdapter(adapter,route.origin);
  let verifiedSteps=0,lastVerified=null,current;
  const outcome=(status,reason)=>({schema:"waymark.replay",version:1,status,reason,
    verifiedSteps,lastVerified,requests:adapter.requests});
  if(Number.isSafeInteger(adapter.remainingRequests)&&adapter.remainingRequests<route.cost+1)
    return outcome("stopped","REQUEST_BUDGET");
  try {
    current=validateObservation(await adapter.visit(route.start,[]),route.start);
    if(current.path!==route.start || current.redirects.length) return outcome("stopped","DESTINATION_CHANGED");
    lastVerified=current.path;
    for(const step of route.steps) {
      if (!current.links.includes(step.href)) return outcome("stopped","MISSING_LINK");
      current=validateObservation(await adapter.visit(step.href,step.redirects),step.href);
      if(current.path!==step.to || JSON.stringify(current.redirects)!==JSON.stringify(step.redirects))
        return outcome("stopped","DESTINATION_CHANGED");
      lastVerified=current.path;verifiedSteps++;
    }
    return outcome("verified","NONE");
  } catch(error) {return outcome("stopped",errorCode(error));}
}
