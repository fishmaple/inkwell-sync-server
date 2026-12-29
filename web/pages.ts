import { countFiles, isConfigFile, type FileCounts } from "../shared/src/counts";
import { AsyncLocalStorage } from "node:async_hooks";
import { siteLang, siteText } from "./i18n";

export interface FrontendNavItem {
  href: string;
  id: string;
  label: string;
}

const navStore = new AsyncLocalStorage<readonly FrontendNavItem[]>();

export function withFrontendNav<T>(nav: readonly FrontendNavItem[], run: () => T): T {
  return navStore.run(nav, run);
}

export function esc(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function layout(title: string, body: string, here = "", options: { wide?: boolean; hideTitle?: boolean } = {}): string {
  return `<!doctype html>
<html lang="${siteLang() === "en" ? "en" : "zh-CN"}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(title)}</title>
  <link rel="icon" href="/favicon.png?v=3" type="image/png">
  <link rel="apple-touch-icon" href="/favicon.png?v=3">
  <style>
    :root {
      color-scheme: light;
      --bg: #f6f2e9;
      --bg2: #efe8da;
      --ink: #1b1a17;
      --muted: #6d6559;
      --line: #e5ddcc;
      --card: #fffdf8;
      --accent: #1f6f5c;
      --accent2: #145244;
      --soft: #e6f1ec;
      --warn: #8a4b12;
      --radius: 18px;
      --shadow: 0 18px 45px rgba(47, 38, 22, .08);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      color: var(--ink);
      font: 16px/1.65 "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      background:
        radial-gradient(900px 500px at 15% -10%, #fffdf7 0%, transparent 65%),
        linear-gradient(180deg, var(--bg), var(--bg2));
    }
    .site-inner { width: min(1040px, calc(100% - 40px)); margin: 0 auto; }
    .site-inner.wide { width: min(1180px, calc(100% - 40px)); }
    .site-head {
      position: sticky;
      top: 0;
      z-index: 20;
      background: rgba(246, 242, 233, .82);
      backdrop-filter: blur(14px);
      border-bottom: 1px solid var(--line);
    }
    .site-head .site-inner { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 13px 0; }
    .brand { display: flex; align-items: center; gap: 10px; color: var(--ink); text-decoration: none; font-weight: 750; letter-spacing: -.02em; font-size: 18px; }
    .brand-mark {
      width: 32px;
      height: 32px;
      border-radius: 10px;
      display: grid;
      place-items: center;
      color: #fff;
      font-size: 15px;
      font-weight: 800;
      background: linear-gradient(135deg, var(--accent), #2f8b73);
      box-shadow: 0 8px 18px rgba(31, 111, 92, .28);
    }
    .topnav { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
    .topnav a { color: var(--muted); text-decoration: none; padding: 7px 10px; border-radius: 9px; font-size: 14px; }
    .topnav a:hover { color: var(--ink); background: #fff9ee; }
    .topnav a.is-here { color: var(--accent2); background: var(--soft); font-weight: 650; }
    .lang-switch { display: flex; align-items: center; gap: 1px; margin-left: 3px; padding-left: 9px; border-left: 1px solid var(--line); font-size: 12px; }
    .lang-switch a { padding: 4px 6px; border-radius: 6px; color: var(--muted); text-decoration: none; }
    .lang-switch a.is-active { background: var(--soft); color: var(--accent2); font-weight: 650; }
    .lang-switch span { color: var(--line); }
    main.site-inner { padding: 44px 0 72px; }
    h1 { font-size: clamp(30px, 4.6vw, 46px); line-height: 1.06; letter-spacing: -.045em; margin: 0 0 12px; font-weight: 760; }
    h2 { font-size: 20px; letter-spacing: -.02em; margin: 26px 0 10px; }
    h3 { font-size: 15px; margin: 18px 0 8px; }
    p, li { color: #3e3a33; }
    .lead { font-size: 18px; color: var(--muted); max-width: 680px; margin: 0 0 24px; }
    .eyebrow { font-size: 12px; letter-spacing: .14em; text-transform: uppercase; color: var(--accent); font-weight: 700; margin: 0 0 10px; }
    .card { background: var(--card); border: 1px solid var(--line); border-radius: var(--radius); padding: 24px; margin-top: 18px; box-shadow: var(--shadow); }
    .feature-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; margin: 22px 0; }
    .feature { margin: 0; }
    .feature h3 { margin: 0 0 6px; font-size: 16px; }
    .feature p { margin: 0; color: var(--muted); font-size: 14px; }
    .hero-actions { display: flex; gap: 10px; flex-wrap: wrap; margin: 22px 0 8px; }
    .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    label { display: block; font-size: 14px; margin-bottom: 6px; color: var(--muted); }
    input, select, textarea {
      width: 100%;
      border: 1px solid #dcd3c2;
      background: #fff;
      border-radius: 11px;
      padding: 10px 12px;
      font: inherit;
      color: var(--ink);
    }
    input:focus, select:focus, textarea:focus { outline: 2px solid rgba(31, 111, 92, .18); border-color: var(--accent); }
    input[name="code"] { text-transform: uppercase; }
    button, .button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      border: 0;
      border-radius: 11px;
      padding: 10px 16px;
      background: linear-gradient(135deg, var(--accent), #2c816a);
      color: #f8fffb;
      font: inherit;
      font-weight: 650;
      text-decoration: none;
      cursor: pointer;
      box-shadow: 0 8px 18px rgba(31, 111, 92, .20);
      transition: transform .15s ease, box-shadow .15s ease, background .15s ease;
    }
    button:hover, .button:hover { transform: translateY(-1px); box-shadow: 0 12px 24px rgba(31, 111, 92, .26); }
    button.secondary, .button.secondary { background: #fffdf8; color: var(--accent2); border: 1px solid var(--line); box-shadow: none; }
    button.secondary:hover, .button.secondary:hover { border-color: var(--accent); box-shadow: none; }
    button.ghost, .button.ghost { background: transparent; color: var(--muted); box-shadow: none; border: 1px solid transparent; }
    table { width: 100%; border-collapse: collapse; font-size: 14px; }
    th, td { text-align: left; padding: 12px 8px; border-bottom: 1px solid #efe8da; vertical-align: top; }
    th { font-size: 12px; letter-spacing: .05em; text-transform: uppercase; color: var(--muted); font-weight: 700; }
    tr:hover td { background: #fffaf0; }
    .muted { color: var(--muted); font-size: 14px; }
    .warn { color: var(--warn); font-size: 14px; }
    .id, pre.command { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 14px; word-break: break-all; white-space: pre-wrap; }
    pre.command { background: #15231e; color: #e8f5ef; border-radius: 14px; padding: 16px 18px; overflow: auto; }
    pre.file-content {
      background: #15231e;
      color: #e8f5ef;
      border-radius: 14px;
      padding: 18px 20px;
      overflow: auto;
      max-height: 72vh;
      white-space: pre-wrap;
      word-break: break-word;
      font: 14px/1.7 ui-monospace, SFMono-Regular, Consolas, monospace;
    }
    .file-image { display: block; max-width: 100%; height: auto; border: 1px solid var(--line); border-radius: 14px; background: #fff; }
    .id { background: #f6f1e6; border-radius: 9px; padding: 3px 7px; display: inline-block; }
    .code {
      font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
      font-size: clamp(22px, 4vw, 34px);
      letter-spacing: .14em;
      background: var(--soft);
      color: var(--accent2);
      border: 1px dashed #bcd8cd;
      border-radius: 14px;
      padding: 14px 16px;
      text-align: center;
      margin: 8px 0;
    }
    form { display: grid; gap: 12px; }
    ol, ul { padding-left: 20px; }
    .steps { counter-reset: step; list-style: none; padding: 0; display: grid; gap: 12px; }
    .steps li { position: relative; padding-left: 38px; }
    .steps li::before {
      counter-increment: step;
      content: counter(step);
      position: absolute;
      left: 0;
      top: 1px;
      width: 26px;
      height: 26px;
      border-radius: 50%;
      display: grid;
      place-items: center;
      background: var(--soft);
      color: var(--accent2);
      font-weight: 700;
      font-size: 13px;
    }
    details { border-top: 1px solid var(--line); padding: 12px 0; }
    summary { cursor: pointer; color: var(--muted); font-weight: 650; }
    a.inline { color: var(--accent2); text-decoration: none; border-bottom: 1px solid rgba(31, 111, 92, .28); }
    a.inline:hover { border-bottom-color: var(--accent2); }
    .site-foot { border-top: 1px solid var(--line); padding: 22px 0 38px; color: var(--muted); font-size: 13px; }
    .site-foot .site-inner { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
    .site-foot a { color: var(--muted); text-decoration: none; margin-left: 12px; }
    .site-foot a:hover { color: var(--accent2); }
    @media (max-width: 720px) {
      .site-head .site-inner { flex-direction: column; align-items: flex-start; }
      .feature-grid { grid-template-columns: 1fr; }
      main.site-inner { padding-top: 30px; }
    }
  </style>
</head>
<body>
  <header class="site-head"><div class="site-inner">
    <a class="brand" href="/"><span class="brand-mark">I</span><span>Inkwell</span></a>
    ${topNav(here)}
  </div></header>
  <main class="site-inner${options.wide ? " wide" : ""}">
    ${options.hideTitle ? "" : `<h1>${esc(title)}</h1>`}
    ${body}
  </main>
  <footer class="site-foot"><div class="site-inner">
    <span>${siteText("Inkwell · 开源自部署同步服务器", "Inkwell · open-source self-hosted sync")}</span>
    <span><a href="/notes">${siteText("示例笔记", "Demo notes")}</a><a href="/install">${siteText("安装插件", "Install")}</a><a href="/admin">${siteText("服务器管理", "Server admin")}</a><a href="https://github.com/fishmaple/inkwell-sync-server" target="_blank" rel="noopener">GitHub</a><a href="https://obsidian.md/" target="_blank" rel="noopener">Obsidian</a></span>
  </div></footer>
  <script>
    for (const input of document.querySelectorAll('input[name="code"]')) {
      input.addEventListener('input', () => {
        const upper = input.value.toUpperCase();
        if (input.value !== upper) input.value = upper;
      });
    }
    for (const link of document.querySelectorAll("[data-lang-switch]")) {
      const url = new URL(location.href);
      url.searchParams.set("lang", link.dataset.langSwitch);
      link.href = url.pathname + "?" + url.searchParams.toString();
    }
  </script>
</body>
</html>`;
}

function topNav(here: string): string {
  const item = (href: string, id: string, label: string) =>
    `<a href="${href}"${here === id ? ' class="is-here"' : ""}>${esc(label)}</a>`;
  const extra = (navStore.getStore() ?? []).map((link) => item(link.href, link.id, link.label)).join("");
  const lang = siteLang();
  const switchLang = `<span class="lang-switch"><a href="?lang=zh" data-lang-switch="zh"${lang === "zh" ? ' class="is-active"' : ""}>中文</a><span>/</span><a href="?lang=en" data-lang-switch="en"${lang === "en" ? ' class="is-active"' : ""}>EN</a></span>`;
  return `<nav class="topnav">${item("/", "home", siteText("首页", "Home"))}${item("/notes", "notes", siteText("示例笔记", "Demo notes"))}${item("/install", "install", siteText("安装插件", "Install"))}${item("/login", "login", siteText("登录", "Sign in"))}${item("/account", "account", siteText("同步情况", "Account"))}${item("/admin", "admin", siteText("管理", "Admin"))}${extra}<a href="https://github.com/fishmaple/inkwell-sync-server" target="_blank" rel="noopener">GitHub ↗</a>${switchLang}</nav>`;
}

export function loginPage(options: {
  oidc: boolean;
  devLogin: boolean;
  device: string;
  returnTo?: string;
  state?: string;
  vault?: string;
  error?: string;
}): string {
  const back = options.returnTo === "obsidian";
  const device = esc(options.device);
  const state = esc(options.state ?? "");
  const vault = esc(options.vault ?? "");
  const error = options.error ? `<p class="warn">${esc(options.error)}</p>` : "";
  const query = callbackQuery(options);
  const sso = options.oidc
    ? `<a class="button" href="/auth/oidc/start${query}">${siteText("使用 SSO 登录", "Sign in with SSO")}</a>`
    : "";
  const hidden = back
    ? `<input type="hidden" name="return" value="obsidian"><input type="hidden" name="state" value="${state}"><input type="hidden" name="vault" value="${vault}">`
    : `<input type="hidden" name="device" value="${device}">`;
  const dev = options.devLogin
    ? `<form method="post" action="/auth/dev/login">
        ${hidden}
        <div>
          <label for="username">${siteText("显示名", "Display name")}</label>
          <input id="username" name="username" autocomplete="username" minlength="2" maxlength="64" required>
        </div>
        <button type="submit">${siteText("进入", "Continue")}</button>
        <p class="muted">${siteText("这是未配置 SSO 时的本地登录，同一个显示名会得到同一个账户 ID。", "Local sign-in for servers without SSO. The same display name maps to the same account ID.")}</p>
      </form>`
    : "";
  const pairing = `<form method="post" action="/auth/pair">
        ${hidden}
        <div>
          <label for="code">${siteText("配对码", "Pairing code")}</label>
          <input id="code" name="code" autocomplete="one-time-code" required>
        </div>
        <div>
          <label for="secret">${siteText("登录密钥", "Login key")}</label>
          <input id="secret" name="secret" type="password" autocomplete="current-password" required>
        </div>
        <button type="submit">${siteText("登录", "Sign in")}</button>
      </form>`;
  const empty = "";
  const lead = back
    ? siteText("登录完成后会跳回 Obsidian，插件会自动填入账户。", "After sign-in you will return to Obsidian and the plugin will fill in the account.")
    : siteText("用配对码和登录密钥进入。", "Sign in with your pairing code and login key.");
  return layout(siteText("登录", "Sign in"), `
    <p>${lead}</p>
    <p class="muted">${siteText("在 Obsidian 里登录请回到插件，用配对码和登录密钥；这里的密码只用于网页管理。", "To sign in from Obsidian, go back to the plugin and use the pairing code and login key. The web form is only for account management.")}</p>
    ${error}
    <div class="card">${pairing}${sso ? "<div style='height:16px'></div>" : ""}${sso}${dev ? "<div style='height:16px'></div>" : ""}${dev}${empty}</div>
    <div class="row" style="margin-top:18px">
      <a class="button secondary" href="/">${siteText("回首页", "Back home")}</a>
      <a class="button secondary" href="/install">${siteText("先装插件", "Install first")}</a>
      <a class="button secondary" href="/account">${siteText("同步情况", "Sync status")}</a>
    </div>
  `, "login");
}

export function obsidianReturnPage(code: string, state: string, vault: string): string {
  const params = new URLSearchParams({ code, state });
  if (vault) params.set("vault", vault);
  const url = `obsidian://inkwell?${params.toString()}`;
  return layout(siteText("回到 Obsidian", "Return to Obsidian"), `
    <p>${siteText("登录完成，正在回到 Obsidian。", "Signed in. Returning to Obsidian.")}</p>
    <div class="card">
      <p>${siteText("如果浏览器没有自动跳转，点下面的按钮。", "If the browser did not redirect automatically, use the button below.")}</p>
      <p><a class="button" href="${esc(url)}">${siteText("返回 Obsidian", "Return to Obsidian")}</a></p>
      <p class="muted">${siteText("回到插件后，把当前库绑定到一个远端仓库，同步才会开始。", "Back in the plugin, bind this vault to a remote vault to start syncing.")}</p>
    </div>
    <div class="row" style="margin-top:18px">
      <a class="button secondary" href="/account">${siteText("查看同步情况", "View sync status")}</a>
      <a class="button secondary" href="/">${siteText("回首页", "Back home")}</a>
    </div>
    <script>location.replace(${JSON.stringify(url)});</script>
  `, "login");
}

function callbackQuery(options: { returnTo?: string; state?: string; vault?: string; device?: string }): string {
  const query = new URLSearchParams();
  if (options.returnTo === "obsidian" && options.state) {
    query.set("return", "obsidian");
    query.set("state", options.state);
    if (options.vault) query.set("vault", options.vault);
  } else if (options.device) {
    query.set("device", options.device);
  }
  const text = query.toString();
  return text ? `?${text}` : "";
}

export function accessPage(error?: string): string {
  const message = error ? `<p class="warn">${esc(error)}</p>` : "";
  return layout("访问口令", `
    <p>这台服务器设置了访问口令。它只用于打开页面和下发账户 ID，不能代替笔记密钥。</p>
    ${message}
    <form class="card" method="post" action="/access">
      <div>
        <label for="token">访问口令</label>
        <input id="token" name="token" type="password" required>
      </div>
      <button type="submit">进入</button>
    </form>
    <div class="row" style="margin-top:18px">
      <a class="button secondary" href="/">回首页</a>
      <a class="button secondary" href="/login">去登录</a>
    </div>
  `, "login");
}

function fileBreakdown(counts: FileCounts): string {
  const { folders, core, config } = counts;
  return siteText(
    `文件夹 ${folders} · 核心文件 ${core} · 配置文件 ${config}`,
    `Folders ${folders} · Core files ${core} · Config files ${config}`,
  );
}

export function accountPage(options: {
  displayName: string;
  accountId: string;
  loginCode: string;
  vaults: Array<{ id: string; name: string; files: number; bytes: number; lastSyncAt: number; encrypted?: boolean; counts?: FileCounts }>;
  recent: Array<{ vaultName: string; size: number; updatedAt: number; encoding: "e2ee" | "plain" }>;
  notice?: string;
  focusId?: string;
  mode: "central" | "single";
}): string {
  const notices: Record<string, string> = {
    "device-ok": "登录已完成。回到插件绑定远端仓库，就可以上传和下载。",
    "device-missing": "这次没能把账户送回插件。请在插件里再点一次「登录并获取」。",
  };
  const notice = options.notice && notices[options.notice] ? `<p class="warn">${esc(notices[options.notice])}</p>` : "";
  const lead = options.mode === "single"
    ? "这是单账户服务器，不用注册。在插件里登录并绑定仓库后即可同步。"
    : `${esc(options.displayName)}，登录只用来认出账户。密钥留在 Obsidian 里，用来加密和解密。`;
  const logout = options.mode === "central"
    ? `<form method="post" action="/auth/logout" id="logout-form"><button class="secondary" type="submit" id="logout-btn">退出</button></form>
      <script>
        document.getElementById("logout-form").addEventListener("submit", function () {
          var btn = document.getElementById("logout-btn");
          btn.disabled = true;
          btn.textContent = "正在退出…";
        });
      </script>`
    : "";
  const focused = options.vaults.find((vault) => vault.id === options.focusId);
  const focus = focused ? `<p class="warn">当前查看远端仓库「${esc(focused.name)}」。</p>` : "";
  const totalFiles = options.vaults.reduce((sum, vault) => sum + vault.files, 0);
  const totalBytes = options.vaults.reduce((sum, vault) => sum + vault.bytes, 0);
  const vaultRows = options.vaults.length === 0
    ? `<tr><td colspan="5">还没有上传。先到<a class="inline" href="/install">安装插件</a>，登录后绑定仓库，才会开始同步。</td></tr>`
    : options.vaults.map((vault) => `
      <tr${options.focusId && vault.id === options.focusId ? ` id="vault-${esc(vault.id)}"` : ""}>
        <td><a class="inline" href="/account/vault/${encodeURIComponent(vault.id)}">${esc(vault.name || "未命名")}</a></td>
        <td>${vault.files}${vault.counts ? `<div class="muted">${fileBreakdown(vault.counts)}</div>` : ""}</td>
        <td>${esc(formatBytes(vault.bytes))}</td>
        <td>${vault.encrypted ? "已加密" : "明文"}</td>
        <td>${esc(formatTime(vault.lastSyncAt))}</td>
      </tr>
    `).join("");
  const recentRows = options.recent.length === 0
    ? `<tr><td colspan="4">还没有上传记录。</td></tr>`
    : options.recent.map((item) => `
      <tr>
        <td>${esc(item.vaultName || "未命名")}</td>
        <td>${esc(formatBytes(item.size))}</td>
        <td>${item.encoding === "plain" ? "明文" : "加密"}</td>
        <td>${esc(formatTime(item.updatedAt))}</td>
      </tr>
    `).join("");
  return layout("你的账户", `
    <p>${lead}</p>
    ${notice}
    ${focus}
    <div class="card">
      <div class="muted">配对码</div>
      <div class="id" id="account-id">${esc(options.loginCode || options.accountId)}</div>
      <div class="row" style="margin-top:12px">
        <button type="button" id="copy-id">复制</button>
        ${logout}
      </div>
    </div>
    <div class="card">
      <h2 style="margin-top:0">上传情况</h2>
      <p>${options.vaults.length} 个库，${totalFiles} 个文件，共 ${esc(formatBytes(totalBytes))}。</p>
      <p class="muted">服务器只记录这个库是否加密，不保存密钥。未加密的库按明文存放。一旦某个库开启加密，就不能再改回明文。</p>
      <table>
        <thead><tr><th>库</th><th>文件总数及分类</th><th>大小</th><th>加密</th><th>最近上传</th></tr></thead>
        <tbody>${vaultRows}</tbody>
      </table>
      <h2>最近上传</h2>
      <table>
        <thead><tr><th>库</th><th>大小</th><th>形式</th><th>时间</th></tr></thead>
        <tbody>${recentRows}</tbody>
      </table>
    </div>
    <div class="card">
      <h2 style="margin-top:0">配对码</h2>
      <p>新建一个长期有效的配对码，并同时生成登录密钥。客户端用「配对码 + 登录密钥」登录这个账户；配对码可以重复使用。</p>
      <form method="post" action="/pair">
        <div class="row">
          <button type="submit">新建配对码</button>
          <a class="button secondary" href="/pair">查看说明</a>
        </div>
      </form>
    </div>
    <div class="card">
      <h2 style="margin-top:0">插件里怎么填</h2>
      <ol>
        <li>服务器类型选「自部署服务器」，Host 填自建服务器地址（必填，没有默认值）。</li>
        <li>登录密钥：由管理员在管理页生成并分发，长期有效。</li>
        <li>在上方新建配对码，在插件里点「用配对码登录」。</li>
        <li>把当前库绑定到一个远端仓库。没绑定时加密是关的。</li>
      </ol>
      <div class="row">
        <a class="button secondary" href="/">回首页</a>
        <a class="button secondary" href="/install">安装插件</a>
        <a class="button secondary" href="/login">登录页</a>
      </div>
    </div>
    <script>
      document.getElementById("copy-id").onclick = async () => {
        const value = document.getElementById("account-id").textContent.trim();
        try {
          await navigator.clipboard.writeText(value);
          document.getElementById("copy-id").textContent = "已复制";
        } catch (e) {
          document.getElementById("copy-id").textContent = "请手动复制";
        }
      };
    </script>
  `, "account");
}

export function vaultFilesPage(options: {
  vault: { id: string; name: string; files: number; bytes: number; lastSyncAt: number; encrypted: boolean };
  files: Array<{ fileId: string; path: string; size: number; updatedAt: number }>;
}, render: typeof layout = layout): string {
  const account = `<a class="button secondary" href="/account">${siteText("返回账户", "Back to account")}</a>`;
  const name = options.vault.name || siteText("未命名仓库", "Untitled vault");
  if (options.vault.encrypted) {
    return render(name, `
      <p class="lead">${siteText(
        "这个仓库启用了端到端加密。服务器只能统计文件数量，无法读取文件名或内容。",
        "This vault uses end-to-end encryption. The server can only count files; it cannot read file names or contents.",
      )}</p>
      <div class="card">
        <h2 style="margin-top:0">${siteText("已加密仓库", "Encrypted vault")}</h2>
        <p>${siteText(
          `${options.vault.files} 个文件，共 ${formatBytes(options.vault.bytes)}。`,
          `${options.vault.files} files, ${formatBytes(options.vault.bytes)} in total.`,
        )}</p>
        <p class="muted">${siteText(
          "文件名和正文都只以密文形式保存。请在 Obsidian 里用对应密钥查看。",
          "File names and bodies are stored only as ciphertext. Open them in Obsidian with the matching key.",
        )}</p>
        <div class="row">${account}</div>
      </div>
    `, "account");
  }
  const counts = countFiles(options.files.map(file => file.path));
  const rows = options.files.map((file) => `
      <tr data-file-row data-path="${esc(file.path.toLowerCase())}"${isConfigFile(file.path) ? " data-config hidden" : ""}>
        <td><a class="inline" href="/account/vault/${encodeURIComponent(options.vault.id)}/file/${encodeURIComponent(file.fileId)}">${esc(file.path)}</a></td>
        <td>${esc(formatBytes(file.size))}</td>
        <td>${esc(formatTime(file.updatedAt))}</td>
      </tr>
    `).join("");
  return render(name, `
    <p class="lead">${siteText(
      `明文仓库，共 ${options.vault.files} 个文件，${formatBytes(options.vault.bytes)}。`,
      `Plain vault with ${options.vault.files} files, ${formatBytes(options.vault.bytes)} in total.`,
    )}</p>
    ${options.files.length === options.vault.files ? `<p>${fileBreakdown(counts)}</p>` : ""}
    <div class="card">
      <div class="row" style="justify-content:space-between;align-items:flex-end">
        <div>
          <h2 style="margin:0">${siteText("文件列表", "Files")}</h2>
          <p class="muted" style="margin:4px 0 0">${siteText("点击文件名查看内容。", "Select a file to view its contents.")}</p>
        </div>
        ${account}
      </div>
      <style>
        .file-tools { margin: 20px 0 10px; gap: 14px; }
        #file-filter { flex: 1 1 230px; min-width: 0; }
        .file-toggle:not([hidden]) { display: flex; align-items: center; gap: 7px; cursor: pointer; margin: 0; color: var(--ink); }
        .file-toggle input { margin: 0; width: 17px; height: 17px; accent-color: var(--accent); }
        .file-table td:first-child { overflow-wrap: anywhere; }
        .file-table td:not(:first-child), .file-table th { white-space: nowrap; }
        .file-table td:not(:first-child) { width: 1%; font-size: 13px; color: var(--muted); }
        #file-empty { padding: 32px 10px; text-align: center; }
        @media(max-width: 620px) {
          .file-table thead { display: none; }
          .file-table tr:not([hidden]) { display: grid; grid-template-columns: auto 1fr; padding: 12px 0; border-bottom: 1px solid var(--line); }
          .file-table td { border: 0; padding: 3px 10px 3px 0; }
          .file-table td:first-child { grid-column: 1/-1; }
        }
      </style>
      <div class="row file-tools">
        <input id="file-filter" type="search" aria-label="${siteText("搜索文件", "Search files")}" placeholder="${siteText("搜索文件名或路径", "Search by name or path")}" autocomplete="off">
        <label class="file-toggle"${counts.config ? "" : " hidden"}><input id="show-config" type="checkbox" autocomplete="off">${siteText("显示配置文件", "Show config files")} (${counts.config})</label>
      </div>
      <div class="muted" role="status" id="file-count"></div>
      <table class="file-table">
        <thead><tr><th>${siteText("文件", "File")}</th><th>${siteText("大小", "Size")}</th><th>${siteText("更新时间", "Updated")}</th></tr></thead>
        <tbody id="file-rows">${rows}</tbody>
      </table>
      <div class="muted" id="file-empty" hidden></div>
    </div>
    <script>
      const filter = document.getElementById("file-filter");
      const toggle = document.getElementById("show-config");
      const rows = Array.from(document.querySelectorAll("[data-file-row]"));
      const empty = document.getElementById("file-empty");
      const counter = document.getElementById("file-count");
      function updateFiles() {
        const query = filter.value.trim().toLowerCase();
        let shown = 0, hiddenMatches = 0;
        for (const row of rows) {
          const matches = row.dataset.path.includes(query);
          const excluded = !toggle.checked && row.hasAttribute("data-config");
          if (matches && excluded) hiddenMatches++;
          const visible = matches && !excluded;
          if (visible) shown++;
          if (row.hidden === visible) row.hidden = !visible;
        }
        counter.textContent = "${siteText("显示 ", "Showing ")}" + shown + " / " + rows.length;
        empty.hidden = shown > 0;
        if (!shown) empty.textContent = !rows.length ? "${siteText("这个仓库还没有文件。", "This vault has no files yet.")}"
          : hiddenMatches ? "${siteText("仅有配置文件符合条件，勾选「显示配置文件」即可查看。", "Only config files match. Select Show config files to see them.")}"
          : "${siteText("没有匹配的文件，请换个关键词。", "No matching files. Try another search.")}";
      }
      filter.addEventListener("input", updateFiles);
      toggle.addEventListener("change", updateFiles);
      window.addEventListener("pageshow", updateFiles);
      updateFiles();
    </script>
  `, "account");
}

export function vaultFilePage(options: {
  vault: { id: string; name: string };
  file: { fileId: string; path: string; size: number; updatedAt: number };
  content:
    | { kind: "text"; text: string; truncated: boolean }
    | { kind: "image"; mime: string; base64: string }
    | { kind: "binary" };
}, render: typeof layout = layout): string {
  const back = `<a class="button secondary" href="/account/vault/${encodeURIComponent(options.vault.id)}">${siteText("返回文件列表", "Back to files")}</a>`;
  let body = "";
  if (options.content.kind === "text") {
    body = `<pre class="file-content">${esc(options.content.text)}</pre>`;
    if (options.content.truncated) {
      body += `<p class="warn">${siteText("文件较大，只显示前 1 MB。", "This file is large; only the first 1 MB is shown.")}</p>`;
    }
  } else if (options.content.kind === "image") {
    body = `<img class="file-image" src="data:${options.content.mime};base64,${options.content.base64}" alt="${esc(options.file.path)}">`;
  } else {
    body = `<div class="card"><p>${siteText("这是二进制文件，网页暂不预览内容。", "This is a binary file and cannot be previewed here.")}</p></div>`;
  }
  return render(options.file.path, `
    <p class="muted">${esc(options.vault.name)} · ${esc(formatBytes(options.file.size))} · ${esc(formatTime(options.file.updatedAt))}</p>
    <div class="row" style="margin-bottom:12px">${back}</div>
    ${body}
    <p class="muted">${siteText(
      "内容以服务器收到的原文展示。加密仓库不会出现这个页面。",
      "The content is shown exactly as stored on the server. Encrypted vaults never reach this page.",
    )}</p>
  `, "account");
}

export function pairPage(options: {
  origin: string;
  code?: string;
  secret?: string;
  accountId?: string;
  label?: string;
}): string {
  const shown = options.code
    ? `<div class="card">
        <div class="muted">配对码</div>
        <div class="code" id="pairing-code">${esc(options.code)}</div>
        <div class="muted" style="margin-top:12px">登录密钥</div>
        <div class="code" id="pairing-secret">${esc(options.secret ?? "")}</div>
        <p class="muted">账户 ${esc(options.accountId ?? "")}${options.label ? ` · ${esc(options.label)}` : ""} · 配对码长期有效，可重复使用</p>
        <p class="warn">登录密钥只显示这一次，请现在复制保存；重置密钥后旧密钥立即失效。</p>
        <div class="row">
          <button type="button" id="copy-code">复制配对码</button>
          <button type="button" id="copy-secret">复制登录密钥</button>
        </div>
      </div>`
    : `<div class="card">
        <p>还没有新建的配对码。先在<a class="inline" href="/admin">管理页</a>为账户新建一个。</p>
      </div>`;
  return layout("配对码", `
    <p>配对码是长期标识，登录密钥是绑定在它上面的长期密码。两者一起用来登录 Obsidian，不需要网页密码。</p>
    ${shown}
    <div class="card">
      <h2 style="margin-top:0">怎么生成</h2>
      <ol>
        <li>管理员打开<a class="inline" href="/admin">管理页</a>，在对应账户上点「新建配对码」。</li>
        <li>新建成功后本页会显示配对码和登录密钥；登录密钥只显示一次，请立即复制。</li>
        <li>配对码和登录密钥都可以自定义，留空则由服务器随机生成。</li>
        <li>重置密钥会让旧密钥立即失效，需要把新密钥重新发给客户端。</li>
      </ol>
      <p class="muted">配对码可以重复使用，不会过期；删除配对码后，客户端无法再用它登录。</p>
    </div>
    <div class="card">
      <h2 style="margin-top:0">在插件里填写</h2>
      <ol>
        <li>服务器类型选「自部署服务器」。</li>
        <li>服务器地址：<span class="id">${esc(options.origin)}</span></li>
        <li>配对码：上面的 4×4 码，输入时会自动转成大写。</li>
        <li>登录密钥：上面显示的那一串，长期有效，不会过期。</li>
        <li>点「用配对码登录」。成功后按原来的流程绑定仓库。</li>
      </ol>
    </div>
    <script>
      const copyText = async (id, button) => {
        const value = document.getElementById(id).textContent.trim();
        if (!value) return;
        try {
          await navigator.clipboard.writeText(value);
          button.textContent = "已复制";
        } catch (error) {
          button.textContent = "请手动复制";
        }
      };
      const codeButton = document.getElementById("copy-code");
      if (codeButton) codeButton.onclick = () => copyText("pairing-code", codeButton);
      const secretButton = document.getElementById("copy-secret");
      if (secretButton) secretButton.onclick = () => copyText("pairing-secret", secretButton);
    </script>
  `, "pair");
}

export function homePage(options: { loggedIn: boolean }): string {
  const next = options.loggedIn
    ? `<a class="button ghost" href="/account">查看同步情况</a>`
    : `<a class="button ghost" href="/login">登录</a>`;
  return layout("自己的笔记，自己的服务器", `
    <p class="lead">Inkwell 把 Obsidian 库同步到你自己的服务器；端到端加密按库开启，密钥只留在本机。</p>
    <div class="hero-actions">
      <a class="button" href="/install">安装插件</a>
      <a class="button secondary" href="/admin">服务器管理</a>
      ${next}
    </div>
    <div class="feature-grid">
      <div class="card feature">
        <div class="eyebrow">E2EE</div>
        <h3>端到端加密</h3>
        <p>密钥只留在客户端，服务器只保存密文和版本。</p>
      </div>
      <div class="card feature">
        <div class="eyebrow">Versioned</div>
        <h3>按文件版本历史</h3>
        <p>checkpoint 与 delta 结合，按需保留和恢复。</p>
      </div>
      <div class="card feature">
        <div class="eyebrow">Self hosted</div>
        <h3>自己的服务器</h3>
        <p>SQLite / PostgreSQL / MySQL，本地文件或对象存储。</p>
      </div>
      <div class="card feature">
        <div class="eyebrow">Obsidian</div>
        <h3>原生插件</h3>
        <p>在 Obsidian 里登录、绑定库、自动同步和冲突处理。</p>
      </div>
    </div>
    <div class="card">
      <h2 style="margin-top:0">三步开始</h2>
      <ol class="steps">
        <li>还没有 Obsidian 的话，先去 <a class="inline" href="https://obsidian.md/" target="_blank" rel="noopener">Obsidian 官网</a>下载，并打开一个库。</li>
        <li>到 <a class="inline" href="/install">安装插件</a>，复制命令运行，然后重启 Obsidian。</li>
        <li>管理员在 <a class="inline" href="/admin">管理页</a>新建配对码和登录密钥；在插件里选「开源版本」，填服务器地址、配对码和登录密钥登录。</li>
      </ol>
    </div>
    <p class="muted">第一次启动时服务器会生成管理密钥并打印在日志里，保存在数据目录的 admin.key；也可以用 ADMIN_KEY 环境变量固定。</p>
  `, "home");
}

export function installPage(origin: string): string {
  const base = origin.replace(/\/$/, "");
  return layout(siteText("安装插件", "Install plugin"), `
    <p class="lead">${siteText("先用 Obsidian 打开一个库，再复制下面的一行命令到终端运行。装好后重启 Obsidian。", "Open a vault in Obsidian first, then run one of the commands below in a terminal. Restart Obsidian when it finishes.")}</p>
    <div class="feature-grid">
      <div class="card feature">
        <div class="eyebrow">Windows</div>
        <pre class="command">irm ${esc(base)}/install.ps1 | iex</pre>
      </div>
      <div class="card feature">
        <div class="eyebrow">macOS / Linux</div>
        <pre class="command">curl -fsSL ${esc(base)}/install.sh | bash</pre>
      </div>
    </div>
    <div class="card">
      <h2 style="margin-top:0">${siteText("安装说明", "Installation notes")}</h2>
      <p class="muted">${siteText("命令会把插件放进这台电脑上已经打开过的库。新库如果还在限制模式，关掉一次限制模式就会出现。安装包按版本下载，并核对 SHA256。校验失败时不会写入任何库。", "The command installs the plugin into vaults that have already been opened on this computer. If a new vault is still in Restricted mode, turn that mode off once and the plugin will appear. Downloads are versioned and checked against SHA256 before anything is written.")}</p>
      <details>
        <summary>${siteText("macOS 安装失败排查", "macOS installation troubleshooting")}</summary>
        <p class="muted">${siteText("macOS 上如果以前用 python.org 的 Python 安装失败，并提示 CERTIFICATE_VERIFY_FAILED，现在的命令优先使用系统自带的 curl，不再用 Python 下载。没有 curl 时才会退回 Python；那时请先运行 “/Applications/Python 3.x/Install Certificates.command”，或安装 curl。也可以加 <code>--vault 库路径</code>，只装进指定的库。", "If a previous install using python.org Python failed with CERTIFICATE_VERIFY_FAILED, the current command prefers the system curl and no longer uses Python for downloads. It only falls back to Python when curl is missing; in that case run \"/Applications/Python 3.x/Install Certificates.command\" first, or install curl. You can also pass <code>--vault PATH</code> to target one vault.")}</p>
      </details>
      <div class="row" style="margin-top:16px">
        <a class="button secondary" href="/">${siteText("回首页", "Back home")}</a>
        <a class="button" href="/login">${siteText("装好了，去登录", "Installed — sign in")}</a>
        <a class="button secondary" href="/account">${siteText("查看同步情况", "View sync status")}</a>
      </div>
    </div>
  `, "install");
}

export function installPs1(origin: string): string {
  const base = origin.replace(/\/$/, "");
  return `$ErrorActionPreference = "Stop"
$origin = "${base}"
function Save-Bytes([string]$url, [string]$dest) {
  $last = $null
  for ($try = 1; $try -le 3; $try++) {
    try {
      Invoke-WebRequest -Uri $url -OutFile $dest -UseBasicParsing -TimeoutSec 120
      return
    } catch {
      $last = $_
      Start-Sleep -Seconds ([Math]::Min(8, [Math]::Pow(2, $try)))
    }
  }
  throw $last
}
$version = if ($env:INKWELL_VERSION) { $env:INKWELL_VERSION.Trim() } else { (Invoke-WebRequest -Uri "$origin/plugin/inkwell/latest" -UseBasicParsing -TimeoutSec 30).Content.Trim() }
if (-not $version) { throw "Could not read the plugin version" }
$base = "$origin/plugin/inkwell/$version"
$tmp = Join-Path $env:TEMP ("inkwell-" + [guid]::NewGuid().ToString("n"))
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
try {
  $names = @("manifest.json", "main.js", "styles.css")
  foreach ($name in $names) { Save-Bytes "$base/$name" (Join-Path $tmp $name) }
  $sumsPath = Join-Path $tmp "SHA256SUMS"
  Save-Bytes "$base/SHA256SUMS" $sumsPath
  $expected = @{}
  foreach ($line in ((Get-Content -LiteralPath $sumsPath -Raw) -split "\`n")) {
    if (-not $line.Trim()) { continue }
    $parts = $line.Trim() -split '\\s+', 2
    $expected[$parts[1].Trim().TrimStart('*')] = $parts[0].ToLower()
  }
  foreach ($name in $names) {
    $actual = (Get-FileHash (Join-Path $tmp $name) -Algorithm SHA256).Hash.ToLower()
    if ($actual -ne $expected[$name]) { throw "Checksum failed: $name" }
  }
  $cfgPath = Join-Path $env:APPDATA "obsidian\\obsidian.json"
  if (-not (Test-Path -LiteralPath $cfgPath)) { throw "Open Obsidian once, then run this command again." }
  $cfg = Get-Content -LiteralPath $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json
  if (-not $cfg.vaults) { throw "No Obsidian vaults found." }
  $n = 0
  foreach ($vault in $cfg.vaults.PSObject.Properties) {
    $root = [string]$vault.Value.path
    if (-not $root -or -not (Test-Path -LiteralPath $root)) { continue }
    $dest = Join-Path $root ".obsidian\\plugins\\inkwell"
    New-Item -ItemType Directory -Force -Path $dest | Out-Null
    foreach ($name in $names) { Copy-Item -LiteralPath (Join-Path $tmp $name) -Destination (Join-Path $dest $name) -Force }
    $listPath = Join-Path $root ".obsidian\\community-plugins.json"
    $list = New-Object System.Collections.Generic.List[string]
    if (Test-Path -LiteralPath $listPath) {
      $parsed = Get-Content -LiteralPath $listPath -Raw -Encoding UTF8 | ConvertFrom-Json
      foreach ($item in @($parsed)) { if ($item) { [void]$list.Add([string]$item) } }
    }
    if (-not $list.Contains("inkwell")) { [void]$list.Add("inkwell") }
    $json = '[' + (($list | ForEach-Object { '"' + ($_ -replace '\\\\','\\\\' -replace '"','\\"') + '"' }) -join ',') + ']'
    [System.IO.File]::WriteAllText($listPath, $json, (New-Object System.Text.UTF8Encoding $false))
    Write-Output "Installed to $root"
    $n++
  }
  if ($n -eq 0) { throw "No usable vault directory found." }
  Write-Output "Done. Restart Obsidian. If a new vault is in restricted mode, turn restricted mode off once."
} finally {
  if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force }
}
`;
}

export function installSh(origin: string): string {
  const base = origin.replace(/\/$/, "");
  return `#!/bin/sh
set -eu
origin='${base}'
plugin_id='inkwell'
vault_arg=''
while [ \$# -gt 0 ]; do
  case "\$1" in
    --vault)
      vault_arg="\$2"
      shift 2
      ;;
    *)
      echo "Unknown argument: \$1" >&2
      exit 1
      ;;
  esac
done
die() { echo "\$1" >&2; exit 1; }
fetch() {
  url="\$1"
  dest="\$2"
  if command -v curl >/dev/null 2>&1; then
    curl --retry 3 --retry-all-errors --connect-timeout 15 --max-time 120 -fsSL "\$url" -o "\$dest"
    return
  fi
  if command -v wget >/dev/null 2>&1; then
    wget -q -O "\$dest" --timeout=120 --tries=3 "\$url"
    return
  fi
  py=''
  if command -v python3 >/dev/null 2>&1; then py=python3
  elif command -v python >/dev/null 2>&1; then py=python
  else
    die "curl is required. Python cannot download files without curl either."
  fi
  "\$py" - "\$url" "\$dest" <<'PY'
import ssl, sys, urllib.request
url, dest = sys.argv[1], sys.argv[2]
try:
    import certifi
    ctx = ssl.create_default_context(cafile=certifi.where())
except ImportError:
    ctx = ssl.create_default_context()
try:
    with urllib.request.urlopen(url, context=ctx, timeout=30) as resp:
        data = resp.read()
except ssl.SSLCertVerificationError:
    sys.exit('Certificate verification failed. For python.org Python on macOS, run "/Applications/Python 3.x/Install Certificates.command", or install curl.')
open(dest, "wb").write(data)
PY
}
version="\${INKWELL_VERSION:-}"
if [ -z "\$version" ]; then
  version_file=\$(mktemp)
  fetch "\$origin/plugin/\$plugin_id/latest" "\$version_file" || die "Could not read the plugin version"
  version=\$(tr -d '[:space:]' < "\$version_file")
  rm -f "\$version_file"
fi
[ -n "\$version" ] || die "Could not read the plugin version"
tmp=\$(mktemp -d)
trap 'rm -rf "\$tmp"' EXIT
base="\$origin/plugin/\$plugin_id/\$version"
for name in manifest.json main.js styles.css SHA256SUMS; do
  fetch "\$base/\$name" "\$tmp/\$name" || die "Could not download \$name"
done
( cd "\$tmp" && { command -v sha256sum >/dev/null 2>&1 && sha256sum -c SHA256SUMS || shasum -a 256 -c SHA256SUMS; } ) || die "Checksum failed"
py=''
if command -v python3 >/dev/null 2>&1; then py=python3
elif command -v python >/dev/null 2>&1; then py=python
elif [ -n "\$vault_arg" ]; then
  dest="\$vault_arg/.obsidian/plugins/\$plugin_id"
  mkdir -p "\$dest"
  cp "\$tmp/manifest.json" "\$tmp/main.js" "\$tmp/styles.css" "\$dest/"
  list="\$vault_arg/.obsidian/community-plugins.json"
  if [ ! -f "\$list" ]; then
    printf '%s\\n' '["inkwell"]' > "\$list"
  elif ! grep -q '"inkwell"' "\$list"; then
    die "Copied the plugin, but python3 is missing, so community-plugins.json was not updated. Add inkwell manually."
  fi
  echo "Installed to \$vault_arg"
  echo "Done. Restart Obsidian. If a new vault is in restricted mode, turn restricted mode off once."
  exit 0
else
  die "python3 is required to read Obsidian's vault list. Or run: bash install.sh --vault /path/to/vault"
fi
INKWELL_VAULT="\$vault_arg" INKWELL_SRC="\$tmp" exec "\$py" - <<'PY'
import json, os, sys
from pathlib import Path

src = Path(os.environ["INKWELL_SRC"])
only = os.environ.get("INKWELL_VAULT") or ""
home = Path.home()
names = ("manifest.json", "main.js", "styles.css")

def config_path():
    if sys.platform == "darwin":
        candidates = [home / "Library" / "Application Support" / "obsidian" / "obsidian.json"]
    elif os.name == "nt":
        candidates = [Path(os.environ.get("APPDATA", "")) / "obsidian" / "obsidian.json"]
    else:
        xdg = os.environ.get("XDG_CONFIG_HOME")
        candidates = [
            (Path(xdg) if xdg else home / ".config") / "obsidian" / "obsidian.json",
            home / ".var" / "app" / "md.obsidian.Obsidian" / "config" / "obsidian" / "obsidian.json",
            home / "snap" / "obsidian" / "current" / ".config" / "obsidian" / "obsidian.json",
        ]
    for path in candidates:
        if path.is_file():
            return path
    return None

def install(root: Path) -> bool:
    if not root.is_dir():
        return False
    dest = root / ".obsidian" / "plugins" / "inkwell"
    dest.mkdir(parents=True, exist_ok=True)
    for name in names:
        (dest / name).write_bytes((src / name).read_bytes())
    list_path = root / ".obsidian" / "community-plugins.json"
    plugins = []
    if list_path.exists():
        parsed = json.loads(list_path.read_text(encoding="utf-8"))
        if isinstance(parsed, list):
            plugins = [item for item in parsed if isinstance(item, str)]
    if "inkwell" not in plugins:
        plugins.append("inkwell")
    list_path.write_text(json.dumps(plugins, ensure_ascii=False, indent=2) + "\\n", encoding="utf-8")
    print(f"Installed to {root}")
    return True

count = 0
if only:
    if install(Path(only)):
        count = 1
else:
    config = config_path()
    if config is None:
        raise SystemExit("Open Obsidian once, then run this command again. Or pass --vault /path/to/vault.")
    vaults = json.loads(config.read_text(encoding="utf-8")).get("vaults") or {}
    for vault in vaults.values():
        if install(Path(str(vault.get("path") or ""))):
            count += 1
if count == 0:
    raise SystemExit("No usable vault directory found.")
print("Done. Restart Obsidian. If a new vault is in restricted mode, turn restricted mode off once.")
PY
`;
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value < 1024) return `${Math.max(0, Math.round(value))} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

function formatTime(value: number): string {
  if (!value) return "—";
  const date = new Date(value);
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function messagePage(title: string, message: string): string {
  return layout(title, `
    <div class="card">
      <p>${esc(message)}</p>
      <div class="row">
        <a class="button secondary" href="/">回首页</a>
        <a class="button secondary" href="/login">去登录</a>
        <a class="button secondary" href="/account">同步情况</a>
      </div>
    </div>
  `);
}

export function adminPage(options: {
  locked?: boolean;
  badKey?: boolean;
  notice?: string;
  pairings: Array<{
    code: string;
    label: string;
    createdAt: number;
    lastUsedAt: number;
  }>;
}): string {
  if (options.locked) {
    return layout("管理登录", `
      <div class="card">
        <p>管理密钥在服务器第一次启动时生成，打印在启动日志里，并保存在数据目录的 <code>admin.key</code>；也可以用 <code>ADMIN_KEY</code> 环境变量固定。</p>
        <form method="post" action="/admin/login">
          <label for="key">管理密钥</label>
          <input id="key" name="key" type="password" required>
          <button type="submit">进入</button>
        </form>
        ${options.badKey ? `<p class="warn">密钥不对</p>` : ""}
      </div>
    `, "admin");
  }
  const pairingRows = options.pairings.map((pairing) => `<tr>
    <td class="id">${esc(pairing.code)}</td>
    <td>${esc(pairing.label || "—")}</td>
    <td>${esc(formatTime(pairing.createdAt))}</td>
    <td>${pairing.lastUsedAt ? esc(formatTime(pairing.lastUsedAt)) : "未使用"}</td>
    <td>
      <form method="post" action="/admin/pairing/reset">
        <input type="hidden" name="code" value="${esc(pairing.code)}">
        <button type="submit">重置密钥</button>
      </form>
      <form method="post" action="/admin/pairing/delete" style="margin-top:8px">
        <input type="hidden" name="code" value="${esc(pairing.code)}">
        <button type="submit">删除</button>
      </form>
    </td>
  </tr>`).join("");
  return layout("服务器管理", `
    <p>管理密钥在第一次启动时生成，保存在数据目录的 <code>admin.key</code>，也可以用 <code>ADMIN_KEY</code> 环境变量固定。</p>
    ${options.notice ? `<p>${esc(options.notice)}</p>` : ""}
    <div class="card">
      <h2 style="margin-top:0">新建配对码</h2>
      <p>一个配对码就是一个账户。新建时会同时生成登录密钥，密钥只显示一次。客户端用「服务器地址 + 配对码 + 登录密钥」登录。</p>
      <form method="post" action="/pair">
        <label for="code">${siteText("配对码", "Pairing code")}</label>
        <input id="code" name="code" placeholder="留空随机，支持 -、英文、中文和数字，4 到 32 位">
        <label for="secret">${siteText("登录密钥", "Login key")}</label>
        <input id="secret" name="secret" placeholder="留空随机，至少 16 位">
        <label for="label">备注</label>
        <input id="label" name="label" placeholder="可空">
        <button type="submit">新建配对码</button>
      </form>
    </div>
    <div class="card">
      <h2 style="margin-top:0">已有配对码</h2>
      <p>重置密钥会让旧密钥立即失效；删除会同时删除该配对码对应的账户和同步数据。</p>
      <table>
        <tr><th>配对码</th><th>备注</th><th>创建</th><th>最近使用</th><th></th></tr>
        ${pairingRows || "<tr><td colspan='5'>还没有配对码</td></tr>"}
      </table>
    </div>
  `, "admin");
}
