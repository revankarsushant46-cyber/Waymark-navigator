/** Chromium adapter. Network retrieval is performed explicitly by http.mjs;
 * Chromium parses a fulfilled document in a fresh offline context. */
import {LIMITS, WaymarkError, localOrigin, safePath, resolveLink} from "./model.mjs";
import {createOwnedRetrievalGate,retrieveOwnedPage} from "./http.mjs";

const policy="default-src 'none'; script-src 'none'; style-src 'none'; img-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none';";
const err=(code,message)=>new WaymarkError(code,message);
export async function createBrowserAdapter(origin,options={}){
  const gate=createOwnedRetrievalGate(origin,options);
  const {chromium}=await import("playwright");
  const browser=await chromium.launch({headless:true});
  let context, page, permit=null, unexpected=null, busy=false;
  try{
    // Offline + intercept/fulfill only. Do not inherit browser cookies, storage,
    // auth, extensions, downloads or a caller's live browser session.
    context=await browser.newContext({offline:true,javaScriptEnabled:false,
      serviceWorkers:"block",acceptDownloads:false,permissions:[]});
    await context.route("**/*",async route=>{
      const request=route.request();
      let main=false;
      try{main=page&&request.frame()===page.mainFrame();}catch{}
      if(main&&request.isNavigationRequest()&&request.method()==="GET"&&
         permit&&!permit.used&&request.url()===permit.url){
        permit.used=true;
        try{
          await route.fulfill({status:200,body:permit.body,headers:{
            "Content-Type":"text/html; charset=utf-8","Content-Security-Policy":policy,
            "Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff",
          }});
        }catch{unexpected=unexpected||"BROWSER_ERROR";}
        return;
      }
      if(main&&request.isNavigationRequest()) unexpected=unexpected||"UNSOLICITED_NAVIGATION";
      // Never continue any browser network request, including off-origin assets,
      // hyperlinks, form requests, or unapproved navigations.
      await route.abort().catch(()=>{});
    });
    page=await context.newPage();
    context.on("page",other=>{
      if(other!==page){unexpected="POPUP";other.close().catch(()=>{});}
    });
    page.on("download",download=>{unexpected="UNSOLICITED_NAVIGATION";download.cancel().catch(()=>{});});
    page.on("dialog",dialog=>{unexpected="UNSOLICITED_NAVIGATION";dialog.dismiss().catch(()=>{});});
    return {
      origin,get requests(){return gate.requests;},get remainingRequests(){return gate.remainingRequests;},
      async visit(href,expectedRedirects=null){
        safePath(href);
        if(busy)throw err("BROWSER_ERROR","Concurrent navigation is not supported.");
        if(unexpected)throw err(unexpected,"Unexpected browser behavior; stopped.");
        busy=true;
        try{
          const observed=await retrieveOwnedPage(origin,href,gate.get,{expectedRedirects});
          if(unexpected)throw err(unexpected,"Unexpected browser behavior; stopped.");
          const url=origin+observed.path;
          permit={url,body:observed.body,used:false};
          try{
            await page.goto(url,{waitUntil:"domcontentloaded",timeout:LIMITS.navigationMs});
            if(!permit.used||page.url()!==url||unexpected)
              throw err(unexpected||"DESTINATION_CHANGED","Browser document destination not verified.");
            // Fixed authored DOM inspection only. Page scripts disabled, no text,
            // credentials, form values, screenshots, or storage returned.
            const dom=await page.evaluate(({maxRaw,maxLength})=>{
              const meta=[...document.querySelectorAll("meta[http-equiv]")].some(el=>el.httpEquiv.toLowerCase()==="refresh");
              const base=!!document.querySelector("base[href]");
              const protectedForm=!!document.querySelector(
                'input[type="password"],input[autocomplete="one-time-code"],form[action*="login" i],form[action*="signin" i]');
              const text=(document.body?.innerText||"").slice(0,16000);
              const challenge=!!document.querySelector('[data-sitekey],iframe[src*="captcha" i],[id*="captcha" i]')||
                  /verify (that )?you are (a )?human|human verification|complete the captcha|security check to continue/i.test(text);
              const auth=protectedForm||/sign in to continue|log in to continue|authentication required|access denied/i.test(text);
              const anchors=document.querySelectorAll("a[href]");
              const out=[];let skipped=0;
              for(let i=0;i<Math.min(anchors.length,maxRaw);i++){
                const a=anchors[i],raw=a.getAttribute("href"),target=(a.getAttribute("target")||"").toLowerCase();
                if(!raw||raw.length>maxLength||(target&&target!=="_self")||a.hasAttribute("download")||
                   a.hasAttribute("onclick")||a.hasAttribute("ping")||/\bnofollow\b/i.test(a.getAttribute("rel")||"")){
                  skipped++;continue;
                }
                out.push(raw);
              }
              return {meta,base,challenge,auth,raw:out,skipped,truncated:anchors.length>maxRaw};
            },{maxRaw:LIMITS.linksPerPage*4,maxLength:512});
            if(unexpected||page.url()!==url)throw err(unexpected||"DESTINATION_CHANGED","Unexpected browser navigation.");
            if(dom.challenge)throw err("CHALLENGE","Possible CAPTCHA/challenge; no bypass attempted.");
            if(dom.auth)throw err("AUTH_REQUIRED","Authentication or access barrier; no credentials requested.");
            if(dom.meta)throw err("META_REFRESH","Automatic navigation not eligible.");
            if(dom.base)throw err("UNSOLICITED_NAVIGATION","Base URL changes are unsupported.");
            const links=new Set();let skipped=dom.skipped;const rejectionCounts=new Map();
            if(dom.skipped)rejectionCounts.set("INTERACTION_EXCLUDED",dom.skipped);
            for(const raw of dom.raw){
              try{links.add(resolveLink(origin,observed.path,raw));}catch(error){skipped++;const code=error instanceof WaymarkError?error.code:"UNSAFE_LINK";rejectionCounts.set(code,(rejectionCounts.get(code)||0)+1);}
            }
            const sorted=[...links].sort();
            // Persist paths and redirect provenance only. Drop all response HTML.
            return {path:observed.path,redirects:observed.redirects,
              links:sorted.slice(0,LIMITS.linksPerPage),
              skipped:Math.min(skipped,LIMITS.linksPerPage),
              rejections:[...rejectionCounts].map(([reason,count])=>({reason,count})),
              truncated:dom.truncated||sorted.length>LIMITS.linksPerPage};
          }catch(error){
            if(error instanceof WaymarkError)throw error;
            throw err(unexpected||"BROWSER_ERROR","Browser could not verify local document.");
          }finally{permit=null;}
        }finally{busy=false;}
      },
      async close(){await context.close().catch(()=>{});await browser.close();}
    };
  }catch(e){await context?.close().catch(()=>{});await browser.close().catch(()=>{});throw e;}
}
