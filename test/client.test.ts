// End-to-end compatibility test for the current beta pair. Build the sibling client first.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { serve } from "@hono/node-server";
import { createApp, loadConfig, openDatabase } from "../src/lib";

test("client CLI uses the real server for plaintext and encrypted notes, revisions and full replacements", async t => {
  const dir=mkdtempSync(join(tmpdir(),"inkwell-cli-"));
  const config=loadConfig({DATA_DIR:dir,SERVER_MODE:"single",STORAGE:"database",REQUIRE_ENCRYPTION:"false"});
  const db=await openDatabase(config);
  const account=await db.ensureSingleAccount();
  const app=createApp({config,db});
  const server=serve({hostname:"127.0.0.1",port:0,fetch:app.fetch});
  t.after(async()=>{ server.close(); await db.close(); rmSync(dir,{recursive:true,force:true}); });
  await once(server,"listening");
  const address=server.address();
  if (!address || typeof address==="string") throw Error("Expected local port");
  const env:Record<string,string>={INKWELL_HOME:dir,INKWELL_URL:"http://127.0.0.1:"+address.port};
  async function cli(args:string[],input="",ok=true) {
    const child=spawn(process.execPath,[resolve(process.env.CLIENT_CLI??"../inkwell-obsidian-sync/dist/inkwell.mjs"),...args],{env});
    let out="",err="";
    child.stdout.on("data",chunk=>out+=chunk);
    child.stderr.on("data",chunk=>err+=chunk);
    child.stdin.end(input);
    const [status]=await once(child,"close");
    assert.equal(status,ok?0:1,args[0]+" "+err);
    return out;
  }
  await cli(["login"]);
  for(const encrypted of [false,true]) {
    env.INKWELL_VAULT=encrypted?"private":"public";
    if(encrypted) env.INKWELL_SECRET=crypto.randomUUID();
    await db.createVault(account.id,env.INKWELL_VAULT,encrypted);
    const name="旅行/山间手记.md";
    assert.equal(JSON.parse(await cli(["create",name,"-"],"one")).rev,1);
    assert.equal(JSON.parse(await cli(["list","手记"]))[0].path,name);
    assert.equal(await cli(["get",name]),"one");
    await cli(["append",name,"-","1"],"+two");
    await cli(["update",name,"-","1"],"stale",false);
    assert.equal(await cli(["get",name]),"one+two");
    await cli(["update",name,"-","2"],"new");
    assert.equal(JSON.parse(await cli(["history",name])).versions.length,3);
    await cli(["delete",name,"3"],"",false);
    await cli(["delete",name,"3","--confirm"]);
    assert.deepEqual(JSON.parse(await cli(["list"])),[]);
    await cli(["create","clip.mp4","-"],"before");
    await cli(["update","clip.mp4","-","1"],"after");
    assert.equal(await cli(["get","clip.mp4"]),"after");
    assert.equal(JSON.parse(await cli(["history","clip.mp4"])).versions.length,0);
  }
  await cli(["logout"]);
});
