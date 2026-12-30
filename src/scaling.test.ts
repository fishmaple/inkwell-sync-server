import { AsyncLocalStorage } from "node:async_hooks";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { loadConfig } from "./config";
import { openDatabase } from "./db";
import { Admission, defaults, withAccount } from "./pool";
import { createApp } from "./app";

test("a saturated account cannot block a free slot, timeouts release the queue", async () => {
  const gate = new Admission({...defaults, max: 2, perUser: 1, queue: 1, timeout: 50});
  let done!: () => void;
  const a = withAccount("A", () => gate.run(() => new Promise<void>(resolve => { done = resolve; })));
  const next = withAccount("A", () => gate.run(async () => assert.fail("expired work ran")));
  await assert.rejects(withAccount("A", () => gate.run(async () => 1)), /busy/);
  assert.equal(await withAccount("B", () => gate.run(async () => 2)), 2);
  await assert.rejects(next, /busy/);
  done();
  await a;
  assert.deepEqual(gate.stats(), { active: 0, waiting: 0, max: 2 });
});

test("cluster refuses local storage, generated secrets, and invalid limits", () => {
  const env = {DATA_DIR: process.cwd(), SESSION_SECRET:"test", ADMIN_KEY:"test", DEPLOYMENT_MODE:"cluster",
    DATABASE_URL:"postgres://localhost/test", STORAGE:"database"};
  assert.equal(loadConfig(env).cluster, true);
  for (const patch of [{DATABASE_URL:"sqlite:"}, {STORAGE:"file"}, {ADMIN_KEY:""}, {SESSION_SECRET:""},
    {DB_POOL_MAX:"0"}, {DB_POOL_PER_USER:"11"}, {DB_QUEUE_MAX:"-1"}]) {
    assert.throws(() => loadConfig({...env,...patch}));
  }
});

