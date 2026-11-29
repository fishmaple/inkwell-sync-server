export interface DemoNote {
  slug: string;
  title: string;
  excerpt: string;
  date: string;
  read: string;
  tags: string[];
  html: string;
}

export const DEMO_NOTES: DemoNote[] = [
  {
    slug: "welcome",
    title: "欢迎使用 Inkwell：自己的笔记，自己的服务器",
    excerpt: "从 Obsidian 到你的服务器，中间不需要经过任何第三方。Inkwell 把同步、加密和版本历史都留在你自己的机器上。",
    date: "2026-11-28",
    read: "4 分钟",
    tags: ["入门", "Self-hosted"],
    html: `
      <p class="ink-callout"><strong>这是一篇内置示例笔记。</strong> 官网不会读取或展示服务器上的真实笔记，下面所有内容仅用于演示阅读体验。</p>
      <h2>为什么把同步握在自己手里</h2>
      <p>笔记里往往有还没成形的研究、项目记录和私人想法。把它们放进一个自己无法检查、无法迁移、无法确定加密边界的服务里，长期看并不安心。</p>
      <p>Inkwell 的选择很直接：服务器由你部署，数据目录由你掌控，插件只负责把 Obsidian 的改动可靠地送过去。</p>
      <h2>它由三部分组成</h2>
      <ul>
        <li><strong>Obsidian 插件</strong>：扫描库、比较版本、上传改动、处理冲突。</li>
        <li><strong>同步服务器</strong>：保存密文、版本、变更日志和存储元数据。</li>
        <li><strong>你选择的存储</strong>：SQLite、PostgreSQL、MySQL，或 R2 / 七牛等对象存储。</li>
      </ul>
      <blockquote>服务器只记录“这个库是否加密”，不保存解密密钥。端到端加密开启后，服务器看到的始终是密文。</blockquote>
      <h2>从哪里开始</h2>
      <p>先安装插件，再让管理员创建一个配对码和登录密钥。回到 Obsidian，选择「开源版本」，填入服务器地址、配对码和登录密钥，然后绑定一个远端仓库。</p>
      <p>第一次同步完成后，后续的自动同步会比较每个文件的 <code>contentMac</code> 和 <code>rev</code>，只传输真正发生变化的内容。</p>
    `,
  },
  {
    slug: "e2ee-boundary",
    title: "端到端加密：服务器到底能看到什么",
    excerpt: "路径、正文和版本都会被加密。服务器知道“有一个文件变了”，但不知道它写的是什么。",
    date: "2026-11-27",
    read: "5 分钟",
    tags: ["安全", "E2EE"],
    html: `
      <h2>密钥不离开设备</h2>
      <p>开启端到端加密后，Obsidian 插件在本地派生内容密钥，并用它加密正文和路径。服务器收到的请求里只有密文、密文的指纹，以及必要的版本元数据。</p>
      <p>登录密钥只用于认证。它和笔记加密密钥是两件事：管理员可以重置登录密钥，但无法替你解密笔记。</p>
      <h2>加密后的请求长什么样</h2>
      <pre><code>{
  "pathCipher": { "v": 1, "iv": "...", "ct": "..." },
  "contentCipher": { "v": 1, "iv": "...", "ct": "..." },
  "contentMac": "8f2d...",
  "size": 18240,
  "rev": 17
}</code></pre>
      <p>服务器能做的事只有：保存密文、按文件 ID 去重、维护版本链、在设备之间转发下载地址。</p>
      <h2>明文模式仍然有用</h2>
      <p>如果你更在意恢复便利，而不是零知识，也可以使用明文库。插件和服务器会明确标记这个库的加密状态，且一个库一旦开启加密，就不会再退回明文。</p>
      <blockquote>安全不是“开了某个开关”就结束。真正重要的是知道哪些内容在服务器上、哪些只在本机。</blockquote>
    `,
  },
  {
    slug: "first-sync",
    title: "第一次同步：从绑定到首个版本",
    excerpt: "一份可照着做的检查清单，覆盖登录、绑定、首次上传和插件安装位置。",
    date: "2026-11-26",
    read: "3 分钟",
    tags: ["同步", "Checklist"],
    html: `
      <h2>1. 安装并重启</h2>
      <p>把 Inkwell 放进当前库的 <code>.obsidian/plugins/inkwell/</code>，然后在 Obsidian 的第三方插件里启用。也可以用官网提供的一行安装命令。</p>
      <h2>2. 用配对码登录</h2>
      <p>服务器类型选择「开源版本」，服务器地址填你自己的域名。配对码是长期身份，登录密钥只在登录时使用。</p>
      <h2>3. 绑定远端仓库</h2>
      <p>插件会按库名建议一个远端仓库；同名会默认选中。绑定之后，同步方向、冲突策略和加密开关才有明确的作用范围。</p>
      <h2>4. 检查第一次结果</h2>
      <ul>
        <li>状态栏应该从「待同步」逐渐变成「已同步」。</li>
        <li>服务器账户页的库列表会出现这个库。</li>
        <li>随机挑一篇笔记，在另一台设备上拉取，确认正文和路径都正确。</li>
      </ul>
      <p class="ink-callout">第一次同步最容易忽略的是排除规则和扩展名选择。先在设置里确认哪些文件应该参与同步，再观察传输数量。</p>
    `,
  },
  {
    slug: "history-and-conflicts",
    title: "版本历史与冲突：不会悄悄覆盖",
    excerpt: "checkpoint 和 delta 如何组合，冲突为什么会被停下来，而不是按修改时间猜一个答案。",
    date: "2026-11-25",
    read: "4 分钟",
    tags: ["版本", "冲突"],
    html: `
      <h2>每次上传都有版本</h2>
      <p>服务器为每个文件维护一条修订链。普通修改以 delta 保存，按策略定期折叠成 checkpoint；较大的 checkpoint 才进入对象存储。</p>
      <p>历史保留数量默认是 100 个自动版本，可以按文件调整，也可以随时恢复某个旧版本。</p>
      <h2>冲突不是错误</h2>
      <p>当本地和远端都相对上次同步基线发生了变化，同步不会用修改时间直接挑一边。默认策略会保留冲突副本，让你自己决定。</p>
      <ul>
        <li><strong>ask</strong>：打开冲突面板，逐项选择。</li>
        <li><strong>snapshot</strong>：保留双方内容，生成冲突副本。</li>
        <li><strong>overwrite</strong>：明确采用其中一边。</li>
      </ul>
      <h2>推送与拉取分开</h2>
      <p>只推送模式下，自动同步只上传本地改动；远端变化会显示在状态栏的待拉取计数里，等你主动拉取。这样在移动设备或不稳定网络里更容易控制。</p>
    `,
  },
  {
    slug: "config-sync",
    title: "把 Obsidian 配置也带上",
    excerpt: "主题、快捷键、第三方插件和 CSS 片段都可以同步；敏感项默认关闭或单独控制。",
    date: "2026-11-24",
    read: "3 分钟",
    tags: ["配置", "插件"],
    html: `
      <h2>配置目录不在 Vault.getFiles() 里</h2>
      <p>Obsidian 的 <code>.obsidian/</code> 是隐藏目录。插件通过 adapter 单独扫描，只同步你选中的配置项，不会把缓存和临时文件一起带上。</p>
      <table class="ink-mini-table">
        <tr><th>分类</th><th>内容</th><th>默认</th></tr>
        <tr><td>应用与外观</td><td>app.json、appearance.json</td><td>开启</td></tr>
        <tr><td>插件开关</td><td>core-plugins.json、community-plugins.json</td><td>开启</td></tr>
        <tr><td>主题与片段</td><td>themes/、snippets/ 下的 CSS</td><td>开启</td></tr>
        <tr><td>第三方插件</td><td>其他插件的代码、manifest、样式和 data</td><td>开启</td></tr>
      </table>
      <h2>小文件进数据库</h2>
      <p>应用配置很小，会作为内联对象写入服务器数据库；第三方插件代码走普通对象存储，避免把大量脚本塞进 SQLite。</p>
      <blockquote>Inkwell 自己的插件目录不会被同步，登录令牌和本库密钥始终留在当前设备。</blockquote>
    `,
  },
  {
    slug: "deploy-checklist",
    title: "自部署清单：从零到可用的同步服务",
    excerpt: "一台小服务器、一个域名、一份环境变量，加上可选的 R2 存储，就能跑起来。",
    date: "2026-11-23",
    read: "6 分钟",
    tags: ["部署", "运维"],
    html: `
      <h2>最小可用配置</h2>
      <p>先把 Node.js 服务和反向代理跑起来，再决定数据放在本地磁盘、数据库还是对象存储。SQLite 足够支撑个人使用。</p>
      <pre><code>PORT=8791
DATA_DIR=/var/lib/inkwell
SERVER_MODE=central
REQUIRE_ENCRYPTION=false
STORAGE=database</code></pre>
      <h2>推荐检查项</h2>
      <ul>
        <li>HTTPS：插件的下载和上传都通过反向代理。</li>
        <li>备份：至少备份数据目录和数据库，确认恢复流程。</li>
        <li>管理员密钥：保存在 <code>admin.key</code>，不要提交进仓库。</li>
        <li>对象存储：开启 R2 时留意 <code>BLOB_INLINE_MAX_BYTES</code> 和清理任务。</li>
      </ul>
      <h2>上线后做什么</h2>
      <p>创建配对码，安装插件，先在一个小库上验证上传、下载和删除。确认无误后，再给主库打开自动同步和版本保留。</p>
      <p class="ink-callout">如果你愿意，把服务器地址、存储类型和备份方式写进自己的运维笔记。下次迁移时，这些信息比“它现在能跑”更重要。</p>
    `,
  },
];

