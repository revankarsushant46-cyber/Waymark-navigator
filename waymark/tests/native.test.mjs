
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {mkdtemp,rm,writeFile,readFile} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {spawn,spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {createFixture,listen,close} from "../examples/fixture.mjs";
import {findRoute} from "../lib/model.mjs";
import {NATIVE_MAX_BYTES,validateNativeRequest,validateNativeResponse} from "../lib/native-protocol.mjs";
const host=fileURLToPath(new URL("../native/host.mjs",import.meta.url));
const caller="chrome-extension://"+"a".repeat(32)+"/";
const frame=(body)=>{const bytes=Buffer.from(typeof body==="string"?body:JSON.stringify(body));const h=Buffer.alloc(4);h.writeUInt32LE(bytes.length);return Buffer.concat([h,bytes]);};
async function exchange(config,message,{cancel=false,from=caller}={}){
  const p=spawn(process.execPath,[host,config,from],{stdio:["pipe","pipe","pipe"]});
  const chunks=[];let stderr="";p.stdout.on("data",b=>chunks.push(b));p.stderr.on("data",b=>stderr+=b);
  p.stdin.on("error",()=>{});
  const done=new Promise((resolve,reject)=>{p.once("error",reject);p.once("exit",code=>resolve(code));});
  const buffer=Buffer.isBuffer(message)?message:frame(message);
  p.stdin.write(buffer.subarray(0,2));p.stdin.write(buffer.subarray(2,Math.min(buffer.length,7)));p.stdin.write(buffer.subarray(7));
  if(cancel)p.stdin.end();
  const timeout=setTimeout(()=>p.kill("SIGKILL"),55000);
  try{assert.equal(await done,0,stderr);const out=Buffer.concat(chunks);assert.ok(out.length>=4);const length=out.readUInt32LE(0);assert.equal(length,out.length-4);assert.ok(length<=NATIVE_MAX_BYTES);return JSON.parse(out.subarray(4).toString("utf8"));}
  finally{clearTimeout(timeout);}
}
test("native host framing, installed origin, real isolated capture, verify, redirect stop, cancel",{timeout:150000},async()=>{
  const temp=await mkdtemp(path.join(os.tmpdir(),"waymark-native-"));
  let trapHits=0;const trap=http.createServer((_req,res)=>{trapHits++;res.end("trap");});
  const other=await listen(trap),{server,state}=createFixture({otherOrigin:other}),origin=await listen(server);
  const config=path.join(temp,"host.json");await writeFile(config,JSON.stringify({schema:"waymark.native-config",version:1,extensionOrigin:caller,ownedOrigins:[origin]}));
  const capture={schema:"waymark.native",version:1,action:"capture",ownership:"owned-loopback",origin,start:"/"};
  try{
    for(const bad of [{...capture,origin:"https://example.test"},{...capture,origin:other},{...capture,command:"curl"},{...capture,ownership:"external"}]){
      const result=await exchange(config,bad);assert.equal(result.status,"error");
    }
    const duplicate=await exchange(config,JSON.stringify(capture).replace('"version":1','"version":1,"version":1'));
    assert.equal(duplicate.code,"FORMAT_INVALID");
    const over=Buffer.alloc(4);over.writeUInt32LE(NATIVE_MAX_BYTES+1);assert.equal((await exchange(config,over)).code,"FORMAT_INVALID");
    assert.equal((await exchange(config,capture,{from:"chrome-extension://"+"b".repeat(32)+"/"})).code,"ORIGIN_BLOCKED");
    assert.equal(state.events.length,0);assert.equal(trapHits,0);
    const result=validateNativeResponse(await exchange(config,capture),capture);assert.equal(result.status,"completed");
    const graph=result.result;assert.ok(graph.nodes.includes("/guide"));assert.ok(graph.rejections.some(r=>r.reason==="OFF_ORIGIN"));
    const route=findRoute(graph,"/","/guide"),verify={schema:"waymark.native",version:1,action:"verify",ownership:"owned-loopback",origin,route};
    const verified=validateNativeResponse(await exchange(config,verify),verify);
    assert.equal(verified.result.status,"verified");assert.equal(verified.result.requests,route.cost+1);
    for(const requests of [0,route.cost,route.cost+2])assert.throws(()=>validateNativeResponse({...verified,result:{...verified.result,requests}},verify));
    assert.throws(()=>validateNativeResponse({...verified,result:{...verified.result,status:"stopped",reason:"MISSING_LINK",requests:0}},verify));
    const alias={schema:"waymark.route",version:1,origin,start:"/",destination:"/guide",steps:[graph.edges.find(e=>e.href==="/old-guide")],cost:3};
    state.redirectTarget="/tutorial";state.events.length=0;
    const changedReq={...verify,route:alias};
    const changed=validateNativeResponse(await exchange(config,changedReq),changedReq);
    assert.equal(changed.result.reason,"DESTINATION_CHANGED");assert.ok(!state.events.some(e=>e.path==="/tutorial"));
    const cancelled=await exchange(config,{...capture,start:"/test-slow"},{cancel:true});
    assert.equal(cancelled.code,"RUNNER_CANCELLED");
    assert.equal(state.effects,0);assert.equal(trapHits,0);assert.ok(state.events.every(e=>e.method==="GET"&&!e.hasCookie&&!e.hasAuthorization));
    const bundle=path.join(temp,"runner");const pack=spawnSync(process.execPath,[fileURLToPath(new URL("../native/package.mjs",import.meta.url)),bundle]);
    assert.equal(pack.status,0,pack.stderr.toString());assert.equal(JSON.parse(await readFile(path.join(bundle,"package.json"),"utf8")).version,"0.9.0");
    assert.ok((await readFile(path.join(bundle,"native","install-windows.ps1"),"utf8")).includes("HKCU:"));
  }finally{await close(server);await close(trap);await rm(temp,{recursive:true,force:true});}
});
