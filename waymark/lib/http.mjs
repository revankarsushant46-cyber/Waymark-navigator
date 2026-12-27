/** The only network-capable adapter component: explicit numeric loopback GET.
 * Never use fetch/HTTP auto-redirect. No cookies, auth, proxy, or user headers. */
import http from "node:http";
import {LIMITS, WaymarkError, localOrigin, safePath, resolveLink} from "./model.mjs";

const error=(code,message)=>new WaymarkError(code,message);
export function getOwnedDocument(origin,path,{timeoutMs=LIMITS.navigationMs,maxBytes=LIMITS.htmlBytes,onBodyChunk=()=>{}}={}) {
  localOrigin(origin);safePath(path);
  return new Promise((resolve,reject)=>{
    let settled=false, timer, req;
    const finish=(err,value)=>{
      if(settled)return;
      settled=true;clearTimeout(timer);
      if(err)reject(err);else resolve(value);
    };
    req=http.request(origin+path,{
      method:"GET",agent:false,maxHeaderSize:16*1024,
      headers:{Accept:"text/html","Accept-Encoding":"identity","User-Agent":"Waymark-local/0.1"}
    },res=>{
      const status=res.statusCode||0;
      const done=(err,value)=>{finish(err,value);res.destroy();};
      if(status===401||status===403||res.headers["www-authenticate"])
        return done(error("AUTH_REQUIRED","Access or authentication stop."));
      if(status===429) return done(error("RATE_LIMITED","Origin requested fewer requests; stopped."));
      if(res.headers["cf-mitigated"]==="challenge") return done(error("CHALLENGE","Challenge response; stopped."));
      if([301,302,303,307,308].includes(status)){
        if(typeof res.headers.location!=="string") return done(error("HTTP_STATUS","Redirect has no Location."));
        let next;
        try { next=resolveLink(origin,path,res.headers.location); }
        catch(e){ return done(e); }
        return done(null,{redirect:next});
      }
      if(status!==200)return done(error("HTTP_STATUS","Expected HTTP 200 HTML."));
      const type=res.headers["content-type"];
      if(typeof type!=="string"||!/^text\/html(?:\s*;|$)/i.test(type)||
         (res.headers["content-encoding"]&&res.headers["content-encoding"]!=="identity")||
         /\battachment\b/i.test(res.headers["content-disposition"]||""))
        return done(error("NON_HTML","Only ordinary uncompressed HTML documents are supported."));
      if(res.headers["refresh"])return done(error("META_REFRESH","Refresh response is not eligible."));
      if(Number(res.headers["content-length"])>maxBytes)
        return done(error("RESPONSE_TOO_LARGE","HTML document exceeds byte budget."));
      let count=0;const buffers=[];
      res.on("data",chunk=>{
        if(settled)return;
        onBodyChunk(chunk.length);
        count+=chunk.length;
        if(count>maxBytes)done(error("RESPONSE_TOO_LARGE","HTML document exceeds byte budget."));
        else if(!settled)buffers.push(chunk);
      });
      res.on("end",()=>{
        if(settled)return;
        try{
          const body=new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(buffers,count));
          finish(null,{body});
        }catch{finish(error("NON_HTML","Document must be UTF-8 HTML."));}
      });
      res.on("aborted",()=>finish(error("NETWORK_ERROR","Incomplete HTML response.")));
      res.on("error",()=>finish(error("NETWORK_ERROR","Unable to read HTML response.")));
    });
    req.on("error",()=>finish(error("NETWORK_ERROR","Unable to retrieve local document.")));
    // Absolute request deadline, not just socket inactivity.
    timer=setTimeout(()=>{finish(error("TIMED_OUT","Local document deadline exceeded."));req.destroy();},timeoutMs);
    timer.unref();
    req.end();
  });
}

