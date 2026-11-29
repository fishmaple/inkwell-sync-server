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
