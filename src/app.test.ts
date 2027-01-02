import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { bytesToBase64 } from "../shared/src/codec";
import { contentMac, decryptBytes, deriveKeys, encryptBytes, fileIdForPath, openBytes } from "../shared/src/crypto";
import type { ChangesResponse, ConflictBody, Envelope, Manifest, PutResult } from "../shared/src/protocol";
import { createApp } from "./app";
import { vaultFilesPage } from "../web/pages";
import type { AppConfig } from "./config";
import { openDatabase } from "./db";

test("logged-in users can see stats and upload without sending the key", async () => {
  const dir = mkdtempSync(join(tmpdir(), "inkwell-"));
  const config = testConfig(dir);
  const db = await openDatabase(config);
  const app = createApp({ config, db });
  try {
    const health = await app.request("http://127.0.0.1/api/v1/health");
    assert.equal(health.status, 200);

    const started = await app.request("http://127.0.0.1/api/v1/device/start", { method: "POST" });
    assert.equal(started.status, 200);
    const { deviceCode } = await started.json() as { deviceCode: string };

    const pending = await app.request(`http://127.0.0.1/api/v1/device/poll?code=${encodeURIComponent(deviceCode)}`);
    assert.equal(pending.status, 202);

    const login = await app.request("http://127.0.0.1/auth/dev/login", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ username: "alice", device: deviceCode }).toString(),
      redirect: "manual",
    });
    assert.equal(login.status, 302);
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
    assert.ok(cookie.startsWith("sync_session="));

    const polled = await app.request(`http://127.0.0.1/api/v1/device/poll?code=${encodeURIComponent(deviceCode)}`);
    assert.equal(polled.status, 200);
    const { accountId, apiToken } = await polled.json() as { accountId: string; apiToken: string };
    assert.ok(apiToken);

    const page = await app.request("http://127.0.0.1/account", { headers: { cookie } });
    assert.match(await page.text(), /还没有上传/);

    const secret = "this-is-a-long-secret";
    const keys = await deriveKeys(secret);
    const vault = "日记";
    const path = "日记/今天.md";
    const plain = new TextEncoder().encode("只有这台设备看得懂");
    const fileId = await fileIdForPath(keys.idKey, path, vault);
    const payload = {
      vault,
      pathCipher: await encryptBytes(keys.encKey, new TextEncoder().encode(path), `path:${fileId}`),
      contentCipher: await encryptBytes(keys.encKey, plain, `body:${fileId}`),
      contentMac: await contentMac(keys.idKey, plain),
      size: plain.byteLength,
      mtime: 1700000000000,
      encoding: "e2ee" as const,
    };
    const put = await authed(app, apiToken, "PUT", `/api/v1/objects/${fileId}`, payload);
    assert.equal(put.status, 200, await put.text());

    const otherId = await fileIdForPath(keys.idKey, "另一篇.md", "另一库");
    const other = await authed(app, apiToken, "PUT", `/api/v1/objects/${otherId}`, {
      ...payload,
      vault: "另一库",
      pathCipher: await encryptBytes(keys.encKey, new TextEncoder().encode("另一篇.md"), `path:${otherId}`),
      contentCipher: await encryptBytes(keys.encKey, plain, `body:${otherId}`),
    });
    assert.equal(other.status, 200, await other.text());

    const stats = await app.request("http://127.0.0.1/account", { headers: { cookie } });
    const html = await stats.text();
    assert.match(html, /日记/);
    assert.match(html, /另一库/);
    assert.match(html, /2 个库，2 个文件/);

    const encryptedVault = (await db.listVaultStats(accountId)).find((item) => item.name === vault);
    assert.ok(encryptedVault);
    const encryptedPage = await app.request(`http://127.0.0.1/account/vault/${encryptedVault.id}`, { headers: { cookie } });
    const encryptedHtml = await encryptedPage.text();
    assert.equal(encryptedPage.status, 200);
    assert.match(encryptedHtml, /已加密仓库/);
    assert.doesNotMatch(encryptedHtml, /今天\.md/);

    const manifestRes = await authed(app, apiToken, "GET", `/api/v1/manifest?vault=${encodeURIComponent(vault)}`);
    assert.equal(manifestRes.status, 200);
    const manifest = await manifestRes.json() as Manifest;
    assert.equal(manifest.files.length, 1);
    assert.equal(manifest.files[0]?.contentMac, payload.contentMac);
    assert.equal(manifest.files[0]?.encoding, "e2ee");

    const got = await authed(app, apiToken, "GET", `/api/v1/objects/${fileId}`);
    const stored = await got.json() as { pathCipher: Envelope; contentCipher: Envelope };
    const restored = await decryptBytes(keys.encKey, stored.contentCipher, `body:${fileId}`);
    assert.equal(new TextDecoder().decode(restored), "只有这台设备看得懂");

    const wiped = await authed(app, apiToken, "POST", "/api/v1/deletions", {
      vault,
      ids: [fileId],
      localCount: 0,
    });
    assert.equal(wiped.status, 409);

    const removed = await authed(app, apiToken, "POST", "/api/v1/deletions", {
      vault,
      ids: [fileId],
      confirmed: true, expected: { [fileId]: manifest.files[0]!.rev },
      localCount: 3,
    });
    assert.equal(removed.status, 200);
    const after = await authed(app, apiToken, "GET", `/api/v1/manifest?vault=${encodeURIComponent(vault)}`);
    const afterManifest = await after.json() as Manifest;
    assert.equal(afterManifest.files.length, 0);
    const kept = await authed(app, apiToken, "GET", "/api/v1/manifest?vault=%E5%8F%A6%E4%B8%80%E5%BA%93");
    const keptManifest = await kept.json() as Manifest;
    assert.equal(keptManifest.files.length, 1);
  } finally {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("developer login still succeeds when origin is null", async () => {
  const dir = mkdtempSync(join(tmpdir(), "inkwell-origin-"));
  const config = testConfig(dir);
  const db = await openDatabase(config);
  const app = createApp({ config, db });
  try {
    const login = await app.request("http://127.0.0.1/auth/dev/login", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "null",
        host: "127.0.0.1",
      },
      body: new URLSearchParams({ username: "alice" }).toString(),
      redirect: "manual",
    });
    assert.equal(login.status, 302);
    assert.match(login.headers.get("set-cookie") ?? "", /sync_session=/);
  } finally {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("login returns to Obsidian and the code can be exchanged once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "inkwell-return-"));
  const config = testConfig(dir);
  const db = await openDatabase(config);
  const app = createApp({ config, db });
  try {
    const state = "a".repeat(32);
    const login = await app.request("http://127.0.0.1/auth/dev/login", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", host: "127.0.0.1" },
      body: new URLSearchParams({ username: "carol", return: "obsidian", state, vault: "AI学习笔记" }).toString(),
    });
    const html = await login.text();
    assert.equal(login.status, 200, html);
    assert.match(login.headers.get("set-cookie") ?? "", /sync_session=/);
    assert.match(html, /obsidian:\/\/inkwell\?code=/);
    assert.match(html, /AI%E5%AD%A6%E4%B9%A0%E7%AC%94%E8%AE%B0|AI学习笔记/);
    const code = html.match(/code=([A-Za-z0-9_-]+)/)?.[1] ?? "";
    assert.ok(code);
    const exchanged = await app.request("http://127.0.0.1/api/v1/auth/exchange", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, state }),
    });
    const body = await exchanged.json() as { accountId: string; apiToken: string; displayName: string };
    assert.equal(exchanged.status, 200);
    assert.ok(body.accountId);
    assert.ok(body.apiToken);
    assert.equal(body.displayName, "carol");
    const again = await app.request("http://127.0.0.1/api/v1/auth/exchange", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, state }),
    });
    assert.equal(again.status, 400);

    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const state2 = "b".repeat(32);
    const bounce = await app.request(`http://127.0.0.1/login?return=obsidian&state=${state2}`, {
      headers: { cookie },
    });
    assert.equal(bounce.status, 200);
    assert.match(await bounce.text(), /obsidian:\/\/inkwell\?code=/);

    const web = await app.request("http://127.0.0.1/api/v1/web-session", {
      method: "POST",
      headers: { authorization: `Bearer ${body.apiToken}` },
    });
    assert.equal(web.status, 200);
    const { code: webCode } = await web.json() as { code: string };
    const enter = await app.request(`http://127.0.0.1/account/enter?code=${encodeURIComponent(webCode)}`, {
      redirect: "manual",
    });
    assert.equal(enter.status, 302);
    assert.equal(enter.headers.get("location"), "/account");
    const site = await app.request("http://127.0.0.1/account", {
      headers: { cookie: (enter.headers.get("set-cookie") ?? "").split(";")[0] ?? "" },
    });
    assert.match(await site.text(), /上传情况/);
  } finally {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("single-account mode issues an account id and plaintext follows configuration", async () => {
  const dir = mkdtempSync(join(tmpdir(), "inkwell-single-"));
  const config = testConfig(dir, { mode: "single", requireEncryption: false, storage: { kind: "database" } });
  const db = await openDatabase(config);
  const app = createApp({ config, db });
  try {
    const boot = await app.request("http://127.0.0.1/api/v1/bootstrap");
    assert.equal(boot.status, 200);
    const body = await boot.json() as { mode: string; accountId: string; registration: boolean; apiToken?: string };
    assert.equal(body.mode, "single");
    assert.equal(body.registration, false);
    assert.ok(body.accountId);
    assert.equal(body.apiToken, undefined);

    const issued = await app.request("http://127.0.0.1/api/v1/bootstrap?issue=1");
    const issuedBody = await issued.json() as { apiToken?: string };
    assert.ok(issuedBody.apiToken);

    const page = await app.request("http://127.0.0.1/account");
    assert.equal(page.status, 200);
    assert.match(await page.text(), new RegExp(body.accountId));

    const keys = await deriveKeys("this-is-a-long-secret");
    const plain = new TextEncoder().encode("明文笔记");
    const fileId = await fileIdForPath(keys.idKey, "a.md", "笔记");
    const payload = {
      vault: "笔记",
      pathCipher: { v: 0, raw: bytesToBase64(new TextEncoder().encode("a.md")) },
      contentCipher: { v: 0, raw: bytesToBase64(plain) },
      contentMac: await contentMac(keys.idKey, plain),
      size: plain.byteLength,
      mtime: 1,
      encoding: "plain",
    };
    const put = await authed(app, issuedBody.apiToken, "PUT", `/api/v1/objects/${fileId}`, payload);
    assert.equal(put.status, 200, await put.text());
    assert.equal(existsSync(join(dir, "blobs")), false);
    const got = await authed(app, issuedBody.apiToken, "GET", `/api/v1/objects/${fileId}`);
    const stored = await got.json() as { contentCipher: { v: 0; raw: string } };
    const restored = await openBytes(keys.encKey, stored.contentCipher, `body:${fileId}`);
    assert.equal(new TextDecoder().decode(restored), "明文笔记");

    const [vault] = await db.listVaultStats(body.accountId);
    assert.ok(vault);
    const list = await app.request(`http://127.0.0.1/account/vault/${vault.id}`);
    assert.equal(list.status, 200);
    assert.match(await list.text(), /a\.md/);
    const filePage = await app.request(`http://127.0.0.1/account/vault/${vault.id}/file/${fileId}`);
    assert.equal(filePage.status, 200);
    assert.match(await filePage.text(), /明文笔记/);
  } finally {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a central server rejects plaintext by default", async () => {
  const dir = mkdtempSync(join(tmpdir(), "inkwell-lock-"));
  const config = testConfig(dir);
  const db = await openDatabase(config);
  const app = createApp({ config, db });
  try {
    const login = await app.request("http://127.0.0.1/auth/dev/login", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ username: "bob" }).toString(),
      redirect: "manual",
    });
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
    const started = await app.request("http://127.0.0.1/api/v1/device/start", { method: "POST" });
    const { deviceCode } = await started.json() as { deviceCode: string };
    await app.request("http://127.0.0.1/auth/dev/login", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie },
      body: new URLSearchParams({ username: "bob", device: deviceCode }).toString(),
      redirect: "manual",
    });
    const polled = await app.request(`http://127.0.0.1/api/v1/device/poll?code=${encodeURIComponent(deviceCode)}`);
    const { apiToken } = await polled.json() as { apiToken: string };
    const put = await authed(app, apiToken, "PUT", `/api/v1/objects/${"ab".repeat(32)}`, {
      vault: "笔记",
      pathCipher: { v: 0, raw: bytesToBase64(new TextEncoder().encode("a.md")) },
      contentCipher: { v: 0, raw: bytesToBase64(new TextEncoder().encode("x")) },
      contentMac: "ab".repeat(32),
      size: 1,
      mtime: 1,
      encoding: "plain",
    });
    assert.equal(put.status, 400, await put.text());
  } finally {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a plaintext vault accepts uploads until encryption is locked, and logout revokes the token", async () => {
  const dir = mkdtempSync(join(tmpdir(), "inkwell-"));
  const db = await openDatabase(testConfig(dir, { requireEncryption: false }));
  const app = createApp({ config: testConfig(dir, { requireEncryption: false }), db });
  try {
    const started = await app.request("http://127.0.0.1/api/v1/device/start", { method: "POST" });
    const { deviceCode } = await started.json() as { deviceCode: string };
    await app.request("http://127.0.0.1/auth/dev/login", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ username: "bob", device: deviceCode }).toString(),
      redirect: "manual",
    });
    const polled = await app.request(`http://127.0.0.1/api/v1/device/poll?code=${encodeURIComponent(deviceCode)}`);
    const { apiToken } = await polled.json() as { apiToken: string };
    const fileId = "ab".repeat(32);
    const plain = {
      vault: "新库",
      pathCipher: { v: 0, raw: bytesToBase64(new TextEncoder().encode("a.md")) },
      contentCipher: { v: 0, raw: bytesToBase64(new TextEncoder().encode("hi")) },
      contentMac: "cd".repeat(32),
      size: 2,
      mtime: 1,
      encoding: "plain" as const,
    };
    const created = await authed(app, apiToken, "POST", "/api/v1/vaults", { name: "新库", create: true });
    assert.equal(created.status, 200);
    const createdBody = await created.json() as { id: string; encrypted: boolean };
    assert.equal(createdBody.encrypted, false);
    assert.match(createdBody.id, /^[0-9a-f-]{36}$/i);
    const duplicate = await authed(app, apiToken, "POST", "/api/v1/vaults", { name: "新库", create: true });
    assert.equal(duplicate.status, 409);
    const temporary = await authed(app, apiToken, "POST", "/api/v1/vaults", { name: "临时", create: true });
    const temporaryId = (await temporary.json() as { id: string }).id;
    const removedVault = await authed(app, apiToken, "DELETE", `/api/v1/vaults/${temporaryId}`);
    assert.equal(removedVault.status, 200);

    const put = await authed(app, apiToken, "PUT", `/api/v1/objects/${fileId}`, plain);
    assert.equal(put.status, 200, await put.text());
    const stats = await authed(app, apiToken, "GET", "/api/v1/vaults?counts=1");
    const data = await stats.json() as { vaults: Array<{ name: string; counts?: unknown }> };
    assert.deepEqual(data.vaults.find(v => v.name === "新库")?.counts, { core: 1, config: 0, folders: 0 });
    const emptyId = "ac".repeat(32);
    const emptyPut = await authed(app, apiToken, "PUT", `/api/v1/objects/${emptyId}`, {
      ...plain,
      contentCipher: { v: 0, raw: "" },
      contentMac: "ce".repeat(32),
      size: 0,
    });
    assert.equal(emptyPut.status, 200, await emptyPut.text());

    const secret = "this-is-a-long-secret";
    const keys = await deriveKeys(secret);
    const encryptedId = await fileIdForPath(keys.idKey, "a.md", "新库");
    const body = new TextEncoder().encode("hi");
    const sealed = await authed(app, apiToken, "PUT", `/api/v1/objects/${encryptedId}`, {
      vault: "新库",
      pathCipher: await encryptBytes(keys.encKey, new TextEncoder().encode("a.md"), `path:${encryptedId}`),
      contentCipher: await encryptBytes(keys.encKey, body, `body:${encryptedId}`),
      contentMac: await contentMac(keys.idKey, body),
      size: body.byteLength,
      mtime: 2,
      encoding: "e2ee",
    });
    assert.equal(sealed.status, 200, await sealed.text());

    const rejected = await authed(app, apiToken, "PUT", `/api/v1/objects/${"ef".repeat(32)}`, plain);
    const rejectedText = await rejected.text();
    assert.equal(rejected.status, 409, rejectedText);

    const listed = await authed(app, apiToken, "GET", "/api/v1/vaults?counts=1");
    const vaults = (await listed.json() as { vaults: Array<{ name: string; encrypted: boolean }> }).vaults;
    assert.equal(vaults.find((vault) => vault.name === "新库")?.encrypted, true);

    assert.equal(Object.hasOwn(vaults.find(v => v.name === "新库")!, "counts"), false);
    const logout = await authed(app, apiToken, "POST", "/api/v1/logout");
    assert.equal(logout.status, 200);
    const again = await authed(app, apiToken, "GET", "/api/v1/vaults?counts=1");
    assert.equal(again.status, 401);
  } finally {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the home page links to install, and a remote vault can be marked encrypted first", async t => {
  const dir = mkdtempSync(join(tmpdir(), "inkwell-"));
  // The open server can be tested without a built client in a sibling checkout.
  const previous = process.env.PLUGIN_DIR;
  t.after(() => {
    if (previous === undefined) delete process.env.PLUGIN_DIR;
    else process.env.PLUGIN_DIR = previous;
  });
  process.env.PLUGIN_DIR = dir;
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ id: "inkwell", version: "0.4.2-beta.2" }));
  writeFileSync(join(dir, "main.js"), "export default {}");
  writeFileSync(join(dir, "styles.css"), "body {}");
  const db = await openDatabase(testConfig(dir, { requireEncryption: false }));
  const app = createApp({ config: testConfig(dir, { requireEncryption: false }), db });
  try {
    const home = await app.request("http://127.0.0.1/");
    assert.equal(home.status, 200);
    const html = await home.text();
    assert.match(html, /favicon\.png/);
    assert.match(html, /同步情况/);
    assert.match(html, /obsidian\.md/);
    const english = await app.request("http://127.0.0.1/", {
      headers: { "accept-language": "en-US,en;q=0.9" },
    });
    assert.match(await english.text(), /Keep Obsidian/);
    assert.match(english.headers.get("set-cookie") ?? "", /inkwell_lang=en/);
    const englishNote = await app.request("http://127.0.0.1/notes/welcome", {
      headers: { cookie: "inkwell_lang=en" },
    });
    assert.match(await englishNote.text(), /Welcome to Inkwell/);
    const switched = await app.request("http://127.0.0.1/?lang=zh", {
      headers: { cookie: "inkwell_lang=en" },
    });
    assert.match(await switched.text(), /把 Obsidian/);
    const install = await app.request("http://127.0.0.1/install");
    assert.equal(install.status, 200);
    assert.match(await install.text(), /install\.ps1/);
    const noteList = await app.request("http://127.0.0.1/notes");
    assert.equal(noteList.status, 200);
    assert.match(await noteList.text(), /示例笔记/);
    const noteDetail = await app.request("http://127.0.0.1/notes/welcome");
    assert.equal(noteDetail.status, 200);
    assert.match(await noteDetail.text(), /欢迎使用 Inkwell/);
    const missingNote = await app.request("http://127.0.0.1/notes/not-a-demo-note");
    assert.equal(missingNote.status, 404);
    const icon = await app.request("http://127.0.0.1/favicon.ico");
    assert.equal(icon.status, 200);
    assert.match(icon.headers.get("content-type") ?? "", /image\/png/);
    const script = await app.request("http://127.0.0.1/install.ps1");
    const ps1 = await script.text();
    assert.match(ps1, /community-plugins\.json/);
    assert.match(ps1, /SHA256SUMS/);
    assert.doesNotMatch(ps1, /\$list\.Count -eq 1/);
    const sh = await (await app.request("http://127.0.0.1/install.sh")).text();
    assert.match(sh, /curl --retry 3/);
    assert.match(sh, /SHA256SUMS/);
    assert.doesNotMatch(sh, /urlretrieve/);
    const latest = await app.request("http://127.0.0.1/plugin/inkwell/latest");
    assert.equal(latest.status, 200);
    assert.equal((await latest.text()).trim(), "0.4.2-beta.2");
    const sums = await app.request("http://127.0.0.1/plugin/inkwell/0.4.2-beta.2/SHA256SUMS");
    assert.equal(sums.status, 200);
    assert.match(await sums.text(), /[0-9a-f]{64}  main\.js/);
    const account = await app.request("http://127.0.0.1/install");
    assert.match(await account.text(), /CERTIFICATE_VERIFY_FAILED/);

    const started = await app.request("http://127.0.0.1/api/v1/device/start", { method: "POST" });
    const { deviceCode } = await started.json() as { deviceCode: string };
    await app.request("http://127.0.0.1/auth/dev/login", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ username: "cara", device: deviceCode }).toString(),
      redirect: "manual",
    });
    const polled = await app.request(`http://127.0.0.1/api/v1/device/poll?code=${encodeURIComponent(deviceCode)}`);
    const { apiToken } = await polled.json() as { apiToken: string };
    const locked = await authed(app, apiToken, "POST", "/api/v1/vaults", { name: "锁库", encrypted: true });
    assert.equal((await locked.json() as { encrypted: boolean }).encrypted, true);
    const blocked = await authed(app, apiToken, "PUT", `/api/v1/objects/${"11".repeat(32)}`, {
      vault: "锁库",
      pathCipher: { v: 0, raw: bytesToBase64(new TextEncoder().encode("a.md")) },
      contentCipher: { v: 0, raw: bytesToBase64(new TextEncoder().encode("hi")) },
      contentMac: "cd".repeat(32),
      size: 2,
      mtime: 1,
      encoding: "plain",
    });
    assert.equal(blocked.status, 409);
  } finally {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("object revisions reject a stale parent and changes are incremental", async () => {
  const dir = mkdtempSync(join(tmpdir(), "inkwell-rev-"));
  const config = testConfig(dir, { requireEncryption: false });
  const db = await openDatabase(config);
  const app = createApp({ config, db });
  try {
    const apiToken = await devToken(app);
    const fileId = "ab".repeat(32);
    const otherId = "cd".repeat(32);
    const vault = "笔记";
    const first = plainObject(vault, "aa".repeat(32), "one");
    const created = await authed(app, apiToken, "PUT", `/api/v1/objects/${fileId}`, first);
    assert.equal(created.status, 200, await created.clone().text());
    const createdBody = await created.json() as PutResult;
    assert.equal(createdBody.rev, 1);

    const second = plainObject(vault, "bb".repeat(32), "two", 1);
    const updated = await authed(app, apiToken, "PUT", `/api/v1/objects/${fileId}`, second);
    assert.equal(updated.status, 200, await updated.clone().text());
    const updatedBody = await updated.json() as PutResult;
    assert.equal(updatedBody.rev, 2);

    const stale = plainObject(vault, "cc".repeat(32), "three", 1);
    const conflict = await authed(app, apiToken, "PUT", `/api/v1/objects/${fileId}`, stale);
    assert.equal(conflict.status, 409);
    const conflictBody = await conflict.json() as ConflictBody;
    assert.equal(conflictBody.reason, "parent_rev");
    assert.equal(conflictBody.file?.rev, 2);
    assert.equal(conflictBody.file?.contentMac, second.contentMac);
    assert.equal(conflictBody.file?.mtime, second.mtime);
    assert.equal(conflictBody.file?.encoding, "plain");

    const blind = plainObject(vault, "dd".repeat(32), "four");
    const blindConflict = await authed(app, apiToken, "PUT", `/api/v1/objects/${fileId}`, blind);
    assert.equal(blindConflict.status, 409);
    assert.equal((await blindConflict.json() as ConflictBody).reason, "parent_rev");

    const same = plainObject(vault, second.contentMac, "two", 1);
    const idempotent = await authed(app, apiToken, "PUT", `/api/v1/objects/${fileId}`, same);
    assert.equal(idempotent.status, 200, await idempotent.clone().text());
    assert.equal((await idempotent.json() as PutResult).rev, 2);

    const other = await authed(app, apiToken, "PUT", `/api/v1/objects/${otherId}`, plainObject(vault, "ee".repeat(32), "other"));
    assert.equal(other.status, 200, await other.clone().text());
    const removed = await authed(app, apiToken, "POST", "/api/v1/deletions", {
      vault,
      ids: [fileId],
      localCount: 1,
    });
    assert.equal(removed.status, 200);

    const manifestRes = await authed(app, apiToken, "GET", `/api/v1/manifest?vault=${encodeURIComponent(vault)}`);
    const manifest = await manifestRes.json() as Manifest;
    assert.equal(manifest.files.length, 1);
    assert.equal(manifest.files[0]?.fileId, otherId);
    assert.equal(manifest.files[0]?.rev, 1);
    assert.equal(typeof manifest.cursor, "number");
    assert.ok((manifest.cursor ?? 0) >= 3);

    const all = await authed(app, apiToken, "GET", `/api/v1/changes?vault=${encodeURIComponent(vault)}`);
    assert.equal(all.status, 200);
    const allBody = await all.json() as ChangesResponse;
    assert.deepEqual(allBody.changes.map((change) => change.op), ["upsert", "upsert", "upsert", "delete"]);
    assert.equal(allBody.changes[1]?.rev, 2);
    assert.equal(allBody.changes[3]?.op, "delete");
    assert.equal(allBody.changes[3]?.fileId, fileId);
    const head = allBody.cursor;
    const since = allBody.changes[1]?.seq ?? 0;
    const page = await authed(app, apiToken, "GET", `/api/v1/changes?vault=${encodeURIComponent(vault)}&since=${since}`);
    const pageBody = await page.json() as ChangesResponse;
    assert.deepEqual(pageBody.changes.map((change) => change.seq), allBody.changes.slice(2).map((change) => change.seq));
    assert.equal(pageBody.cursor, head);
    assert.equal(pageBody.more, false);
    const emptySince = await authed(app, apiToken, "GET", `/api/v1/changes?vault=${encodeURIComponent(vault)}&since=`);
    const emptyBody = await emptySince.json() as ChangesResponse;
    assert.equal(emptyBody.changes.length, allBody.changes.length);

    const deletedParent = plainObject(vault, "ff".repeat(32), "gone", 2);
    const gone = await authed(app, apiToken, "PUT", `/api/v1/objects/${fileId}`, deletedParent);
    assert.equal(gone.status, 409);
    const goneBody = await gone.json() as ConflictBody;
    assert.equal(goneBody.reason, "deleted");
    assert.equal(goneBody.file, null);
  } finally {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("signed url list uploads and downloads without proxying the body twice", async () => {
  const dir = mkdtempSync(join(tmpdir(), "inkwell-urls-"));
  const config = testConfig(dir, { requireEncryption: false });
  const db = await openDatabase(config);
  const app = createApp({ config, db });
  try {
    const token = await devToken(app);
    const fileId = "ab".repeat(32);
    const contentCipher = { v: 0 as const, raw: bytesToBase64(new TextEncoder().encode("hello")) };
    const content = JSON.stringify(contentCipher);
    const bytes = Buffer.byteLength(content);
    const meta = {
      vault: "diary",
      pathCipher: { v: 0 as const, raw: bytesToBase64(new TextEncoder().encode("a.md")) },
      contentMac: "cd".repeat(32),
      size: 5,
      mtime: 1700000000000,
      encoding: "plain" as const,
      parentRev: null,
      blobBytes: bytes,
    };
    const issued = await authed(app, token, "POST", "/api/v1/urls", {
      vault: "diary",
      uploads: [{ fileId, parentRev: null, bytes }],
    });
    assert.equal(issued.status, 200, await issued.clone().text());
    const listed = await issued.json() as { uploads: { url: string }[]; conflicts: unknown[] };
    assert.equal(listed.conflicts.length, 0);
    assert.equal(listed.uploads.length, 1);
    const uploadUrl = listed.uploads[0]?.url ?? "";
    assert.match(uploadUrl, /\/api\/v1\/direct\//);
    const put = await app.request(uploadUrl, { method: "PUT", body: content });
    assert.equal(put.status, 204, await put.text());
    const committed = await authed(app, token, "POST", `/api/v1/objects/${fileId}/commit`, meta);
    assert.equal(committed.status, 200, await committed.text());

    const conflicted = await authed(app, token, "POST", "/api/v1/urls", {
      vault: "diary",
      uploads: [{ fileId, parentRev: null, bytes }],
    });
    const conflictBody = await conflicted.json() as { uploads: unknown[]; conflicts: { reason: string }[] };
    assert.equal(conflictBody.uploads.length, 0);
    assert.equal(conflictBody.conflicts[0]?.reason, "parent_rev");

    const downloads = await authed(app, token, "POST", "/api/v1/urls", { vault: "diary", downloads: [fileId] });
    assert.equal(downloads.status, 200, await downloads.clone().text());
    const saved = await downloads.json() as { downloads: { url: string; contentMac: string }[]; missing: string[] };
    assert.deepEqual(saved.missing, []);
    const body = await app.request(saved.downloads[0]?.url ?? "");
    assert.equal(body.status, 200);
    assert.equal(await body.text(), content);
    const legacy = await authed(app, token, "GET", `/api/v1/objects/${fileId}`);
    assert.equal(legacy.status, 200);
    assert.equal(JSON.stringify((await legacy.json() as { contentCipher: unknown }).contentCipher), content);
    const forged = await app.request(`http://127.0.0.1/api/v1/direct/${"0".repeat(8)}-0000-0000-0000-000000000000/${fileId}?exp=${Date.now() + 1000}&sig=${"0".repeat(64)}`);
    assert.equal(forged.status, 401);
  } finally {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

function plainObject(vault: string, contentMac: string, text: string, parentRev?: number): {
  vault: string;
  pathCipher: { v: 0; raw: string };
  contentCipher: { v: 0; raw: string };
  contentMac: string;
  size: number;
  mtime: number;
  encoding: "plain";
  parentRev?: number;
  parent_rev?: number;
} {
  const bytes = new TextEncoder().encode(text);
  return {
    vault,
    pathCipher: { v: 0, raw: bytesToBase64(new TextEncoder().encode("a.md")) },
    contentCipher: { v: 0, raw: bytesToBase64(bytes) },
    contentMac,
    size: bytes.byteLength,
    mtime: 1700000000000,
    encoding: "plain",
    ...(parentRev === undefined ? {} : { parentRev, parent_rev: parentRev }),
  };
}

async function devToken(app: ReturnType<typeof createApp>): Promise<string> {
  const started = await app.request("http://127.0.0.1/api/v1/device/start", { method: "POST" });
  const { deviceCode } = await started.json() as { deviceCode: string };
  await app.request("http://127.0.0.1/auth/dev/login", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ username: "rev-user", device: deviceCode }).toString(),
    redirect: "manual",
  });
  const polled = await app.request(`http://127.0.0.1/api/v1/device/poll?code=${encodeURIComponent(deviceCode)}`);
  const { apiToken } = await polled.json() as { apiToken: string };
  return apiToken;
}

function testConfig(dir: string, extra: Partial<AppConfig> = {}): AppConfig {
  return {
    port: 0,
    dataDir: dir,
    sessionSecret: "test-secret",
    oidc: null,
    allowDevLogin: true,
    mode: "central",
    requireEncryption: true,
    accessToken: "",
    database: { kind: "sqlite", path: join(dir, "sync.db") },
    storage: { kind: "file" },
    sessionTtlMs: 30 * 24 * 60 * 60 * 1000,
    adminKey: "test-admin",
    batchSize: 100,
    ...extra,
  };
}

async function authed(
  app: ReturnType<typeof createApp>,
  token: string,
  method: string,
  path: string,
  payload?: unknown,
): Promise<Response> {
  const bodyText = payload === undefined ? "" : JSON.stringify(payload);
  return app.request(`http://127.0.0.1${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(bodyText ? { "content-type": "application/json" } : {}),
    },
    body: bodyText || undefined,
  });
}

test("vault browser initially hides only root config files and preserves attachment links", () => {
  const paths = ["n.md", "book.pdf", "images/图.png", ".obsidian-old/a.json", "docs/.obsidian/n.md", ".obsidian/app.json", ".OBSIDIAN\\plugins\\demo\\main.js"];
  const files = paths.map((path, i) => ({ fileId: String(i), path, size: 1, updatedAt: 1 }));
  const vault = { name: "test", id: "test", encrypted: false, files: files.length, bytes: files.length, lastSyncAt: 1 };
  const html = vaultFilesPage({ vault, files });
  const rows = html.match(/<tr data-file-row[^>]*>/g) ?? [];
  assert.deepEqual(rows.map(row => row.includes(" hidden")), [false, false, false, false, false, true, true]);
  assert.match(html, /显示配置文件 \(2\)/);
  assert.match(html, /核心文件 5 · 配置文件 2/);
  assert.doesNotMatch(vaultFilesPage({ vault: { ...vault, encrypted: true }, files }), /data-file-row|show-config|book\.pdf/);
});

test("cumulative commits replace a single patch, reject stale writes and compact the same tip", async () => {
  const dir = mkdtempSync(join(tmpdir(), "inkwell-live-"));
  const policy = { checkpointBytes: 524288, inlineBytes: 0, deltaBytes: 128, deltaEdits: 3, deltaAgeMs: 86400000, snapshotBytes: 4096, verifyMs: 100, batchBytes: 4096 };
  const config = testConfig(dir, { storage: { kind: "database" }, requireEncryption: false, syncPolicy: policy });
  const db = await openDatabase(config);
  const app = createApp({ config, db });
  try {
    const token = await devToken(app);
    const { diffBytes, applyPatch } = await import("../shared/src/patch");
    const { plainMac } = await import("../shared/src/crypto");
    const fileId = "a".repeat(64);
    const vault = "docs";
    const url = "/api/v1/objects/" + fileId;
    const base = "original".repeat(64);
    const hash = (text: string) => plainMac(Buffer.from(text));
    const baseMac = await hash(base);
    const post = (path: string, data: unknown) => authed(app, token, "POST", "/api/v1/" + path, data);
    assert.equal((await authed(app, token, "PUT", url, plainObject(vault, baseMac, base))).status, 200);
    async function change(rev: number, before: string, after: string) {
      const { contentCipher, ...meta } = plainObject(vault, await hash(after), after, rev);
      const patchCipher = { v: 0, raw: bytesToBase64(diffBytes(Buffer.from(base), Buffer.from(after))) };
      const body = { ...meta, blobBytes: 0, liveDelta: { baseMac, parentMac: await hash(before), patchCipher } };
      const res = await post("objects/commit-batch", { commits: [{ fileId, body }] });
      return (await res.json() as {results:{status:number}[]}).results[0].status;
    }
    assert.equal(await change(1, base, "x".repeat(200)), 428);
    assert.equal(await change(1, base, base + "1"), 200);
    assert.equal(await change(1, base, base + "2"), 409);
    assert.equal(await change(2, base, base + "2"), 409);
    policy.deltaAgeMs = 1;
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(await change(2, base + "1", base + "2"), 428);
    policy.deltaAgeMs = 86400000;
    assert.equal(await change(2, base + "1", base + "2"), 200);
    assert.equal(await change(3, base + "2", base + "3"), 428);
    assert.equal((await post("deletions", { vault, ids: [fileId], localCount: 1, expected: { [fileId]: 1 } })).status, 409);
    assert.equal((await post("urls", { vault, downloads: [fileId] })).status, 426);
    const page = await post("urls", { vault, downloads: [fileId], cumulative: true });
    const { downloads } = await page.json() as {downloads: {url:string; liveDelta:{patchCipher:{raw:string}; edits:number}}[]};
    const delta = downloads[0].liveDelta;
    assert.equal(delta.edits, 2);
    const physical = await app.request(downloads[0].url);
    const bytes = Buffer.from((await physical.json() as {raw:string}).raw, "base64");
    assert.equal(bytes.toString(), base);
    assert.equal(Buffer.from(applyPatch(bytes, Buffer.from(delta.patchCipher.raw,"base64"))).toString(), base + "2");
    const account = (await db.findAccountByToken(token))!;
    const [archived, checkpoint] = await db.listFileVersions(account,fileId,vault,100);
    assert.equal(archived.contentMac, await hash(base+"1"));
    assert.equal(archived.baseVersionId, checkpoint.versionId);
    assert.equal(archived.sealed, false);
    assert.deepEqual(await db.listPendingDeltaStats(account,fileId), []);
    const savedPatch = (await db.getPatch(account,archived.versionId))!;
    assert.equal(Buffer.from(applyPatch(bytes, Buffer.from(JSON.parse(savedPatch).raw,"base64"))).toString(), base+"1");
    assert.deepEqual(await db.deleteObjects(account, [fileId], vault, { [fileId]: 3 }), [fileId]);
    assert.deepEqual(await db.deltaHeads(account, vault), {});
    assert.equal((await db.restoreTrash(account, fileId, vault))?.rev, 4);
    assert.equal((await db.deltaHeads(account, vault))[fileId].edits, 2);
    const original = (await db.findObject(account, fileId))!;
    const cursor = await db.vaultCursor(account, vault);
    const originalBody = await db.getBlob(account, fileId);
    await assert.rejects(db.putObjectRevision(original, 4,
      () => db.putBlob(account, fileId, "interrupted write"), false,
      async () => { throw new Error("checkpoint failed"); },
      { compact: true, atomicHistory: true }), /checkpoint failed/);
    assert.equal(await db.vaultCursor(account, vault), cursor);
    assert.equal((await db.findObject(account, fileId))?.rev, 4);
    assert.equal(await db.getBlob(account, fileId), originalBody);
    assert.equal((await db.deltaHeads(account, vault))[fileId].edits, 2);
    const full = plainObject(vault, await hash(base + "2"), base + "2", 4);
    const content = JSON.stringify(full.contentCipher);
    const grant = await post("urls", { vault, uploads: [{fileId, parentRev: 4, bytes: content.length}] });
    const {uploads} = await grant.json() as {uploads:{url:string}[]};
    assert.ok((await app.request(uploads[0].url, {method:"PUT",body:content})).ok);
    assert.equal((await post("objects/" + fileId + "/commit", { ...full, blobBytes: content.length, compact: true })).status, 200);
    const tip = await authed(app, token, "GET", url);
    assert.equal(tip.status, 200);
    assert.deepEqual((await tip.json() as {contentCipher:unknown}).contentCipher, full.contentCipher);
    assert.equal(await db.liveDelta(account, fileId), undefined);
    assert.equal((await db.latestFileVersion(account, fileId))?.tipRev, 5);
    const history = await authed(app, token, "GET", "/api/v1/files/"+fileId+"/versions?vault="+vault+"&limit=1&encoding=plain&contentMac="+archived.contentMac);
    assert.equal(history.status,200);
    const pageVersions = await history.json() as {versions:{versionId:string}[]};
    assert.deepEqual(pageVersions.versions.map(v=>v.versionId), [archived.versionId,checkpoint.versionId]);
    assert.deepEqual(await db.historyForContent(account,fileId,"other",archived.contentMac,"plain"), []);
    assert.equal(await db.getPatch(account,archived.versionId), savedPatch);
    assert.equal((await db.findFileVersion(account,archived.versionId))?.sealed, false);
    await db.dropExcessHistory(account,fileId,1);
    assert.equal(await db.getPatch(account,archived.versionId), undefined);
  } finally {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("mass deletion requires an exact revision set and stale approval rolls the whole batch back", async t => {
  const dir = mkdtempSync(join(tmpdir(),"inkwell-delete-"));
  const config = testConfig(dir, {storage:{kind:"database"},requireEncryption:false});
  const db = await openDatabase(config);
  t.after(async () => { await db.close(); rmSync(dir,{recursive:true,force:true}); });
  const app = createApp({config,db});
  const token = await devToken(app);
  const account = (await db.findAccountByToken(token))!;
  const vault = "mass-delete";
  const ids = Array.from({length:50},(_,i)=>(i+1).toString(16).padStart(64,"0"));
  for (const id of ids) {
    const res = await authed(app,token,"PUT","/api/v1/objects/"+id,plainObject(vault,id,id));
    assert.equal(res.status,200);
  }
  const batch = ids.slice(0,10);
  const remove = (confirmed:boolean, expected?:Record<string,number>) =>
    authed(app,token,"POST","/api/v1/deletions",{vault,ids:batch,localCount:40,confirmed,expected});
  const revisions = Object.fromEntries(batch.map(id=>[id,1]));
  assert.equal((await remove(false,revisions)).status,409);
  assert.equal((await remove(true)).status,409);
  assert.equal((await remove(true,{...revisions,[batch[9]]:2})).status,409);
  const missing = "f".repeat(64);
  const absent = await authed(app,token,"POST","/api/v1/deletions",{
    vault,ids:[...batch,missing],localCount:39,confirmed:true,expected:{...revisions,[missing]:1},
  });
  assert.equal(absent.status,409);
  assert.equal((await db.listObjects(account,vault)).length,50);
  assert.equal((await remove(true,revisions)).status,200);
  assert.equal((await db.listObjects(account,vault)).length,40);
});

test("automatic checks cache state per vault, page remote changes and deliver aged checkpoints without another request", async t => {
  const dir=mkdtempSync(join(tmpdir(),"inkwell-poll-"));
  const config=testConfig(dir,{requireEncryption:false,storage:{kind:"database"}});
  const db=await openDatabase(config);
  t.after(async()=>{await db.close();rmSync(dir,{recursive:true,force:true});});
  const app=createApp({config,db});
  const owner=await db.upsertAccount(crypto.randomUUID(),"Owner");
  const other=await db.upsertAccount(crypto.randomUUID(),"Other");
  const token=await db.issueToken(owner.id,60000);
  const name="notes";
  const id=await db.createVault(owner.id,name,false);
  const route="/api/v1/changes?vault="+id+"&check=auto&limit=1";
  async function check(since:number,known="") {
    const res=await authed(app,token,"GET",route+"&since="+since+"&known="+known);
    assert.equal(res.status,200);
    assert.match(res.headers.get("cache-control")??"",/no-store/);
    const page=await res.json() as ChangesResponse;
    assert.ok(page.check);
    return {...page,check:page.check};
  }
  const first=await check(0);
  assert.equal(first.check.state?.vaultId,id);
  assert.equal(first.check.state?.encrypted,false);
  assert.deepEqual(first.check.state?.limits,{maxFiles:0,maxBytes:0,trashDays:30,trashMaxFiles:200});
  assert.deepEqual(first.check.state?.heads,{});
  const again=await check(0,first.check.version);
  assert.equal(again.check.state,undefined);
  assert.deepEqual(again.changes,[]);
  assert.deepEqual(again.check.flush,[]);
  assert.equal((await authed(app,await db.issueToken(other.id,60000),"GET",route)).status,404);
  assert.equal((await app.request(route)).status,401);
  config.accessToken=crypto.randomUUID();
  assert.equal((await authed(app,token,"GET",route)).status,403);
  assert.equal((await app.request(route,{headers:{authorization:"Bearer "+token,"x-access-token":config.accessToken}})).status,200);
  config.accessToken="";
  config.batchSize=5;
  const update=await check(0,first.check.version);
  assert.equal(update.check.state?.batchSize,5);
  await db.setVaultLimits(owner.id,id,99,0);
  const limits=await check(0,update.check.version);
  assert.equal(limits.check.state?.limits.maxFiles,99);

  for (const ch of ["a","b"]) {
    const mac=ch.repeat(64);
    assert.equal((await authed(app,token,"PUT","/api/v1/objects/"+mac,plainObject(name,mac,ch))).status,200);
  }
  const page=await check(0,limits.check.version);
  assert.equal(page.more,true);
  assert.equal(page.cursor,1);
  assert.equal(page.changes.length,1);
  assert.ok(page.check.state);
  const tail=await check(page.cursor,page.check.version);
  assert.equal(tail.cursor,2);
  assert.equal(tail.more,false);
  assert.equal(tail.changes.length,1);
  const fileId="a".repeat(64);
  const latest=(await db.latestFileVersion(owner.id,fileId))!;
  const versionId="c".repeat(64);
  await db.insertFileVersion({...latest,versionId,kind:"delta",baseVersionId:latest.versionId,sealed:false,foldedInto:""});
  await db.setVersionCreatedAt(versionId,Date.now()-26*3600000);
  const due=await check(tail.cursor,tail.check.version);
  assert.equal(due.check.state,undefined);
  assert.deepEqual(due.changes,[]);
  assert.deepEqual(due.check.flush,[fileId]);
  const legacy=await authed(app,token,"GET","/api/v1/changes?vault="+id+"&since=2");
  assert.equal((await legacy.json() as ChangesResponse).check,undefined);
});

test("vault encryption is owner-scoped, proof-gated and cannot publish an incomplete conversion",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"inkwell-encryption-"));
  const config=testConfig(dir,{requireEncryption:false,storage:{kind:"database"}});
  const db=await openDatabase(config);
  t.after(async()=>{await db.close();rmSync(dir,{recursive:true,force:true});});
  const app=createApp({config,db});
  const owner=await db.upsertAccount(crypto.randomUUID(),"Owner");
  const other=await db.upsertAccount(crypto.randomUUID(),"Other");
  const token=await db.issueToken(owner.id,60000);
  const name="notes";
  const id=await db.createVault(owner.id,name,false);
  const path="/api/v1/vaults/"+id+"/encryption";
  const {createHash,randomBytes}=await import("node:crypto");
  const proof=randomBytes(32).toString("base64url");
  const box={v:1,salt:randomBytes(16).toString("base64"),iv:randomBytes(12).toString("base64"),
    ct:randomBytes(96).toString("base64"),guard:createHash("sha256").update(proof).digest("hex")};
  const post=(body:unknown)=>authed(app,token,"POST",path,body);
  assert.equal((await app.request(path)).status,401);
  const foreign=await db.issueToken(other.id,60000);
  assert.equal((await authed(app,foreign,"GET",path)).status,404);
  assert.equal((await authed(app,foreign,"POST",path,{action:"encrypt",cursor:0,box,proof})).status,404);
  assert.equal((await post({action:"encrypt",cursor:0,box,proof,password:"do not upload"})).status,400);
  assert.equal((await post({action:"encrypt",cursor:0,box,proof:"x".repeat(43)})).status,403);
  assert.equal((await db.encryptionState(owner.id,id)).encrypted,false);
  const mac="c".repeat(64);
  assert.equal((await authed(app,token,"PUT","/api/v1/objects/"+mac,plainObject(name,mac,"text"))).status,200);
  assert.equal((await post({action:"encrypt",cursor:0,box,proof})).status,409);
  assert.equal((await post({action:"encrypt",cursor:1,box,proof})).status,200);
  const read=await authed(app,token,"GET",path);
  assert.match(read.headers.get("cache-control")??"",/no-store/);
  const state=await read.json() as import("../shared/src/protocol").EncryptionState;
  assert.equal(state.encrypted,true);
  assert.equal(state.conversion,"encrypt");
  assert.equal(state.plain,1);
  assert.deepEqual(state.box,box);
  assert.ok(!JSON.stringify(state).includes(proof));
  assert.equal((await post({action:"finish",cursor:1,proof})).status,409);
  assert.equal((await post({action:"cancel-pending",cursor:1})).status,409);
  assert.equal((await post({action:"decrypt",cursor:1,proof})).status,409);
  await assert.rejects(db.deleteObjects(owner.id,[mac],name),/conversion/);
  assert.equal((await db.listObjects(owner.id,name)).length,1);
});

test("an empty vault requires a valid unlock proof to disable encryption and honors required encryption",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"inkwell-empty-"));
  const config=testConfig(dir,{requireEncryption:false,storage:{kind:"database"}});
  const db=await openDatabase(config);
  t.after(async()=>{await db.close();rmSync(dir,{recursive:true,force:true});});
  const app=createApp({config,db});
  const owner=await db.upsertAccount(crypto.randomUUID(),"Owner");
  const token=await db.issueToken(owner.id,60000);
  const id=await db.createVault(owner.id,"empty",true);
  const path="/api/v1/vaults/"+id+"/encryption";
  const post=(body:object)=>authed(app,token,"POST",path,{cursor:0,...body});
  const {createHash,randomBytes}=await import("node:crypto");
  const proof=randomBytes(32).toString("base64url");
  const box={v:1,salt:randomBytes(16).toString("base64"),iv:randomBytes(12).toString("base64"),
    ct:randomBytes(96).toString("base64"),guard:createHash("sha256").update(proof).digest("hex")};
  assert.equal((await post({action:"cancel-pending"})).status,200);
  assert.equal((await post({action:"encrypt",box,proof})).status,200);
  assert.equal((await post({action:"cancel-pending"})).status,409);
  assert.equal((await post({action:"decrypt",proof:"b".repeat(43)})).status,403);
  config.requireEncryption=true;
  assert.equal((await post({action:"decrypt",proof})).status,403);
  config.requireEncryption=false;
  assert.equal((await post({action:"decrypt",proof})).status,200);
  assert.equal((await db.encryptionState(owner.id,id)).encrypted,false);
});
