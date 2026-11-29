import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createApp } from "./app";
import type { AppConfig } from "./config";
import { openDatabase } from "./db";

const DISPLAY_CODE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}(?:-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}){3}$/;
const REDEEM_ERROR = "The pairing code or key is incorrect";

test("admin creates a pairing code and redeem requires the matching key", async () => {
  const dir = mkdtempSync(join(tmpdir(), "inkwell-pair-"));
  const config = testConfig(dir);
  const db = await openDatabase(config);
  const app = createApp({ config, db });
  const logged: string[] = [];
  const originalError = console.error;
  const originalLog = console.log;
  console.error = (...args: unknown[]) => { logged.push(args.map(String).join(" ")); };
  console.log = (...args: unknown[]) => { logged.push(args.map(String).join(" ")); };
  try {
    const anonymous = await app.request("http://127.0.0.1/api/v1/pairing/create", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(anonymous.status, 401);

    const adminCookie = await adminLogin(app);
    const random = await create(app, adminCookie, { label: "main" });
    assert.match(random.code, DISPLAY_CODE);
    assert.ok(random.secret.length >= 16);
    assert.ok(random.accountId);

    const custom = await create(app, adminCookie, {
      code: "HOME-7K2Q",
      secret: "my-long-login-key-123",
      label: "home",
    });
    assert.equal(custom.code, "HOME-7K2Q");
    assert.equal(custom.secret, "my-long-login-key-123");

    const redeemed = await redeem(app, "home-7k2q", "my-long-login-key-123");
    assert.equal(redeemed.status, 200);
    const session = await redeemed.json() as { accountId: string; displayName: string; loginCode: string; apiToken: string };
    assert.equal(session.accountId, custom.accountId);
    assert.equal(session.loginCode, "HOME-7K2Q");
    assert.ok(session.apiToken);

    assert.equal((await redeem(app, custom.code, "wrong-key-wrong-key")).status, 401);
    assert.equal((await redeem(app, custom.code, "")).status, 401);
    const garbage = await redeem(app, "not a code", custom.secret);
    assert.equal(garbage.status, 401);
    assert.equal(await garbage.text(), JSON.stringify({ error: REDEEM_ERROR }));
    assert.equal((await redeem(app, custom.code, custom.secret)).status, 200);
    assert.equal(logged.some((line) => line.includes(custom.code) || line.includes(custom.secret) || line.includes("not a code")), false);

    const adminPage = await (await app.request("http://127.0.0.1/admin", { headers: { cookie: adminCookie } })).text();
    assert.match(adminPage, /新建配对码/);
    assert.match(adminPage, new RegExp(custom.code));

    const instructions = await app.request("http://127.0.0.1/pair");
    const guide = await instructions.text();
    assert.match(guide, /怎么生成/);
    assert.match(guide, /用配对码登录/);
    assert.doesNotMatch(guide, /id="pairing-code"/);

    const posted = await app.request("http://127.0.0.1/pair", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/x-www-form-urlencoded", host: "127.0.0.1" },
      body: new URLSearchParams({ code: "OFFICE", secret: "office-login-key-123", label: "office" }).toString(),
      redirect: "manual",
    });
    assert.equal(posted.status, 302);
    const flash = cookieOf(posted);
    assert.match(flash, /^sync_pairing=/);
    const shown = await app.request("http://127.0.0.1/pair", { headers: { cookie: flash } });
    const html = await shown.text();
    const visibleCode = html.match(/id="pairing-code">([^<]+)</)?.[1] ?? "";
    const visibleSecret = html.match(/id="pairing-secret">([^<]+)</)?.[1] ?? "";
    assert.equal(visibleCode, "OFFICE");
    assert.equal(visibleSecret, "office-login-key-123");
    assert.match(shown.headers.get("set-cookie") ?? "", /sync_pairing=;/);

    const locked = await app.request("http://127.0.0.1/pair", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", host: "127.0.0.1" },
      body: "",
      redirect: "manual",
    });
    assert.equal(locked.status, 302);
    assert.equal(locked.headers.get("location"), "/login");
  } finally {
    console.error = originalError;
    console.log = originalLog;
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("single-account mode can mint a pairing code for its only account", async () => {
  const dir = mkdtempSync(join(tmpdir(), "inkwell-pair-single-"));
  const config = testConfig(dir);
  config.mode = "single";
  config.accessToken = "gate";
  const db = await openDatabase(config);
  const app = createApp({ config, db });
  try {
    const blocked = await app.request("http://127.0.0.1/api/v1/pairing/create", { method: "POST" });
    assert.equal(blocked.status, 401);
    const created = await app.request("http://127.0.0.1/api/v1/pairing/create", {
      method: "POST",
      headers: { "x-access-token": "gate" },
    });
    assert.equal(created.status, 200);
    const issued = await created.json() as PairingIssue;
    assert.match(issued.code, DISPLAY_CODE);
    assert.ok(issued.secret.length >= 16);
    assert.equal(issued.accountId, (await db.ensureSingleAccount()).id);
    const redeemed = await redeem(app, issued.code, issued.secret);
    assert.equal(redeemed.status, 200);
    const session = await redeemed.json() as { accountId: string; apiToken: string };
    assert.equal(session.accountId, issued.accountId);
    assert.ok(session.apiToken);
  } finally {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pairing redeem stops after too many attempts and does not consume a code", async () => {
  const dir = mkdtempSync(join(tmpdir(), "inkwell-pair-limit-"));
  const config = testConfig(dir);
  const db = await openDatabase(config);
  const app = createApp({ config, db });
  try {
    const adminCookie = await adminLogin(app);
    const issued = await create(app, adminCookie, {});
    for (let i = 0; i < 100; i++) {
      const denied = await redeem(app, "ZZZZ-ZZZZ-ZZZZ-ZZZZ", "wrong-key-wrong-key");
      assert.equal(denied.status, 401);
    }
    const limited = await redeem(app, issued.code, issued.secret);
    assert.equal(limited.status, 429);
    const stored = await db.findPairingCode(issued.code.replaceAll("-", ""));
    assert.equal(stored?.accountId, issued.accountId);
  } finally {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("admin can reset and delete a pairing code", async () => {
  const dir = mkdtempSync(join(tmpdir(), "inkwell-pair-admin-"));
  const config = testConfig(dir);
  const db = await openDatabase(config);
  const app = createApp({ config, db });
  try {
    const adminCookie = await adminLogin(app);
    const issued = await create(app, adminCookie, { code: "DESK", secret: "desk-login-key-123", label: "desk" });

    const reset = await app.request("http://127.0.0.1/admin/pairing/reset", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/x-www-form-urlencoded", host: "127.0.0.1" },
      body: new URLSearchParams({ code: issued.code }).toString(),
      redirect: "manual",
    });
    assert.equal(reset.status, 302);
    const flash = cookieOf(reset);
    const shown = await app.request("http://127.0.0.1/pair", { headers: { cookie: flash } });
    const rotatedSecret = (await shown.text()).match(/id="pairing-secret">([^<]+)</)?.[1] ?? "";
    assert.ok(rotatedSecret.length >= 16);
    assert.notEqual(rotatedSecret, issued.secret);

    assert.equal((await redeem(app, issued.code, issued.secret)).status, 401);
    assert.equal((await redeem(app, issued.code, rotatedSecret)).status, 200);

    const deleted = await app.request("http://127.0.0.1/admin/pairing/delete", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/x-www-form-urlencoded", host: "127.0.0.1" },
      body: new URLSearchParams({ code: issued.code }).toString(),
      redirect: "manual",
    });
    assert.equal(deleted.status, 302);
    assert.equal((await redeem(app, issued.code, rotatedSecret)).status, 401);
  } finally {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("admin can choose a custom pairing code and login key", async () => {
  const dir = mkdtempSync(join(tmpdir(), "inkwell-pair-custom-"));
  const config = testConfig(dir);
  const db = await openDatabase(config);
  const app = createApp({ config, db });
  try {
    const adminCookie = await adminLogin(app);
    const chinese = await create(app, adminCookie, {
      code: "我的-笔记7K2Q",
      secret: "chinese-login-key-123",
    });
    assert.equal(chinese.code, "我的-笔记7K2Q");
    assert.equal((await redeem(app, "我的-笔记7k2q", "chinese-login-key-123")).status, 200);

    const short = await create(app, adminCookie, {
      code: "HOME",
      secret: "short-code-login-key",
    });
    assert.equal(short.code, "HOME");
    const shortSession = await redeem(app, "home", "short-code-login-key");
    assert.equal(shortSession.status, 200);
    assert.equal((await shortSession.json() as { loginCode: string }).loginCode, "HOME");

    const duplicate = await app.request("http://127.0.0.1/api/v1/pairing/create", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ code: "HOME", label: "again" }),
    });
    assert.equal(duplicate.status, 409);

    const shortKey = await app.request("http://127.0.0.1/api/v1/pairing/create", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ secret: "short" }),
    });
    assert.equal(shortKey.status, 400);

    const badCode = await app.request("http://127.0.0.1/api/v1/pairing/create", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ code: "x" }),
    });
    assert.equal(badCode.status, 400);
  } finally {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a plain write does not join an open transaction", async () => {
  const dir = mkdtempSync(join(tmpdir(), "inkwell-tx-race-"));
  const config = testConfig(dir);
  const db = await openDatabase(config);
  try {
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const open = new Promise<void>((resolve) => { started = resolve; });
    const revision = db.putObjectRevision({
      accountId: "race-account",
      fileId: "a".repeat(64),
      vaultName: "race-vault",
      pathCipher: JSON.stringify({ v: 0, raw: "x" }),
      pathMac: "",
      contentMac: "b".repeat(64),
      size: 1,
      mtime: 1,
      encoding: "plain",
    }, null, async () => {
      started();
      await gate;
      throw new Error("blob failed");
    }).catch(() => undefined);
    await open;
    const creating = db.createPairingCode({
      code: "RACE",
      displayCode: "RACE",
      accountId: "race-account",
      label: "race",
      secretHash: "hash",
      secretSalt: "salt",
      createdAt: Date.now(),
    });
    release();
    await revision;
    await creating;
    assert.ok(await db.findPairingCode("RACE"));
  } finally {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

interface PairingIssue {
  code: string;
  secret: string;
  accountId: string;
  label: string;
}

function testConfig(dir: string): AppConfig {
  return {
    port: 0,
    dataDir: dir,
    sessionSecret: "test-secret",
    oidc: null,
    allowDevLogin: true,
    mode: "central",
    requireEncryption: false,
    accessToken: "",
    database: { kind: "sqlite", path: join(dir, "sync.db") },
    storage: { kind: "file" },
    sessionTtlMs: 30 * 24 * 60 * 60 * 1000,
    adminKey: "test-admin",
    batchSize: 100,
  };
}

async function adminLogin(app: ReturnType<typeof createApp>): Promise<string> {
  const response = await app.request("http://127.0.0.1/admin/login", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", host: "127.0.0.1" },
    body: new URLSearchParams({ key: "test-admin" }).toString(),
    redirect: "manual",
  });
  assert.equal(response.status, 302);
  return cookieOf(response);
}

async function create(
  app: ReturnType<typeof createApp>,
  cookie: string,
  body: { label?: string; code?: string; secret?: string },
): Promise<PairingIssue> {
  const response = await app.request("http://127.0.0.1/api/v1/pairing/create", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 200, await response.clone().text());
  return response.json() as Promise<PairingIssue>;
}

function redeem(app: ReturnType<typeof createApp>, code: string, secret: string): Promise<Response> {
  return Promise.resolve(app.request("http://127.0.0.1/api/v1/pairing/redeem", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, secret }),
  }));
}

function cookieOf(response: Response): string {
  return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}
