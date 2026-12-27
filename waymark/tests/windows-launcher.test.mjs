import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,readFile} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
test("Windows native launcher prepares without registry writes and relays binary error frame",{skip:process.platform!=="win32",timeout:60000},async()=>{
  const temp=await mkdtemp(path.join(os.tmpdir(),"waymark-launcher-")),output=path.join(temp,"host");
  const script=fileURLToPath(new URL("../native/install-windows.ps1",import.meta.url)),id="a".repeat(32),caller="chrome-extension://"+id+"/";
  try{
    const prep=spawnSync("powershell.exe",["-NoProfile","-NonInteractive","-ExecutionPolicy","RemoteSigned","-File",script,"-ExtensionId",id,"-OwnedOrigin","http://127.0.0.1:4180","-PrepareOnly","-OutputDirectory",output],{encoding:"utf8",timeout:40000});
    assert.equal(prep.status,0,prep.stderr+prep.stdout);assert.match(prep.stdout,/no registry writes/);
    const manifest=JSON.parse(await readFile(path.join(output,"com.waymark.navigator.json"),"utf8"));
    assert.deepEqual(manifest.allowed_origins,[caller]);assert.equal(manifest.type,"stdio");
    const body=Buffer.from(JSON.stringify({schema:"waymark.native",version:1,action:"capture",ownership:"owned-loopback",origin:"https://example.test",start:"/"})),head=Buffer.alloc(4);head.writeUInt32LE(body.length);
    const run=spawnSync(manifest.path,[caller],{input:Buffer.concat([head,body]),timeout:15000});
    assert.equal(run.status,0,run.stderr?.toString());assert.equal(run.stdout.readUInt32LE(0),run.stdout.length-4);
    const result=JSON.parse(run.stdout.subarray(4));assert.equal(result.status,"error");
  }finally{await rm(temp,{recursive:true,force:true});}
});
