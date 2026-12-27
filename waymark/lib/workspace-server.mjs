import http from "node:http";
import {readFile} from "node:fs/promises";
const assets=new Map([
  ["/",["../workspace/index.html","text/html; charset=utf-8"]],
  ["/workspace/assets/mark.svg",["../workspace/assets/mark.svg","image/svg+xml"]],
  ["/workspace/assets/icon32.png",["../workspace/assets/icon32.png","image/png"]],
  ["/workspace/assets/DMSans_400Regular.ttf",["../workspace/assets/DMSans_400Regular.ttf","font/ttf"]],
  ["/workspace/assets/DMSans_700Bold.ttf",["../workspace/assets/DMSans_700Bold.ttf","font/ttf"]],
  ["/workspace/assets/OFL.txt",["../workspace/assets/OFL.txt","text/plain; charset=utf-8"]],
  ["/workspace/app.mjs",["../workspace/app.mjs","application/javascript; charset=utf-8"]],
  ["/workspace/style.css",["../workspace/style.css","text/css; charset=utf-8"]],
  ["/lib/contingency.mjs",["./contingency.mjs","application/javascript; charset=utf-8"]],
  ["/lib/routes.mjs",["./routes.mjs","application/javascript; charset=utf-8"]],
  ["/lib/studio.mjs",["./studio.mjs","application/javascript; charset=utf-8"]],
  ["/lib/audit.mjs",["./audit.mjs","application/javascript; charset=utf-8"]],
  ["/lib/model.mjs",["./model.mjs","application/javascript; charset=utf-8"]],
  ["/workspace/example.json",["../workspace/example.json","application/json; charset=utf-8"]],
]);
export function createWorkspaceServer(){
  return http.createServer(async(req,res)=>{
    const asset=assets.get(req.url);
    const expected="127.0.0.1:"+req.socket.localPort;
    res.setHeader("Cache-Control","no-store");
    res.setHeader("X-Content-Type-Options","nosniff");
    res.setHeader("Referrer-Policy","no-referrer");
    res.setHeader("Content-Security-Policy","default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; img-src 'self' data:");
    if(req.headers.host!==expected){res.writeHead(400);res.end();return;}
    if(!["GET","HEAD"].includes(req.method)){res.writeHead(405);res.end();return;}
    if(!asset){res.writeHead(404);res.end();return;}
    try{
      const body=await readFile(new URL(asset[0],import.meta.url));
      res.writeHead(200,{"Content-Type":asset[1],"Content-Length":body.length});
      res.end(req.method==="HEAD"?undefined:body);
    }catch{res.writeHead(500);res.end();}
  });
}
