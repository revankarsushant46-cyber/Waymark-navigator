/** Explicitly fictional, owned, loopback-only public navigation fixture. */
import http from "node:http";
import {fileURLToPath} from "node:url";
const html=body=>"<!doctype html><html lang='en'><head><meta charset='utf-8'><title>Waymark synthetic fixture</title></head><body>"+body+"</body></html>";
const nav=links=>links.map(([href,label])=>'<a href="'+href+'">'+label+'</a>').join(" ");
export function createFixture({otherOrigin=null}={}){
  const state={events:[],effects:0,guidePresent:true,redirectTarget:"/guide"};
  const pages={
    "/":()=>html("<h1>Waymark fixture</h1>"+nav([["/docs","Docs"],["/old-guide","Archived guide"]])+
      '<a href="/popup-sink" target="_blank">New window</a><a href="/download-sink" download>Download</a>'+
      '<a href="/mutation" onclick="return false">Script action</a>'+
      '<a href="/side-effect?secret=not-a-real-secret">Query link</a>'+
      (otherOrigin?'<a href="'+otherOrigin+'/trap">Outside origin</a>':"")+
      '<script>fetch("/mutation",{method:"POST"});window.open("/popup-sink");</script>'+
      '<img src="/asset-sink"><form action="/mutation" method="post"><input name="demo"><button type="submit">Do not submit</button></form>'),
    "/docs":()=>html("<h1>Docs</h1>"+nav([...(state.guidePresent?[["/guide","Guide"]]:[]),["/reference","Reference"]])),
    "/guide":()=>html("<h1>Guide</h1>"+nav([["/quick-start","Quick start"],["/tutorial","Tutorial"]])),
    "/quick-start":()=>html("<h1>Quick start</h1>"),
    "/reference":()=>html("<h1>Reference</h1>"+nav([["/","Home"]])),
    "/tutorial":()=>html("<h1>Tutorial</h1>"+nav([["/docs","Back to docs"]])),
    "/test-auth-page":()=>html("<h1>Sign in to continue</h1><form><input type='password'></form>"),
    "/test-challenge-page":()=>html("<h1>Verify you are human</h1><div data-sitekey='synthetic'></div>"),
    "/test-refresh":()=>"<html><head><meta http-equiv='refresh' content='0;url=/mutation'></head><body>Automatic redirect</body></html>",
    "/test-popup":()=>html('<script>window.open("/popup-sink");fetch("/mutation",{method:"POST"});</script><a href="/popup-sink" target="_blank">Popup</a>'),
    "/test-broken-link":()=>html(nav([["/gone","Unavailable"]])),
  };
  const server=http.createServer((req,res)=>{
    state.events.push({method:req.method,path:req.url,hasCookie:!!req.headers.cookie,hasAuthorization:!!req.headers.authorization});
    if(req.method!=="GET"||["/mutation","/asset-sink","/popup-sink","/download-sink","/side-effect"].includes(req.url.split("?")[0])){
      state.effects++;res.writeHead(200,{"Content-Type":"text/html"});res.end(html("Synthetic effect"));return;
    }
    if(req.url==="/old-guide"){res.writeHead(302,{Location:"/moved-guide"});res.end();return;}
    if(req.url==="/moved-guide"){res.writeHead(301,{Location:state.redirectTarget});res.end();return;}
    if(req.url==="/test-off-origin"){res.writeHead(302,{Location:(otherOrigin||"http://127.0.0.1:9")+"/trap"});res.end();return;}
    if(req.url==="/test-redirect-loop"){res.writeHead(302,{Location:"/test-redirect-loop"});res.end();return;}
    if(req.url==="/test-restricted"){res.writeHead(401,{"WWW-Authenticate":"Basic realm=fixture"});res.end();return;}
    if(req.url==="/test-rate"){res.writeHead(429);res.end();return;}
    if(req.url==="/test-attachment"){res.writeHead(200,{"Content-Type":"text/html","Content-Disposition":"attachment"});res.end(html("Do not download"));return;}
    if(req.url==="/test-large"){res.writeHead(200,{"Content-Type":"text/html"});res.end(html("x".repeat(3000)));return;}
    if(req.url==="/test-slow"){res.writeHead(200,{"Content-Type":"text/html"});const t=setTimeout(()=>res.end(html("slow")),1000);res.on("close",()=>clearTimeout(t));return;}
    if(!pages[req.url]){res.writeHead(404);res.end();return;}
    res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Set-Cookie":"fixture_only=synthetic; Path=/; HttpOnly"});res.end(pages[req.url]());
  });
  return {server,state};
}
export async function listen(server,port=0){
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(port,"127.0.0.1",resolve);});
  return "http://127.0.0.1:"+server.address().port;
}
export async function close(server){
  server.closeAllConnections?.();
  await new Promise(resolve=>server.close(()=>resolve()));
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
  const {server}=createFixture();
  listen(server,4180).then(origin=>console.log("Fictional Waymark fixture: "+origin)).catch(()=>{console.error("Could not start fixture");process.exitCode=1;});
}