export function findDemoNote(slug: string): DemoNote | undefined {
  return DEMO_NOTES.find((note) => note.slug === slug);
}

type DemoTranslation = Pick<DemoNote, "title" | "excerpt" | "read" | "tags" | "html">;

const ENGLISH_NOTES: Record<string, DemoTranslation> = {
  welcome: {
    title: "Welcome to Inkwell: your notes, your server",
    excerpt: "From Obsidian to your own machine, with no third-party cloud in between. Inkwell keeps sync, encryption, and version history under your control.",
    read: "4 min",
    tags: ["Getting started", "Self-hosted"],
    html: `
      <p class="ink-callout"><strong>This is a built-in demo note.</strong> The public site never reads or displays real notes from the server. Everything below exists to demonstrate the reading experience.</p>
      <h2>Why keep sync in-house</h2>
      <p>Notes often contain half-formed research, project logs, and private thoughts. Putting them into a service you cannot inspect, migrate, or reason about is a long-term risk.</p>
      <p>Inkwell takes a direct approach: you deploy the server, you own the data directory, and the plugin only moves Obsidian changes to it.</p>
      <h2>Three pieces</h2>
      <ul>
        <li><strong>Obsidian plugin</strong>: scans the vault, compares revisions, uploads changes, and handles conflicts.</li>
        <li><strong>Sync server</strong>: stores ciphertext, versions, change logs, and storage metadata.</li>
        <li><strong>Your storage</strong>: SQLite, PostgreSQL, MySQL, or object storage such as R2 and Qiniu.</li>
      </ul>
      <blockquote>The server records whether a vault is encrypted, but never stores the decryption key. With end-to-end encryption enabled, it only ever sees ciphertext.</blockquote>
      <h2>Where to start</h2>
      <p>Install the plugin, then ask the administrator for a pairing code and login key. In Obsidian, choose the open-source server, enter the address, pairing code, and key, then bind a remote vault.</p>
      <p>After the first sync, each pass compares the file's <code>contentMac</code> and <code>rev</code>, so only actual changes travel over the network.</p>
    `,
  },
  "e2ee-boundary": {
    title: "End-to-end encryption: what can the server actually see?",
    excerpt: "Paths, bodies, and versions are encrypted. The server knows a file changed, but not what it says.",
    read: "5 min",
    tags: ["Security", "E2EE"],
    html: `
      <h2>The key never leaves the device</h2>
      <p>With end-to-end encryption on, the Obsidian plugin derives the content key locally and encrypts both the body and the path. The server receives ciphertext, fingerprints, and the metadata required for versioning.</p>
      <p>The login key is only for authentication. It is not the note encryption key: an administrator can reset the login key, but cannot decrypt your notes.</p>
      <h2>What an encrypted request looks like</h2>
      <pre><code>{
  "pathCipher": { "v": 1, "iv": "...", "ct": "..." },
  "contentCipher": { "v": 1, "iv": "...", "ct": "..." },
  "contentMac": "8f2d...",
  "size": 18240,
  "rev": 17
}</code></pre>
      <p>The server can store ciphertext, deduplicate by file ID, maintain revision chains, and hand download URLs back to devices. It cannot read the note.</p>
      <h2>Plain vaults still have a place</h2>
      <p>If recovery convenience matters more than zero knowledge, you can use a plaintext vault. The plugin and server mark the encryption state explicitly, and an encrypted vault never falls back to plaintext.</p>
      <blockquote>Security is not over when a switch is flipped. What matters is knowing exactly what lives on the server and what stays on your machine.</blockquote>
    `,
  },
  "first-sync": {
    title: "Your first sync: from binding to the first revision",
    excerpt: "A practical checklist for sign-in, binding, the first upload, and where the plugin needs to live.",
    read: "3 min",
    tags: ["Sync", "Checklist"],
    html: `
      <h2>1. Install and restart</h2>
      <p>Place Inkwell Sync in <code>.obsidian/plugins/inkwell/</code>, then enable it under Community plugins. The site also provides a one-line installer.</p>
      <h2>2. Sign in with a pairing code</h2>
      <p>Choose the open-source server, then enter your own domain. The pairing code is the long-lived identity; the login key is only used during sign-in.</p>
      <h2>3. Bind a remote vault</h2>
      <p>The plugin suggests a remote vault based on the local name and selects a matching one by default. After binding, sync direction, conflict policy, and encryption have a clear scope.</p>
      <h2>4. Check the first result</h2>
      <ul>
        <li>The status bar should move from pending to synced.</li>
        <li>The server account page should list this vault.</li>
        <li>Open a note on another device and confirm both path and body arrived correctly.</li>
      </ul>
      <p class="ink-callout">The most common first-sync mistake is ignoring exclusions and extension selection. Check which files should participate before watching the transfer count.</p>
    `,
  },
  "history-and-conflicts": {
    title: "History and conflicts: no silent overwrites",
    excerpt: "How checkpoints and deltas combine, and why a conflict stops instead of guessing from modification time.",
    read: "4 min",
    tags: ["Versions", "Conflicts"],
    html: `
      <h2>Every upload is a revision</h2>
      <p>The server keeps a revision chain per file. Ordinary edits are stored as deltas and periodically folded into checkpoints; large checkpoints go to object storage.</p>
      <p>Automatic retention defaults to 100 versions and can be tuned per file. Any old version can be restored.</p>
      <h2>Conflict is not an error</h2>
      <p>When both local and remote changed relative to the last synced baseline, Inkwell does not pick a winner from modification time. The default policy preserves a conflict copy and lets you decide.</p>
      <ul>
        <li><strong>ask</strong>: open the conflict panel and choose item by item.</li>
        <li><strong>snapshot</strong>: keep both sides and create a conflict copy.</li>
        <li><strong>overwrite</strong>: explicitly take one side.</li>
      </ul>
      <h2>Push and pull are separate</h2>
      <p>In push-only mode, automatic sync only uploads local changes. Remote changes appear as a pending-pull count in the status bar until you pull. This is easier to control on mobile or unstable networks.</p>
    `,
  },
  "config-sync": {
    title: "Bring your Obsidian configuration along",
    excerpt: "Themes, hotkeys, third-party plugins, and CSS snippets can sync. Sensitive items stay under explicit control.",
    read: "3 min",
    tags: ["Config", "Plugins"],
    html: `
      <h2>The config folder is not in Vault.getFiles()</h2>
      <p>Obsidian keeps settings in the hidden <code>.obsidian/</code> directory. The plugin scans it through the adapter and only syncs the categories you select, leaving caches and temporary files behind.</p>
      <table class="ink-mini-table">
        <tr><th>Category</th><th>Contents</th><th>Default</th></tr>
        <tr><td>App and appearance</td><td>app.json, appearance.json</td><td>On</td></tr>
        <tr><td>Plugin switches</td><td>core-plugins.json, community-plugins.json</td><td>On</td></tr>
        <tr><td>Themes and snippets</td><td>CSS under themes/ and snippets/</td><td>On</td></tr>
        <tr><td>Third-party plugins</td><td>Plugin code, manifests, styles, and data</td><td>On</td></tr>
      </table>
      <h2>Small files go inline</h2>
      <p>App configuration is small enough to live inline in the server database. Third-party plugin code uses normal object storage instead, keeping large scripts out of SQLite.</p>
      <blockquote>Inkwell's own plugin directory is never synced. Login tokens and the vault key stay on the current device.</blockquote>
    `,
  },
  "deploy-checklist": {
    title: "Self-hosting checklist: from zero to a working sync server",
    excerpt: "One small server, a domain, a handful of environment variables, and optionally R2 object storage.",
    read: "6 min",
    tags: ["Deploy", "Operations"],
    html: `
      <h2>Minimum viable setup</h2>
      <p>Get the Node service and reverse proxy running first, then decide whether data lives on local disk, in a database, or in object storage. SQLite is enough for personal use.</p>
      <pre><code>PORT=8791
DATA_DIR=/var/lib/inkwell
SERVER_MODE=central
REQUIRE_ENCRYPTION=false
STORAGE=database</code></pre>
      <h2>Recommended checks</h2>
      <ul>
        <li>HTTPS: plugin downloads and uploads go through the reverse proxy.</li>
        <li>Backups: at least back up the data directory and database, and test a restore.</li>
        <li>Admin key: stored in <code>admin.key</code>; never commit it.</li>
        <li>Object storage: with R2, watch <code>BLOB_INLINE_MAX_BYTES</code> and the cleanup job.</li>
      </ul>
      <h2>After launch</h2>
      <p>Create a pairing code, install the plugin, and validate upload, download, and delete on a small vault first. Then enable automatic sync and version retention for your main vault.</p>
      <p class="ink-callout">Write down the server address, storage type, and backup method in an operations note. Those details matter more than "it works right now" when you migrate next time.</p>
    `,
  },
};

export function localizeDemoNote(note: DemoNote, lang: "zh" | "en"): DemoNote {
  if (lang !== "en") return note;
  const translated = ENGLISH_NOTES[note.slug];
  return translated ? { ...note, ...translated } : note;
}

export function localizedDemoNotes(lang: "zh" | "en"): DemoNote[] {
  return DEMO_NOTES.map((note) => localizeDemoNote(note, lang));
}
