import { DEMO_NOTES, findDemoNote, type DemoNote } from "./demo-notes";
import { esc, layout } from "./pages";

const REPO = "https://github.com/fishmaple/inkwell-sync-server";

const siteStyle = `<style>
.ink-site {
  --ink-green: #1b5d49;
  --ink-green-2: #2b7b61;
  --ink-lime: #c9f0d9;
  --ink-paper: #f4efe5;
  --ink-paper-2: #ebe4d5;
  --ink-ink: #18211c;
  --ink-muted: #70695d;
  --ink-line: #ddd3c1;
  --ink-card: #fffdf8;
  --ink-dark: #14231c;
  --ink-display: "Iowan Old Style", "Palatino Linotype", "Songti SC", "Noto Serif SC", "STSong", serif;
  color: var(--ink-ink);
}
.ink-site h1, .ink-site h2, .ink-site h3 { letter-spacing: -.03em; }
.ink-site p { color: #514b40; }
.ink-site .ink-kicker {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  color: var(--ink-green);
  font: 750 10px/1 ui-monospace, SFMono-Regular, Consolas, monospace;
  letter-spacing: .16em;
  text-transform: uppercase;
}
.ink-site .ink-kicker::before {
  content: "";
  width: 18px;
  height: 1px;
  background: currentColor;
  opacity: .55;
}
.ink-hero {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, .9fr) minmax(0, 1.1fr);
  gap: clamp(32px, 4.4vw, 62px);
  align-items: center;
  padding: clamp(24px, 3.8vw, 52px) 0 26px;
}
.ink-hero::before {
  content: "";
  position: absolute;
  z-index: -1;
  left: -140px;
  top: 30px;
  width: 560px;
  height: 560px;
  border-radius: 50%;
  background: radial-gradient(circle, rgba(193, 222, 201, .44), transparent 68%);
  filter: blur(6px);
  pointer-events: none;
}
.ink-hero-copy { position: relative; z-index: 1; max-width: 540px; }
.ink-hero h1 {
  margin: 18px 0 22px;
  color: var(--ink-ink);
  font-family: var(--ink-display);
  font-size: clamp(44px, 4.9vw, 68px);
  line-height: 1.02;
  font-weight: 600;
  letter-spacing: -.055em;
}
.ink-hero-line { display: block; white-space: nowrap; }
.ink-hero h1 .is-accent { color: var(--ink-green); }
.ink-hero-lead {
  max-width: 480px;
  margin: 0;
  color: var(--ink-muted) !important;
  font-size: clamp(15px, 1.5vw, 17px);
  line-height: 1.78;
}
.ink-cta-row { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 28px; }
.ink-cta-row .button { border-radius: 999px; padding: 11px 18px; box-shadow: none; }
.ink-primary { background: var(--ink-dark) !important; color: #fbf8ef !important; border: 1px solid var(--ink-dark) !important; }
.ink-primary:hover { background: #203a2e !important; border-color: #203a2e !important; color: #fff !important; }
.ink-outline { background: transparent !important; color: var(--ink-ink) !important; border: 1px solid #cdc2af !important; }
.ink-outline:hover { background: rgba(255,255,255,.55) !important; border-color: #a99e8b !important; }
.ink-trust { display: flex; flex-wrap: wrap; gap: 7px 18px; margin-top: 24px; color: #877e70; font: 600 11px/1.5 ui-monospace, SFMono-Regular, Consolas, monospace; letter-spacing: .02em; }
.ink-trust span::before { content: "·"; margin-right: 6px; color: var(--ink-green); font-weight: 900; }
.ink-hero-panel { position: relative; z-index: 1; min-width: 0; }
.ink-hero-panel::before {
  content: "";
  position: absolute;
  inset: 12% -6% -8% 8%;
  border-radius: 30px;
  background: radial-gradient(circle at 50% 40%, rgba(24, 61, 48, .18), transparent 70%);
  filter: blur(26px);
  pointer-events: none;
}
.ink-hero-demo {
  position: relative;
  overflow: hidden;
  border: 1px solid #2b3d33;
  border-radius: 18px;
  background: #111b17;
  box-shadow: 0 30px 65px rgba(35, 38, 31, .2);
}
.ink-demo-bar {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 12px 15px;
  border-bottom: 1px solid rgba(255,255,255,.08);
  color: #8da297;
  font: 500 10px/1.4 ui-monospace, SFMono-Regular, Consolas, monospace;
  letter-spacing: .04em;
}
.ink-demo-bar b { color: #dbe8df; font-weight: 600; }
.ink-demo-dots { display: flex; gap: 5px; }
.ink-demo-dots i { display: block; width: 6px; height: 6px; border-radius: 50%; background: #40554a; }
.ink-demo-dots i:first-child { background: #b26a54; }
.ink-demo-dots i:nth-child(2) { background: #b69a58; }
.ink-demo-dots i:last-child { background: #5fa57f; }
.ink-demo-badge { margin-left: auto; padding: 3px 7px; border: 1px solid rgba(201,240,217,.2); border-radius: 99px; color: var(--ink-lime); font-size: 9px; }
.ink-hero-demo .ink-demo-body { display: grid; grid-template-columns: 224px minmax(0, 1fr); height: 560px; }
.ink-demo-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
  overflow: auto;
  padding: 8px;
  background: #0d1613;
  border-right: 1px solid rgba(255,255,255,.08);
}
.ink-note-item {
  display: grid;
  gap: 4px;
  width: 100%;
  padding: 11px 10px 12px;
  border: 0;
  border-left: 2px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: inherit;
  text-align: left;
  box-shadow: none;
  cursor: pointer;
}
.ink-note-item:hover { background: rgba(255,255,255,.055); transform: none; box-shadow: none; }
.ink-note-item.is-active { background: rgba(201,240,217,.08); border-left-color: var(--ink-lime); }
.ink-note-item .ink-note-meta { color: #70867a; font: 500 9px/1.5 ui-monospace, SFMono-Regular, Consolas, monospace; letter-spacing: .02em; }
.ink-note-item .ink-note-title { color: #e3ece6; font-size: 12px; font-weight: 620; line-height: 1.45; }
.ink-note-item.is-active .ink-note-title { color: var(--ink-lime); }
.ink-note-item .ink-note-excerpt { display: -webkit-box; overflow: hidden; color: #7c9286; font-size: 10px; line-height: 1.55; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
.ink-note-pane {
  overflow: auto;
  padding: 28px 28px 24px;
  background: #fcf9f2;
}
.ink-note-pane h2 {
  margin: 12px 0 17px;
  color: #183329;
  font-family: var(--ink-display);
  font-size: clamp(24px, 2.5vw, 32px);
  line-height: 1.13;
  font-weight: 600;
  letter-spacing: -.04em;
}
.ink-note-kicker { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; color: #887e70; font: 500 9px/1.5 ui-monospace, SFMono-Regular, Consolas, monospace; letter-spacing: .02em; }
.ink-tag { display: inline-flex; align-items: center; padding: 2px 7px; border-radius: 99px; background: #e8f2eb; color: #27664f; font: 700 9px/1.5 ui-monospace, SFMono-Regular, Consolas, monospace; letter-spacing: .03em; }
.ink-note-prose { color: #4b463c; font-size: 12.5px; line-height: 1.78; }
.ink-note-prose h2 { margin: 24px 0 7px; color: #263b32; font-family: var(--ink-display); font-size: 18px; line-height: 1.2; letter-spacing: -.025em; }
.ink-note-prose h3 { margin: 18px 0 5px; color: #30473d; font-size: 13px; }
.ink-note-prose p { margin: 0 0 11px; font-size: 12.5px; line-height: 1.78; }
.ink-note-prose ul, .ink-note-prose ol { margin: 0 0 13px; padding-left: 18px; color: #4b463c; }
.ink-note-prose li { margin: 4px 0; }
.ink-note-prose blockquote { margin: 16px 0; padding: 11px 14px; border-left: 2px solid #79b79b; border-radius: 0 8px 8px 0; background: #f0f7f2; color: #405a4e; font-size: 12px; }
.ink-note-prose pre { margin: 12px 0 16px; padding: 14px 15px; overflow: auto; border-radius: 9px; background: #14231c; color: #d9eee2; font: 11px/1.65 ui-monospace, SFMono-Regular, Consolas, monospace; }
.ink-note-prose code { padding: 1px 4px; border-radius: 4px; background: #eef4ef; color: #28604d; font: .92em/1.5 ui-monospace, SFMono-Regular, Consolas, monospace; }
.ink-note-prose pre code { padding: 0; background: none; color: inherit; }
.ink-note-prose .ink-callout { margin: 0 0 14px; padding: 11px 14px; border: 1px solid #dfeae2; border-radius: 8px; background: #f2f8f4; color: #3e574b !important; font-size: 12px !important; }
.ink-note-prose .ink-mini-table { width: 100%; margin: 10px 0 16px; border-collapse: collapse; font-size: 11px; }
.ink-note-prose .ink-mini-table th, .ink-note-prose .ink-mini-table td { padding: 7px 5px; border-bottom: 1px solid #e9e2d5; }
.ink-note-more { display: inline-flex; align-items: center; gap: 6px; margin-top: 22px; color: #205c48; font: 700 10px/1.4 ui-monospace, SFMono-Regular, Consolas, monospace; letter-spacing: .04em; text-decoration: none; }
.ink-note-more:hover { color: #123d2e; }
.ink-demo-foot { display: flex; justify-content: space-between; gap: 12px; margin-top: 10px; color: #8b8275; font-size: 10px; }
.ink-demo-foot a { color: var(--ink-green); font-weight: 700; text-decoration: none; }
.ink-metrics { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); border-top: 1px solid var(--ink-line); border-bottom: 1px solid var(--ink-line); margin-top: 12px; }
.ink-metric { padding: 21px 24px; border-right: 1px solid var(--ink-line); }
.ink-metric:first-child { padding-left: 0; }
.ink-metric:last-child { border-right: 0; }
.ink-metric strong { display: block; color: #1b4939; font-family: var(--ink-display); font-size: 34px; font-weight: 600; line-height: 1; letter-spacing: -.04em; }
.ink-metric span { display: block; margin-top: 7px; color: #7f7668; font-size: 11px; }
.ink-section { padding: clamp(54px, 7vw, 88px) 0 0; }
.ink-section-head { display: flex; align-items: end; justify-content: space-between; gap: 28px; margin-bottom: 26px; }
.ink-section-head h2 { margin: 10px 0 0; color: #19271f; font-family: var(--ink-display); font-size: clamp(29px, 3.6vw, 43px); line-height: 1.08; font-weight: 600; letter-spacing: -.045em; }
.ink-section-head > p { max-width: 330px; margin: 0 0 3px; color: #7a7164; font-size: 12px; line-height: 1.7; }
.ink-pipeline { display: grid; grid-template-columns: 1fr auto 1fr auto 1fr; align-items: center; gap: 12px; padding: 18px 20px; border: 1px solid var(--ink-line); border-radius: 14px; background: rgba(255,253,248,.55); }
.ink-pipeline-node { display: flex; align-items: center; gap: 10px; min-width: 0; }
.ink-pipeline-node .badge { display: grid; place-items: center; flex: none; width: 27px; height: 27px; border-radius: 8px; background: #e8f2eb; color: #27664f; font: 700 10px/1 ui-monospace, SFMono-Regular, Consolas, monospace; }
.ink-pipeline-node strong { display: block; color: #283c32; font-size: 12px; font-weight: 650; }
.ink-pipeline-node small { display: block; margin-top: 2px; color: #8a8072; font-size: 9px; }
.ink-pipeline-arrow { color: #a99e8c; font-size: 14px; }
.ink-features { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); border-top: 1px solid var(--ink-line); border-left: 1px solid var(--ink-line); }
.ink-feature { min-height: 170px; padding: 22px 21px 24px; border-right: 1px solid var(--ink-line); border-bottom: 1px solid var(--ink-line); background: rgba(255,253,248,.42); }
.ink-feature .num { display: block; margin-bottom: 17px; color: #8b806e; font: 600 9px/1 ui-monospace, SFMono-Regular, Consolas, monospace; letter-spacing: .1em; }
.ink-feature h3 { margin: 0 0 7px; color: #24362d; font-family: var(--ink-display); font-size: 18px; line-height: 1.15; font-weight: 600; letter-spacing: -.025em; }
.ink-feature p { margin: 0; color: #796f61; font-size: 11.5px; line-height: 1.7; }
.ink-how { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 24px; padding-top: 54px; }
.ink-how-step { padding-top: 17px; border-top: 1px solid var(--ink-line); }
.ink-how-step .n { display: block; margin-bottom: 15px; color: #a9b9ae; font-family: var(--ink-display); font-size: 40px; line-height: 1; letter-spacing: -.05em; }
.ink-how-step h3 { margin: 0 0 7px; color: #263a30; font-family: var(--ink-display); font-size: 19px; font-weight: 600; letter-spacing: -.025em; }
.ink-how-step p { margin: 0; color: #7a7164; font-size: 11.5px; line-height: 1.7; }
.ink-cta { display: flex; align-items: center; justify-content: space-between; gap: 28px; margin-top: clamp(54px, 7vw, 86px); padding: clamp(28px, 4vw, 44px); border-radius: 18px; background: #14231c; color: #f7f2e8; }
.ink-cta h2 { margin: 0 0 7px; color: #fffdf8; font-family: var(--ink-display); font-size: clamp(26px, 3.2vw, 37px); line-height: 1.08; font-weight: 600; letter-spacing: -.04em; }
.ink-cta p { margin: 0; color: #aec2b7; font-size: 12px; }
.ink-cta-actions { display: flex; flex-wrap: wrap; gap: 8px; flex: none; }
.ink-cta .button { border-radius: 999px; box-shadow: none; }
.ink-cta .button.ink-primary { background: var(--ink-lime) !important; color: #14231c !important; border-color: var(--ink-lime) !important; }
.ink-cta .button.ink-outline { color: #eef8f1 !important; border-color: rgba(255,255,255,.22) !important; }
.ink-notes-hero { max-width: 760px; padding: 18px 0 42px; }
.ink-notes-hero h1 { margin: 15px 0 14px; color: #19271f; font-family: var(--ink-display); font-size: clamp(42px, 5.7vw, 64px); line-height: 1.02; font-weight: 600; letter-spacing: -.055em; }
.ink-notes-hero p { max-width: 620px; color: #756c5e; font-size: 15px; line-height: 1.8; }
.ink-note-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); border-top: 1px solid var(--ink-line); border-left: 1px solid var(--ink-line); }
.ink-note-card { display: block; padding: 24px 24px 22px; border-right: 1px solid var(--ink-line); border-bottom: 1px solid var(--ink-line); background: rgba(255,253,248,.36); color: inherit; text-decoration: none; transition: background .16s ease; }
.ink-note-card:hover { background: rgba(255,253,248,.82); }
.ink-note-card h2 { margin: 13px 0 8px; color: #26382f; font-family: var(--ink-display); font-size: 22px; line-height: 1.16; font-weight: 600; letter-spacing: -.035em; }
.ink-note-card p { margin: 0; color: #7a7164; font-size: 12px; line-height: 1.7; }
.ink-note-card-foot { display: flex; justify-content: space-between; gap: 10px; margin-top: 17px; color: #35684f; font: 700 9px/1.5 ui-monospace, SFMono-Regular, Consolas, monospace; letter-spacing: .05em; }
.ink-note-page { max-width: 880px; margin: 0 auto; padding-top: 10px; }
.ink-breadcrumb { display: flex; align-items: center; gap: 8px; margin-bottom: 28px; color: #8b8172; font: 500 10px/1.5 ui-monospace, SFMono-Regular, Consolas, monospace; }
.ink-breadcrumb a { color: var(--ink-green); text-decoration: none; }
.ink-note-page-head { padding-bottom: 25px; border-bottom: 1px solid var(--ink-line); margin-bottom: 28px; }
.ink-note-page-head h1 { margin: 13px 0 13px; color: #19271f; font-family: var(--ink-display); font-size: clamp(33px, 4.8vw, 54px); line-height: 1.06; font-weight: 600; letter-spacing: -.055em; }
.ink-note-page .ink-note-kicker { font-size: 10px; }
.ink-note-page .ink-note-prose { font-size: 14.5px; }
.ink-note-page .ink-note-prose p, .ink-note-page .ink-note-prose li { font-size: 14.5px; line-height: 1.9; }
.ink-note-page .ink-note-prose h2 { margin-top: 33px; font-size: 23px; }
.ink-note-page .ink-note-prose pre { font-size: 12.5px; }
.ink-note-nav { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 42px; }
.ink-note-nav a { padding: 15px 17px; border: 1px solid var(--ink-line); border-radius: 10px; background: rgba(255,253,248,.56); color: var(--ink-ink); text-decoration: none; }
.ink-note-nav a.next { text-align: right; }
.ink-note-nav small { display: block; margin-bottom: 4px; color: #8b8172; font: 500 9px/1.5 ui-monospace, SFMono-Regular, Consolas, monospace; letter-spacing: .04em; }
.ink-note-nav strong { font-family: var(--ink-display); font-size: 14px; font-weight: 600; letter-spacing: -.02em; }
@media (max-width: 980px) {
  .ink-hero { grid-template-columns: 1fr; gap: 28px; }
  .ink-hero-copy { max-width: 650px; }
  .ink-hero-panel { max-width: 760px; }
  .ink-hero-demo .ink-demo-body { height: 520px; }
  .ink-features { grid-template-columns: repeat(2, minmax(0,1fr)); }
  .ink-how { grid-template-columns: 1fr; gap: 18px; }
}
@media (max-width: 760px) {
  .ink-hero { padding-top: 22px; }
  .ink-hero h1 { font-size: clamp(38px, 10.5vw, 58px); }
  .ink-hero-demo .ink-demo-body { grid-template-columns: 1fr; height: auto; }
  .ink-demo-list { max-height: 190px; border-right: 0; border-bottom: 1px solid rgba(255,255,255,.08); }
  .ink-note-pane { max-height: 520px; }
  .ink-metrics { grid-template-columns: 1fr; }
  .ink-metric { padding: 17px 0; border-right: 0; border-bottom: 1px solid var(--ink-line); }
  .ink-metric:last-child { border-bottom: 0; }
  .ink-section-head { display: block; }
  .ink-section-head > p { margin-top: 10px; }
  .ink-pipeline { grid-template-columns: 1fr; gap: 8px; }
  .ink-pipeline-arrow { display: none; }
  .ink-features { grid-template-columns: 1fr; }
  .ink-cta { display: block; }
  .ink-cta-actions { margin-top: 20px; }
  .ink-note-grid { grid-template-columns: 1fr; }
  .ink-note-nav { grid-template-columns: 1fr; }
  .ink-note-nav a.next { text-align: left; }
}
</style>`;

