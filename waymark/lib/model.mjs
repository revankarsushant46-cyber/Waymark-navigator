/** Browser-independent data model. No I/O or execution capability in route files. */
export const LIMITS = Object.freeze({
  pages: 32, linksPerPage: 32, edges: 1024, redirects: 3, requests: 96,
  htmlBytes: 1024 * 1024, totalBodyBytes: 96 * 1024 * 1024, defaultBodyBytes: 16 * 1024 * 1024,
  totalNetworkMs: 480000, defaultNetworkMs: 30000, artifactBytes: 2 * 1024 * 1024, routeSteps: 31,
  pathLength: 256, navigationMs: 5000,
});
export class WaymarkError extends Error {
  constructor(code, message) { super(message); this.name = "WaymarkError"; this.code = code; }
}
function fail(code, message) { throw new WaymarkError(code, message); }

export function localOrigin(value) {
  // v0.1 is numeric loopback only, excluding DNS rebinding and external crawling.
  // Explicit high port, HTTP, no credentials/query/path, canonical bytes.
  if (typeof value !== "string" || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}$/.test(value))
    fail("ORIGIN_BLOCKED", "Use an explicit http://127.0.0.1:PORT origin (1024–65535).");
  const port = Number(value.slice(value.lastIndexOf(":") + 1));
  if (port < 1024 || port > 65535) fail("ORIGIN_BLOCKED", "Loopback port outside allowed range.");
  return value;
}
const protectedParts = new Set([
  "account", "accounts", "admin", "api", "auth", "authenticate", "billing", "buy",
  "captcha", "cart", "challenge", "checkout", "confirm", "delete", "download",
  "login", "log-in", "logout", "log-out", "oauth", "payment", "payments",
  "password", "profile", "purchase", "register", "remove", "reset", "secret",
  "session", "settings", "sign-in", "sign-up", "signin", "signup", "sso", "submit",
  "token", "unsubscribe", "verify",
]);
export function safePath(value) {
  if (typeof value !== "string" || value.length > LIMITS.pathLength ||
      !/^\/[A-Za-z0-9_./~-]*$/.test(value) || value.includes("//") ||
      value.split("/").some(part => part === "." || part === ".." || part.length>48))
    fail("UNSAFE_PATH", "Only simple absolute paths without query, fragment, or encoding are supported.");
  if (value.split("/").some(part => protectedParts.has(part.toLowerCase().split(".")[0])))
    fail("PROTECTED_PATH", "Protected/action-like path is not eligible for read-only navigation.");
  return value;
}
export function resolveLink(origin, from, raw) {
  localOrigin(origin); safePath(from);
  // Reject before URL normalization so backslashes, dot segments and encoded
  // characters cannot be normalized into an apparently safe destination.
  if (typeof raw !== "string" || raw.length > 512 || !raw || /[\s\\%?#\u0000-\u001f\u007f]/.test(raw) ||
      raw.startsWith("//") || raw.split("/").some(p => p === "." || p === ".."))
    fail("UNSAFE_LINK", "Link is outside the v0.1 URL grammar.");
  if(raw.includes(":") && raw!==origin && !raw.startsWith(origin+"/"))
    fail("OFF_ORIGIN", "Only the declared loopback origin is eligible.");
  let url;
  try { url = new URL(raw, origin + from); } catch { fail("UNSAFE_LINK", "Invalid link."); }
  if (url.origin !== origin || url.username || url.password || url.search || url.hash)
    fail("OFF_ORIGIN", "Only the declared loopback origin is eligible.");
  return safePath(url.pathname);
}
const keys = (obj, expected) => {
  if (!obj || typeof obj !== "object" || Array.isArray(obj))
    fail("FORMAT_INVALID", "Expected artifact object.");
  const actual=Object.keys(obj).sort(), names=[...expected].sort();
  if(actual.length!==names.length||actual.some((name,index)=>name!==names[index]))
    fail("FORMAT_INVALID", "Unexpected or missing fields in artifact.");
};
function number(value, max) {
  if (!Number.isSafeInteger(value) || value < 0 || value > max)
    fail("FORMAT_INVALID", "Artifact number outside supported bounds.");
}
function array(value, max) {
  if (!Array.isArray(value) || value.length > max)
    fail("FORMAT_INVALID", "Artifact array exceeds supported bounds.");
}
const STOP_CODES = new Set([
  "NONE", "REQUEST_BUDGET", "BODY_BUDGET", "NETWORK_TIME_BUDGET", "PAGE_BUDGET", "LINK_BUDGET", "AUTH_REQUIRED", "CHALLENGE",
  "PROTECTED_PATH", "OFF_ORIGIN", "UNSAFE_LINK", "UNSAFE_PATH", "UNSOLICITED_NAVIGATION",
  "POPUP", "META_REFRESH", "REDIRECT_LOOP", "REDIRECT_BUDGET", "RATE_LIMITED",
  "HTTP_STATUS", "RESPONSE_TOO_LARGE", "NON_HTML", "NETWORK_ERROR", "TIMED_OUT",
  "MISSING_LINK", "DESTINATION_CHANGED", "BROWSER_ERROR",
]);
export const ERROR_CODES = Object.freeze([...STOP_CODES]);
export const REJECTION_CODES=Object.freeze(["INTERACTION_EXCLUDED","OFF_ORIGIN","UNSAFE_LINK","UNSAFE_PATH","PROTECTED_PATH","AUTH_REQUIRED","CHALLENGE","UNSOLICITED_NAVIGATION","POPUP","META_REFRESH","REDIRECT_LOOP","REDIRECT_BUDGET","RATE_LIMITED","HTTP_STATUS","RESPONSE_TOO_LARGE","NON_HTML","NETWORK_ERROR","TIMED_OUT","DESTINATION_CHANGED","BROWSER_ERROR","REQUEST_BUDGET","BODY_BUDGET","NETWORK_TIME_BUDGET"]);
function validateStep(step) {
  keys(step, ["from", "href", "to", "redirects", "cost"]);
  safePath(step.from); safePath(step.href); safePath(step.to);
  array(step.redirects, LIMITS.redirects);
  step.redirects.forEach(safePath);
  if (new Set([step.href, ...step.redirects]).size !== 1 + step.redirects.length ||
      step.to !== (step.redirects.at(-1) ?? step.href) ||
      step.cost !== 1 + step.redirects.length)
    fail("FORMAT_INVALID", "Invalid redirect sequence or hop cost.");
  return step;
}
export function validateGraph(graph) {
  if (!graph||graph.schema !== "waymark.graph" || ![1,2].includes(graph.version)) fail("FORMAT_INVALID", "Unsupported graph version.");
  keys(graph, ["schema","version","origin","entry","nodes","edges","diagnostics",...(graph.version===2?["rejections"]:[])]);
  localOrigin(graph.origin); safePath(graph.entry);
  array(graph.nodes, LIMITS.pages); array(graph.edges, LIMITS.edges);
  const nodes = new Set();
  for (const path of graph.nodes) {
    safePath(path);
    if (nodes.has(path)) fail("FORMAT_INVALID", "Duplicate graph node.");
    nodes.add(path);
  }
  const edgeKeys = new Set();
  for (const step of graph.edges) {
    validateStep(step);
    if (!nodes.has(step.from) || !nodes.has(step.to)) fail("FORMAT_INVALID", "Edge references missing node.");
    const key = step.from + "\n" + step.href;
    if (edgeKeys.has(key)) fail("FORMAT_INVALID", "Duplicate source link edge.");
    edgeKeys.add(key);
  }
  if(graph.version===2){
    array(graph.rejections,LIMITS.edges);const seen=new Set();
    for(const r of graph.rejections){keys(r,["from","reason","count"]);safePath(r.from);
      if(!nodes.has(r.from)||!REJECTION_CODES.includes(r.reason)||!Number.isSafeInteger(r.count)||r.count<1||r.count>LIMITS.linksPerPage*5)fail("FORMAT_INVALID","Invalid redacted rejection evidence.");
      const key=r.from+"\n"+r.reason;if(seen.has(key))fail("FORMAT_INVALID","Duplicate rejection evidence.");seen.add(key);
    }
  }
  const d = graph.diagnostics;
  keys(d, ["status","reason","requests","skipped"]);
  if (!["complete","bounded","stopped"].includes(d.status) || !STOP_CODES.has(d.reason) ||
      (d.status === "complete") !== (d.reason === "NONE") ||
      (!nodes.has(graph.entry) && (d.status !== "stopped" || nodes.size !== 0)))
    fail("FORMAT_INVALID", "Invalid discovery diagnostics.");
  number(d.requests, LIMITS.requests); number(d.skipped, LIMITS.edges * 2);
  return graph;
}
export function validateRoute(route) {
  keys(route, ["schema","version","origin","start","destination","steps","cost"]);
  if (route.schema !== "waymark.route" || route.version !== 1) fail("FORMAT_INVALID", "Unsupported route version.");
  localOrigin(route.origin); safePath(route.start); safePath(route.destination);
  array(route.steps, LIMITS.routeSteps);
  let current = route.start, cost = 0;
  const visited = new Set([current]);
  for (const step of route.steps) {
    validateStep(step);
    if (step.from !== current || visited.has(step.to)) fail("FORMAT_INVALID", "Route is discontinuous or loops.");
    current = step.to; visited.add(current); cost += step.cost;
  }
  if (current !== route.destination || route.cost !== cost)
    fail("FORMAT_INVALID", "Route destination or cost mismatch.");
  return route;
}

/** Parse bounded JSON without ambiguous duplicate keys. Native parse validates syntax;
 * a small lexical walk checks duplicate decoded object keys and nesting. */
export function parseArtifact(text) {
  if (typeof text !== "string" || new TextEncoder().encode(text).length > LIMITS.artifactBytes)
    fail("FORMAT_INVALID", "Artifact exceeds size bound.");
  let object;
  try { object = JSON.parse(text); } catch { fail("FORMAT_INVALID", "Artifact is not valid JSON."); }
  let pos = 0;
  function ws() { while (pos < text.length && /\s/.test(text[pos])) pos++; }
  function str() {
    const start = pos++;
    while (pos < text.length) {
      const ch = text[pos++];
      if (ch === "\\") pos++;
      else if (ch === '"') return JSON.parse(text.slice(start,pos));
    }
    fail("FORMAT_INVALID", "Invalid JSON string.");
  }
  function visit(depth = 0) {
    if (depth > 16) fail("FORMAT_INVALID", "Artifact nesting too deep.");
    ws();
    if (text[pos] === "{") {
      pos++; ws(); const seen = new Set();
      if (text[pos] === "}") { pos++; return; }
      while (true) {
        ws(); const key = str();
        if (seen.has(key)) fail("FORMAT_INVALID", "Artifact contains duplicate object keys.");
        seen.add(key); ws(); pos++; visit(depth+1); ws();
        if (text[pos++] === "}") return;
      }
    }
    if (text[pos] === "[") {
      pos++; ws();
      if (text[pos] === "]") { pos++; return; }
      while (true) { visit(depth+1); ws(); if (text[pos++] === "]") return; }
    }
    if (text[pos] === '"') { str(); return; }
    while (pos<text.length && !/[\s,\]}]/.test(text[pos])) pos++;
  }
  visit();
  return object;
}
export function artifactJSON(value) { return JSON.stringify(value, null, 2) + "\n"; }

