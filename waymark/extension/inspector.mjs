import {localOrigin,safePath,validateRoute} from "./model.mjs";
export const sessionKey=id=>"waymark-tab:"+id;
export function scopeOf(raw){
  let url;try{url=new URL(raw);}catch{return null;}
  if(url.username||url.password)return null;
  if(url.protocol==="https:")return {origin:url.origin,kind:"https",path:null};
  try{localOrigin(url.origin);if(url.search||url.hash)return null;return {origin:url.origin,kind:"loopback",path:safePath(url.pathname)};}catch{return null;}
}
export function newSession(scope){return {origin:scope.origin,kind:scope.kind,route:null,excludedPaths:[],index:0,pending:false,stopped:false,stale:false};}
export function routeAllowed(route,flags=[]){
  if(!Array.isArray(flags)||flags.length>31||new Set(flags).size!==flags.length)return false;
  try{flags.forEach(safePath);validateRoute(route);}catch{return false;}
  const blocked=new Set(flags);return !blocked.has(route.start)&&!route.steps.some(e=>blocked.has(e.from)||blocked.has(e.href)||e.redirects.some(x=>blocked.has(x)));
}
export function bindRoute(session,route){
  validateRoute(route);if(session.kind!=="loopback"||route.origin!==session.origin||!routeAllowed(route,session.excludedPaths??[]))throw Error("Route origin or exclusion mismatch.");
  return {...session,route,index:0,pending:false,stopped:false,stale:true};
}
export function evaluateSession(session,scope,observation){
  if(session.origin!==scope.origin||session.kind!==scope.kind)return {...session,stopped:true,pending:false,stale:true};
  if(session.stopped)return session;
  if(observation.barrier)return {...session,stopped:true,pending:false,stale:false};
  if(!session.route)return {...session,stale:false};
  const next=session.route.steps[session.index],expected=session.pending?next?.to:(next?.from??session.route.destination);
  if(scope.path!==expected||(!session.pending&&next&&!observation.links.includes(next.href)))
    return {...session,stopped:true,pending:false,stale:false};
  return {...session,index:session.pending?session.index+1:session.index,pending:false,stale:false};
}
export function armManual(session,scope,observation){
  const checked=evaluateSession(session,scope,observation);
  if(checked.stopped||checked.stale||checked.pending||!checked.route?.steps[checked.index])return checked;
  return {...checked,pending:true};
}
/** Serialized by chrome.scripting in ISOLATED world; no imported state/credentials.
 * HTTPS returns aggregate link metadata only; owned loopback may return eligible paths.
 * Literal query is ephemeral: scan bounded visible text nodes, return count + scope only. */
export function inspectDocument({origin,kind,needle}){
  if(location.origin!==origin)return {mismatch:true};
  const auth=!!document.querySelector('input[type="password"],input[autocomplete="one-time-code"],form[action*="login" i],form[action*="signin" i]');
  const challenge=!!document.querySelector('[data-sitekey],iframe[src*="captcha" i],[id*="captcha" i]');
  const protectedSegments=new Set(["account","accounts","admin","api","auth","authenticate","billing","buy","captcha","cart","challenge","checkout","confirm","delete","download","login","log-in","logout","log-out","oauth","payment","payments","password","profile","purchase","register","remove","reset","secret","session","settings","sign-in","sign-up","signin","signup","sso","submit","token","unsubscribe","verify"]);
  const anchors=document.querySelectorAll("a[href]"),links=new Set();
  let same=0,cross=0,unsupported=0;
  const validPath=p=>/^\/[A-Za-z0-9_./~-]*$/.test(p)&&p.length<=256&&!p.includes("//")&&!p.split("/").some(s=>s==="."||s===".."||s.length>48||protectedSegments.has(s.toLowerCase().split(".")[0]));
  for(let i=0;i<Math.min(anchors.length,128);i++){
    const a=anchors[i],raw=a.getAttribute("href"),target=(a.getAttribute("target")||"").toLowerCase();
    if(!raw||raw.length>512||/[\s\\%?#\u0000-\u001f\u007f]/.test(raw)||raw.startsWith("//")||raw.split("/").some(p=>p==="."||p==="..")||
      a.hasAttribute("download")||a.hasAttribute("onclick")||a.hasAttribute("ping")||(target&&target!=="_self")||/\bnofollow\b/i.test(a.getAttribute("rel")||"")){
      unsupported++;continue;}
    let url;try{url=new URL(raw,location.href);}catch{unsupported++;continue;}
    if(url.origin!==origin){cross++;continue;}
    if(url.username||url.password||url.search||url.hash||!validPath(url.pathname)){unsupported++;continue;}
    same++;if(kind==="loopback")links.add(url.pathname);
  }
  let count=0,checked=0,characters=0,truncated=false;
  if(needle&&typeof needle==="string"&&needle.length<=80&&!auth&&!challenge){
    const query=needle.toLocaleLowerCase(),walker=document.createTreeWalker(document.body||document.documentElement,NodeFilter.SHOW_TEXT);
    let node;
    while((node=walker.nextNode())){
      if(++checked>1200){truncated=true;break;}
      const el=node.parentElement;
      if(!el||el.closest('script,style,noscript,form,input,textarea,select,option,[contenteditable],[hidden],[aria-hidden="true"]')||
         !el.getClientRects().length||getComputedStyle(el).visibility!=="visible")continue;
      const remaining=32000-characters;if(remaining<=0){truncated=true;break;}
      const chunk=node.textContent.slice(0,remaining);characters+=chunk.length;
      const value=chunk.toLocaleLowerCase();let index=0;
      while((index=value.indexOf(query,index))!==-1){count++;index+=query.length;}
      if(node.textContent.length>chunk.length){truncated=true;break;}
    }
  }
  return {mismatch:false,barrier:auth||challenge,auth,challenge,same,cross,unsupported,
    links:kind==="loopback"?[...links].sort().slice(0,32):[],
    linkTruncated:anchors.length>128||links.size>32,queryChecked:!!needle&&!auth&&!challenge,count,characters,truncated};
}