function noteKicker(note: DemoNote): string {
  return `<div class="ink-note-kicker">${note.tags.map((tag) => `<span class="ink-tag">${esc(tag)}</span>`).join("")}<span>${esc(note.date)}</span><span>${esc(note.read)}</span></div>`;
}

function notePane(note: DemoNote): string {
  return `${noteKicker(note)}<h2>${esc(note.title)}</h2><div class="ink-note-prose">${note.html}</div><a class="ink-note-more" href="/notes/${esc(note.slug)}">打开完整笔记 <span>↗</span></a>`;
}

function noteList(): string {
  return DEMO_NOTES.map((note, index) => `
    <button type="button" class="ink-note-item${index === 0 ? " is-active" : ""}" data-note-slug="${esc(note.slug)}">
      <span class="ink-note-meta">${esc(note.date)} · ${esc(note.read)}</span>
      <span class="ink-note-title">${esc(note.title)}</span>
      <span class="ink-note-excerpt">${esc(note.excerpt)}</span>
    </button>
  `).join("");
}

function noteData(): string {
  return JSON.stringify(DEMO_NOTES.map((note) => ({
    slug: note.slug,
    title: note.title,
    date: note.date,
    read: note.read,
    tags: note.tags,
    html: note.html,
  }))).replace(/</g, "\\u003c");
}