const compareText = (a,b) => a < b ? -1 : a > b ? 1 : 0;
/** Dijkstra with deterministic bytewise tie-breaking. Cost is HTTP GET hops,
 * never elapsed or estimated time. Small bounded graph: O(V² + E). */
export function findRoute(graph, start, destination, observe=null) {
  validateGraph(graph); safePath(start); safePath(destination);
  if (!graph.nodes.includes(start) || !graph.nodes.includes(destination))
    fail("FORMAT_INVALID", "Both endpoints must be verified graph nodes.");
  const outgoing = new Map(graph.nodes.map(n => [n,[]]));
  for (const edge of graph.edges) outgoing.get(edge.from).push(edge);
  for (const edges of outgoing.values()) edges.sort((a,b) => compareText(a.href,b.href));
  const dist = new Map([[start,{cost:0, signature:"", steps:[]}]]), done = new Set();
  while (true) {
    let current = null, best;
    for (const [node, record] of dist) {
      if (!done.has(node) && (!best || record.cost < best.cost ||
          (record.cost === best.cost && compareText(record.signature,best.signature)<0))) {
        current=node; best=record;
      }
    }
    if (current === null) return null;
    if (current === destination) { observe?.({node:current,cost:best.cost,relaxed:[]}); return validateRoute({schema:"waymark.route",version:1,origin:graph.origin,
      start,destination,steps:best.steps.map(s=>({...s,redirects:[...s.redirects]})),cost:best.cost}); }
    done.add(current); const relaxed=[];
    for (const edge of outgoing.get(current)) {
      if (done.has(edge.to)) continue;
      const candidate = {cost:best.cost+edge.cost,signature:best.signature+"\n"+edge.href+"\n"+edge.to,
        steps:[...best.steps,edge]};
      const prev = dist.get(edge.to);
      if (!prev || candidate.cost < prev.cost ||
          (candidate.cost === prev.cost && compareText(candidate.signature,prev.signature)<0)) {dist.set(edge.to,candidate);if(observe)relaxed.push({from:edge.from,href:edge.href,to:edge.to,cost:candidate.cost});}
    }
    observe?.({node:current,cost:best.cost,relaxed});
  }
}
