import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {mkdtemp,rm,writeFile,symlink} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {getOwnedDocument,retrieveOwnedPage,createOwnedRetrievalGate} from "../lib/http.mjs";
import {readArtifact,ensureNewOutput,writeArtifact} from "../lib/artifacts.mjs";
import {createFixture,listen,close} from "../examples/fixture.mjs";
test("real loopback GET: redirect scope, loop, auth, rate stop, bytes and deadline",async()=>{
  let hits=0;const trap=http.createServer((_req,res)=>{hits++;res.end("synthetic trap");});
  const other=await listen(trap);
  const {server,state}=createFixture({otherOrigin:other}),origin=await listen(server);
  try{
    const ok=await retrieveOwnedPage(origin,"/old-guide",getOwnedDocument);
    assert.equal(ok.path,"/guide");assert.deepEqual(ok.redirects,["/moved-guide","/guide"]);
    await assert.rejects(retrieveOwnedPage(origin,"/test-off-origin",getOwnedDocument),e=>e.code==="OFF_ORIGIN");
    assert.equal(hits,0);
    await assert.rejects(retrieveOwnedPage(origin,"/test-redirect-loop",getOwnedDocument),e=>e.code==="REDIRECT_LOOP");
    await assert.rejects(getOwnedDocument(origin,"/test-restricted"),e=>e.code==="AUTH_REQUIRED");
    await assert.rejects(getOwnedDocument(origin,"/test-rate"),e=>e.code==="RATE_LIMITED");
    await assert.rejects(getOwnedDocument(origin,"/test-attachment"),e=>e.code==="NON_HTML");
    await assert.rejects(getOwnedDocument(origin,"/test-large",{maxBytes:32}),e=>e.code==="RESPONSE_TOO_LARGE");
    await assert.rejects(getOwnedDocument(origin,"/test-slow",{timeoutMs:60}),e=>e.code==="TIMED_OUT");
    assert.ok(state.events.every(event=>event.method==="GET"&&!event.hasCookie&&!event.hasAuthorization));
    assert.equal(state.effects,0);
  }finally{await close(server);await close(trap);}
});
test("route artifacts never overwrite, reject duplicate keys and symlink inputs",async()=>{
  const tmp=await mkdtemp(path.join(os.tmpdir(),"waymark-test-"));
  try{
    const f=path.join(tmp,"artifact.json");
    await ensureNewOutput(f,".json");await writeArtifact(f,{schema:"fictional"});
    assert.deepEqual(await readArtifact(f),{schema:"fictional"});
    await assert.rejects(ensureNewOutput(f,".json"));
    await assert.rejects(writeArtifact(f,{schema:"replacement"}));
    assert.deepEqual(await readArtifact(f),{schema:"fictional"});
    const invalid=path.join(tmp,"invalid.json");await writeFile(invalid,'{"x":1,"x":2}');
    await assert.rejects(readArtifact(invalid),e=>e.code==="FORMAT_INVALID");
    await assert.rejects(readArtifact(tmp),e=>e.code==="FORMAT_INVALID");
    if(process.platform!=="win32"){
      const alias=path.join(tmp,"link.json");await symlink(f,alias);
      await assert.rejects(readArtifact(alias),e=>e.code==="FORMAT_INVALID");
    }
  }finally{await rm(tmp,{recursive:true,force:true});}
});

test("aggregate GET gate budgets body chunks and monotonic wait across multiple requests",async()=>{
  const hits=[];const server=http.createServer((req,res)=>{
    hits.push(req.url);
    res.writeHead(200,{"Content-Type":"text/html"});
    if(req.url==="/small"){res.end("0123456789");return;}
    if(req.url==="/chunked"){res.write("x".repeat(16));res.end("y".repeat(16));return;}
    if(req.url==="/invalid"){res.end(Buffer.from([255,255,255]));return;}
    if(req.url==="/slow"){const t=setTimeout(()=>res.end("slow"),400);res.on("close",()=>clearTimeout(t));return;}
    res.end("unexpected");
  });
  const origin=await listen(server);
  try{
    const gate=createOwnedRetrievalGate(origin,{maxBodyBytes:24});
    assert.equal((await gate.get(origin,"/small")).body,"0123456789");
    assert.equal(gate.bodyBytes,10);
    await assert.rejects(gate.get(origin,"/invalid"),e=>e.code==="NON_HTML");
    assert.equal(gate.bodyBytes,13);
    await assert.rejects(gate.get(origin,"/chunked"),e=>e.code==="BODY_BUDGET");
    assert.equal(gate.bodyBytes,24);
    await assert.rejects(gate.get(origin,"/unexpected"),e=>e.code==="BODY_BUDGET");
    assert.deepEqual(hits,["/small","/invalid","/chunked"]);
    const time=createOwnedRetrievalGate(origin,{maxNetworkMs:100});
    await assert.rejects(time.get(origin,"/slow"),e=>e.code==="NETWORK_TIME_BUDGET");
    assert.ok(time.networkMs>=0);
    await assert.rejects(time.get(origin,"/unexpected"),e=>e.code==="NETWORK_TIME_BUDGET");
    assert.equal(hits.filter(path=>path==="/slow").length,1);
    const req=createOwnedRetrievalGate(origin,{maxRequests:1});
    await req.get(origin,"/small");assert.equal(req.remainingRequests,0);
    await assert.rejects(req.get(origin,"/unexpected"),e=>e.code==="REQUEST_BUDGET");
    await assert.rejects(req.get("http://127.0.0.1:4170","/small"),e=>e.code==="OFF_ORIGIN");
    assert.equal(hits.includes("/unexpected"),false);
    for(const opts of [{maxBodyBytes:0},{maxNetworkMs:Infinity},{maxRequests:97}])
      assert.throws(()=>createOwnedRetrievalGate(origin,opts),e=>e.code==="FORMAT_INVALID");
  }finally{await close(server);}
});