export function homePage(options: { loggedIn: boolean }): string {
  const initial = DEMO_NOTES[0];
  const account = options.loggedIn
    ? `<a class="button ink-outline" href="/account">同步情况</a>`
    : `<a class="button ink-outline" href="/login">登录</a>`;
  const body = `${siteStyle}
  <div class="ink-site">
    <section class="ink-hero">
      <div class="ink-hero-copy">
        <span class="ink-kicker">Open source · self-hosted</span>
        <h1><span class="ink-hero-line">把 Obsidian，</span><span class="ink-hero-line is-accent">留在自己手里。</span></h1>
        <p class="ink-hero-lead">开源、自部署的 Obsidian 同步服务。端到端加密、版本历史与冲突处理，都在你自己的机器上完成。</p>
        <div class="ink-cta-row">
          <a class="button ink-primary" href="/install">安装插件</a>
          <a class="button ink-outline" href="/notes">浏览示例笔记</a>
          <a class="button ink-outline" href="${REPO}" target="_blank" rel="noopener">GitHub ↗</a>
        </div>
        <div class="ink-trust"><span>按库 E2EE</span><span>自部署</span><span>版本可恢复</span><span>Obsidian 原生</span></div>
      </div>
      <div class="ink-hero-panel">
        <div class="ink-demo ink-hero-demo">
          <div class="ink-demo-bar"><span class="ink-demo-dots"><i></i><i></i><i></i></span><b>示例库 / inkwell-notes</b><span class="ink-demo-badge">内置演示</span></div>
          <div class="ink-demo-body">
            <aside class="ink-demo-list" aria-label="示例笔记列表">${noteList()}</aside>
            <article class="ink-note-pane" id="ink-note-pane">${notePane(initial)}</article>
          </div>
        </div>
        <div class="ink-demo-foot"><span>示例内容 · 不读取服务器真实笔记</span><a href="/notes">全部示例笔记 ↗</a></div>
      </div>
    </section>
    <div class="ink-metrics">
      <div class="ink-metric"><strong>0</strong><span>离开设备的明文密钥</span></div>
      <div class="ink-metric"><strong>3</strong><span>数据库 / 本地磁盘 / 对象存储</span></div>
      <div class="ink-metric"><strong>100%</strong><span>可自托管、可迁移的数据目录</span></div>
    </div>
    <section class="ink-section">
      <div class="ink-section-head">
        <div><span class="ink-kicker">How it flows</span><h2>一条只属于你的同步链路</h2></div>
        <p>Obsidian 负责编辑，Inkwell 负责版本与传输，最后一跳落在你自己的存储里。</p>
      </div>
      <div class="ink-pipeline">
        <div class="ink-pipeline-node"><span class="badge">01</span><div><strong>Obsidian</strong><small>本地库 · 插件扫描</small></div></div>
        <div class="ink-pipeline-arrow">→</div>
        <div class="ink-pipeline-node"><span class="badge">02</span><div><strong>Inkwell Sync</strong><small>加密 · 版本 · 冲突</small></div></div>
        <div class="ink-pipeline-arrow">→</div>
        <div class="ink-pipeline-node"><span class="badge">03</span><div><strong>Your storage</strong><small>SQLite / R2 / 七牛</small></div></div>
      </div>
    </section>
    <section class="ink-section">
      <div class="ink-section-head"><div><span class="ink-kicker">What is inside</span><h2>同步之外，还有一整套细节</h2></div><p>不是把文件丢进一个桶。Inkwell 处理的是版本、冲突和长期可恢复性。</p></div>
      <div class="ink-features">
        <div class="ink-feature"><span class="num">01 / SECURITY</span><h3>端到端加密</h3><p>密钥只在本机派生。服务器保存 path cipher、content cipher 和版本元数据，不知道正文。</p></div>
        <div class="ink-feature"><span class="num">02 / HISTORY</span><h3>版本历史</h3><p>delta 与 checkpoint 组合，自动保留可配置数量的版本，旧版本可以随时写回为新 revision。</p></div>
        <div class="ink-feature"><span class="num">03 / CONFLICT</span><h3>冲突不静默覆盖</h3><p>本地和远端都改过时停下来，选择保留双方、逐项合并或明确覆盖，不用修改时间猜。</p></div>
        <div class="ink-feature"><span class="num">04 / CONFIG</span><h3>配置一起走</h3><p>主题、CSS 片段、插件开关、第三方插件和其他 Obsidian 设置都能按分类同步。</p></div>
        <div class="ink-feature"><span class="num">05 / STORAGE</span><h3>存储自由选择</h3><p>SQLite、PostgreSQL、MySQL，本地文件、数据库或 R2 / 七牛对象存储，按规模自己选。</p></div>
        <div class="ink-feature"><span class="num">06 / CLIENT</span><h3>Obsidian 原生体验</h3><p>侧边栏状态、进度 toast、冲突面板、文件历史和设置页都在 Obsidian 里完成。</p></div>
      </div>
    </section>
    <section class="ink-section">
      <div class="ink-section-head"><div><span class="ink-kicker">Start small</span><h2>三步开始，先跑通一个库</h2></div><p>不需要先迁移全部数据。用一个测试库验证登录、上传、下载和版本恢复，再把主库接进来。</p></div>
      <div class="ink-how">
        <div class="ink-how-step"><span class="n">01</span><h3>安装插件</h3><p>复制官网命令，把 Inkwell Sync 装进当前库，重启 Obsidian 并启用。</p></div>
        <div class="ink-how-step"><span class="n">02</span><h3>创建配对码</h3><p>管理员在管理页生成配对码和登录密钥。插件里选「开源版本」登录。</p></div>
        <div class="ink-how-step"><span class="n">03</span><h3>绑定并验证</h3><p>绑定一个远端仓库，确认另一台设备能拉取同一篇笔记。之后再打开 E2EE 和自动同步。</p></div>
      </div>
    </section>
    <section class="ink-cta">
      <div><h2>你的笔记，值得一个自己的服务器。</h2><p>开源、可审计、可迁移。Inkwell 不会把你的库锁在某个云服务里。</p></div>
      <div class="ink-cta-actions"><a class="button ink-primary" href="/install">安装插件</a><a class="button ink-outline" href="${REPO}" target="_blank" rel="noopener">查看源码 ↗</a>${account}</div>
    </section>
  </div>
  <script type="application/json" id="ink-note-data">${noteData()}</script>
  <script>
    (function () {
      var dataEl = document.getElementById("ink-note-data");
      var pane = document.getElementById("ink-note-pane");
      if (!dataEl || !pane) return;
      var notes = JSON.parse(dataEl.textContent || "[]");
      var buttons = Array.from(document.querySelectorAll("[data-note-slug]"));
      function escapeHtml(value) {
        return String(value).replace(/[&<>"']/g, function (ch) {
          return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
        });
      }
      function render(slug, updateUrl) {
        var note = notes.filter(function (item) { return item.slug === slug; })[0];
        if (!note) return;
        var tags = note.tags.map(function (tag) { return '<span class="ink-tag">' + escapeHtml(tag) + "</span>"; }).join("");
        pane.innerHTML = '<div class="ink-note-kicker">' + tags + "<span>" + escapeHtml(note.date) + "</span><span>" + escapeHtml(note.read) + "</span></div>" +
          "<h2>" + escapeHtml(note.title) + "</h2>" +
          '<div class="ink-note-prose">' + note.html + "</div>" +
          '<a class="ink-note-more" href="/notes/' + encodeURIComponent(note.slug) + '">打开完整笔记 <span>↗</span></a>';
        buttons.forEach(function (button) {
          button.classList.toggle("is-active", button.dataset.noteSlug === slug);
        });
        if (updateUrl) history.replaceState(null, "", "#" + note.slug);
        if (window.matchMedia("(max-width: 760px)").matches) pane.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      buttons.forEach(function (button) {
        button.addEventListener("click", function () { render(button.dataset.noteSlug, true); });
      });
      var hash = location.hash.replace(/^#/, "");
      if (hash && notes.some(function (note) { return note.slug === hash; })) render(hash, false);
    })();
  </script>`;
  return layout("Inkwell · 自己的笔记，自己的服务器", body, "home", { wide: true, hideTitle: true });
}