for (const [dialect,url] of [["sqlite","sqlite:"],["postgres",process.env.INK_TEST_POSTGRES],["mysql",process.env.INK_TEST_MYSQL]]) {
  test(dialect + " transaction rollback, tenant isolation, duplicate claims and revision race", {skip: !url, timeout: 20000}, async () => {
    const dir = mkdtempSync(join(tmpdir(),"inkwell-scale-"));
    const cfg = loadConfig({ DATA_DIR:dir, DATABASE_URL:url, STORAGE:"database", SESSION_SECRET:"test",
      ADMIN_KEY:"test", DB_POOL_MAX:"2", DB_POOL_PER_USER:"1", REQUIRE_ENCRYPTION:"false" });
    const db = await openDatabase(cfg);
    const peer = dialect === "sqlite" ? db : await openDatabase(cfg);
    try {
      const a = (await db.upsertAccount(crypto.randomUUID(),"A")).id;
      const b = (await db.upsertAccount(crypto.randomUUID(),"B")).id;
      const id = "a".repeat(64);
      const input = {accountId:a, vaultName:"test", fileId:id, pathCipher:"{}", pathMac:"p", contentMac:"m",
        encoding:"plain" as const, mtime:1, size:1};
      await db.rememberVault(a,"test",false);
      await db.rememberVault(b,"test",false);
      const runOther = AsyncLocalStorage.snapshot();
      await assert.rejects(withAccount(a, () => db.putObjectRevision(input,null,async () => {
        await db.putBlob(a,id,"A");
        if (dialect !== "sqlite") {
          await independent();
        }
        throw new Error("simulated rollback");
      })), /simulated rollback/);
      assert.equal(await db.getBlob(a,id),undefined);
      assert.equal(await db.findObject(a,id),undefined);
      if (dialect !== "sqlite") assert.equal(await db.getBlob(b,id),"B");
      await db.putObjectRevision(input,null,async () => {});
      assert.equal(await db.findObject(b,id),undefined);
      const results = await Promise.all([db,peer].map((conn,i) => conn.putObjectRevision(
        {...input,contentMac:"v"+i},1,async () => {})));
      assert.deepEqual(results.map(r=>r.status).sort(), ["conflict","updated"]);
      assert.equal(await db.vaultCursor(a,"test"),2);
      const past = await peer.timeline(a, "test", undefined, 1);
      assert.equal(past.files?.[0].contentMac, "m");
      await assert.rejects(peer.deleteObjects(a,[id],"test",{[id]:2},{confirmed:false,empty:false}), /Deletion paused/);
      assert.equal((await db.findObject(a,id))?.rev,2);
      const code = crypto.randomUUID();
      await db.createLoginCode(code,a,"test",Date.now()+10000);
      const consumed = await Promise.all([db,peer].map(conn => conn.takeLoginCode(code,"test")));
      assert.equal(consumed.filter(Boolean).length,1);
      await db.jobs.schedule(code);
      const claims = await Promise.all([db,peer].map(conn => conn.jobs.claim(code,100)));
      assert.equal(claims.filter(Boolean).length,1);
      await delay(130);
      const job = await peer.jobs.claim(code,1000);
      assert.ok(job);
      assert.equal(await db.jobs.finish(claims.find(Boolean)!,100),0);
      assert.equal(await peer.jobs.finish(job,100,"page"),1);
      const app = createApp({db:peer, config:cfg});
      assert.equal((await app.request("/readyz")).status,200);
      assert.equal((await app.request("/metrics")).status,404);
      assert.equal((await app.request("/metrics",{headers:{authorization:"Bearer test"}})).status,200);
      const token = await db.issueToken(b,60000);
      const result = await app.request("/api/v1/objects/"+id,{headers:{authorization:"Bearer "+token}});
      assert.equal(result.status,404);

      const first = createApp({db, config:cfg});
      const headers = {authorization:"Bearer "+token, "content-type":"application/json"};
      const body = JSON.stringify({v:0,raw:"eA=="});
      const fileId = "c".repeat(64);
      const post = (server: typeof app, path: string, payload: unknown) => server.request("/api/v1/"+path,
        {method:"POST", headers, body:JSON.stringify(payload)});
      async function grant() {
        const page = await post(first, "urls", {vault:"test",uploads:[{fileId,bytes:body.length,parentRev:null}]});
        assert.equal(page.status,200);
        return (await page.json() as {uploads:{url:string}[]}).uploads[0].url;
      }
      const stale = await grant();
      const url = await grant();
      assert.equal((await app.request(stale,{method:"PUT",body})).status,409);
      assert.equal((await app.request(url,{method:"PUT",body})).status,204);
      const commit = {vault:"test",pathCipher:{v:0,raw:"YQ=="},contentMac:"c".repeat(64),encoding:"plain",
        size:1,mtime:10,blobBytes:body.length,parentRev:null};
      const saved = await post(first,"objects/"+fileId+"/commit",commit);
      assert.equal(saved.status,200);
      assert.equal(await peer.getBlob(b,fileId),body);
      assert.equal(await peer.getBlob(a,fileId),undefined);
      const vault = (await db.findVaultByName(b,"test"))!;
      await db.setVaultLimits(b,vault.id,2,0);
      const race = await Promise.allSettled([db,peer].map((conn,i)=>conn.putObjectRevision(
        {...input,accountId:b,fileId:(i?"e":"f").repeat(64)},null,async()=>{})));
      assert.equal(race.filter(t=>t.status==="fulfilled").length,1);
      assert.match(String((race.find(t=>t.status==="rejected") as PromiseRejectedResult).reason),/file limit/);

      // Start a separate request outside the transaction's async context.
      async function independent() { await runOther(() => withAccount(b, () => db.putBlob(b,id,"B"))); }
    } finally {
      if (peer !== db) await peer.close();
      await db.close();
      rmSync(dir,{recursive:true,force:true});
    }
  });
}
