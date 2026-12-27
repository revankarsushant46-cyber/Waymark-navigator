import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {mkdtemp,rm,writeFile,symlink} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {getOwnedDocument,retrieveOwnedPage} from "../lib/http.mjs";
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