export function notesPage(options: { loggedIn: boolean }): string {
  const cards = DEMO_NOTES.map((note) => `
    <a class="ink-note-card" href="/notes/${esc(note.slug)}">
      ${noteKicker(note)}
      <h2>${esc(note.title)}</h2>
      <p>${esc(note.excerpt)}</p>
      <div class="ink-note-card-foot"><span>打开笔记</span><span>↗</span></div>
    </a>
  `).join("");
  const body = `${siteStyle}<div class="ink-site">
    <section class="ink-notes-hero">
      <span class="ink-kicker" style="color:var(--ink-green)">Demo vault</span>
      <h1>示例笔记</h1>
      <p>下面是 Inkwell 内置的演示内容，用来展示笔记列表和阅读体验。它不会读取服务器上的真实笔记，也不代表你的加密数据。</p>
    </section>
    <div class="ink-note-grid">${cards}</div>
    <section class="ink-cta" style="margin-top:44px">
      <div><h2>准备好同步自己的库了吗？</h2><p>从安装插件开始，先在一个测试库上跑通。</p></div>
      <div class="ink-cta-actions"><a class="button" href="/install">安装插件</a>${options.loggedIn ? '<a class="button secondary" href="/account">同步情况</a>' : '<a class="button secondary" href="/login">登录</a>'}</div>
    </section>
  </div>`;
  return layout("示例笔记", body, "notes", { wide: true, hideTitle: true });
}