export async function retrieveOwnedPage(origin,href,get,{maxRedirects=LIMITS.redirects,expectedRedirects=null}={}) {
  localOrigin(origin);safePath(href);
  if(expectedRedirects!==null && (!Array.isArray(expectedRedirects)||expectedRedirects.length>maxRedirects))
    throw error("FORMAT_INVALID","Invalid expected redirect trace.");
  expectedRedirects?.forEach(safePath);
  let path=href;const redirects=[];
  while(true){
    const result=await get(origin,path);
    if (!("redirect" in result)) {
      if(expectedRedirects!==null && redirects.length!==expectedRedirects.length)
        throw error("DESTINATION_CHANGED","Observed redirect sequence ended early.");
      return {path,redirects,body:result.body};
    }
    if(redirects.length>=maxRedirects)
      throw error("REDIRECT_BUDGET","Redirect hop budget exceeded.");
    const next=safePath(result.redirect);
    if(expectedRedirects!==null && next!==expectedRedirects[redirects.length])
      throw error("DESTINATION_CHANGED","Unexpected redirect; target was not requested.");
    if(new Set([href,...redirects]).has(next))
      throw error("REDIRECT_LOOP","Repeated redirect target.");
    redirects.push(next);path=next;
  }
}

/** Conservatively bound aggregate eligible HTML body work and HTTP waiting.
 * Time is monotonic cumulative GET duration; not browser runtime or hard realtime.
 * Byte accounting includes delivered partial/invalid HTML chunks, but not
 * headers, redirect bodies, or bytes still buffered by the OS/socket. */
export function createOwnedRetrievalGate(origin,{maxRequests=LIMITS.requests,
  maxBodyBytes=LIMITS.defaultBodyBytes,maxNetworkMs=LIMITS.defaultNetworkMs}={}){
  localOrigin(origin);
  for(const [value,cap] of [[maxRequests,LIMITS.requests],[maxBodyBytes,LIMITS.totalBodyBytes],[maxNetworkMs,LIMITS.totalNetworkMs]]){
    if(!Number.isSafeInteger(value)||value<1||value>cap)
      throw error("FORMAT_INVALID","Invalid aggregate retrieval budget.");
  }
  let requests=0,bodyBytes=0,networkMs=0,busy=false,terminal=null;
  return {
    get requests(){return requests;},get remainingRequests(){return maxRequests-requests;},
    get bodyBytes(){return bodyBytes;},get networkMs(){return networkMs;},
    async get(base,path){
      if(base!==origin)throw error("OFF_ORIGIN","Retrieval origin differs from gate.");
      safePath(path);
      if(busy)throw error("BROWSER_ERROR","Concurrent retrieval is not supported.");
      if(terminal)throw error(terminal,"Aggregate retrieval budget exhausted.");
      if(requests>=maxRequests)throw error("REQUEST_BUDGET","Document retrieval budget exhausted.");
      const remainingBytes=maxBodyBytes-bodyBytes,remainingMs=maxNetworkMs-networkMs;
      if(remainingBytes<=0)throw error("BODY_BUDGET","Aggregate HTML body budget exhausted.");
      if(remainingMs<=0)throw error("NETWORK_TIME_BUDGET","Aggregate HTTP waiting budget exhausted.");
      const maxBytes=Math.min(LIMITS.htmlBytes,remainingBytes);
      // Minimum one timer millisecond; timers can be delayed by the event loop.
      const timeoutMs=Math.max(1,Math.min(LIMITS.navigationMs,Math.ceil(remainingMs)));
      busy=true;requests++;const started=performance.now();
      try{
        return await getOwnedDocument(origin,path,{maxBytes,timeoutMs,
          onBodyChunk:bytes=>{bodyBytes=Math.min(maxBodyBytes,bodyBytes+bytes);}});
      }catch(e){
        if(e instanceof WaymarkError && e.code==="RESPONSE_TOO_LARGE" && (maxBytes<LIMITS.htmlBytes||bodyBytes>=maxBodyBytes))
          {terminal="BODY_BUDGET";throw error(terminal,"Aggregate HTML body budget would be exceeded.");}
        if(e instanceof WaymarkError && e.code==="TIMED_OUT" && remainingMs<=LIMITS.navigationMs)
          {terminal="NETWORK_TIME_BUDGET";throw error(terminal,"Aggregate HTTP waiting budget exhausted.");}
        throw e;
      }finally{networkMs+=Math.max(0,performance.now()-started);busy=false;}
    }
  };
}