export function notePage(note: DemoNote, options: { loggedIn: boolean }): string {
  const index = DEMO_NOTES.indexOf(note);
  const prev = index > 0 ? DEMO_NOTES[index - 1] : null;
  const next = index >= 0 && index < DEMO_NOTES.length - 1 ? DEMO_NOTES[index + 1] : null;
  const nav = prev || next
    ? `<div class="ink-note-nav">
        ${prev ? `<a href="/notes/${esc(prev.slug)}"><small>上一篇</small><strong>${esc(prev.title)}</strong></a>` : "<span></span>"}
        ${next ? `<a class="next" href="/notes/${esc(next.slug)}"><small>下一篇</small><strong>${esc(next.title)}</strong></a>` : "<span></span>"}
      </div>`
    : "";
  const body = `${siteStyle}<div class="ink-note-page ink-site">
    <div class="ink-breadcrumb"><a href="/notes">示例笔记</a><span>/</span><span>${esc(note.tags[0] ?? "笔记")}</span></div>
    <article>
      <header class="ink-note-page-head">
        ${noteKicker(note)}
        <h1>${esc(note.title)}</h1>
        <p class="muted">这是内置示例内容，不读取服务器上的真实笔记。</p>
      </header>
      <div class="ink-note-prose">${note.html}</div>
    </article>
    ${nav}
    <section class="ink-cta" style="margin-top:44px">
      <div><h2>把自己的库接进来</h2><p>Inkwell 开源、可自部署。安装插件后从一个测试库开始。</p></div>
      <div class="ink-cta-actions"><a class="button" href="/install">安装插件</a>${options.loggedIn ? '<a class="button secondary" href="/account">同步情况</a>' : '<a class="button secondary" href="/login">登录</a>'}</div>
    </section>
  </div>`;
  return layout(note.title, body, "notes", { wide: true, hideTitle: true });
}

export function noteNotFoundPage(): string {
  const body = `${siteStyle}<div class="ink-site">
    <section class="ink-notes-hero">
      <span class="ink-kicker" style="color:var(--ink-green)">Demo vault</span>
      <h1>这篇示例笔记不存在</h1>
      <p>链接可能已经被移除。回到示例笔记列表继续浏览。</p>
      <div class="ink-cta-row"><a class="button" href="/notes">查看示例笔记</a><a class="button secondary" href="/">回首页</a></div>
    </section>
  </div>`;
  return layout("笔记不存在", body, "notes", { wide: true, hideTitle: true });
}

export { findDemoNote };
