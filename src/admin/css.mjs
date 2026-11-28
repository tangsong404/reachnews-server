/**
 * Dashboard Layout 视觉体系（StyleKit 参考）。
 *
 * 指标先行：先给数字，再给图，最后才给细节。
 * 深色侧栏 + 浅灰画布 + 白卡 + 单一 Indigo 强调；数字用等宽数字对齐。
 */
export const styles = `
*,*::before,*::after{box-sizing:border-box}
:root{
  --near-black:#111827;
  --mist:#f9fafb;
  --card:#ffffff;
  --indigo:#6366f1;
  --indigo-dark:#4f46e5;
  --indigo-soft:#eef2ff;
  --positive:#10b981;
  --positive-soft:rgba(16,185,129,.10);
  --negative:#ef4444;
  --negative-soft:rgba(239,68,68,.10);
  --warning:#f59e0b;
  --warning-soft:rgba(245,158,11,.10);
  --ink:#111827;
  --ink-2:#374151;
  --muted:#6b7280;
  --muted-2:#9ca3af;
  --line:#f3f4f6;
  --line-2:#e5e7eb;
  --sans:'Inter',system-ui,-apple-system,'Segoe UI','PingFang SC','Hiragino Sans GB','Noto Sans CJK SC','Source Han Sans SC','Microsoft YaHei','WenQuanYi Micro Hei',Roboto,sans-serif;
  --mono:'JetBrains Mono',ui-monospace,SFMono-Regular,'SF Mono',Menlo,Consolas,'Noto Sans Mono CJK SC',monospace;
  --radius-card:12px;
  --radius-control:8px;
  --shadow-card:0 1px 2px rgba(17,24,39,.06);
  --shadow-hover:0 4px 12px rgba(17,24,39,.08);
  --page-max:1600px;
  --rail:240px;
}
html,body{margin:0;padding:0}
body{background:var(--mist);color:var(--ink);font-family:var(--sans);font-size:13px;line-height:1.5;-webkit-font-smoothing:antialiased}
a{color:inherit;text-decoration:none}
h1,h2,h3,h4{margin:0;font-weight:600}
h1{font-size:20px;line-height:1.3;letter-spacing:-.01em}
h2{font-size:20px;line-height:1.3}
h3{font-size:14px}
button{font:inherit;cursor:pointer}
input,select,textarea{font:inherit;color:inherit}
:focus-visible{outline:2px solid var(--indigo);outline-offset:2px}
@media(prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}

.num,.metric .v,.tbl .num,.mono,.pill{font-variant-numeric:tabular-nums}
.right{text-align:right}

/* ---------- 登录 ---------- */
.login-page{min-height:100vh;display:grid;place-items:center;padding:24px;background:var(--mist)}
.login-card{width:100%;max-width:392px}
.login-brand{display:flex;align-items:baseline;gap:10px;margin-bottom:22px}
.login-brand .mark{font-size:20px;font-weight:700;letter-spacing:-.02em;color:var(--ink)}
.login-brand .tag{font-size:11px;font-weight:500;letter-spacing:.04em;text-transform:uppercase;color:var(--muted-2)}
.login-card .card{padding:24px}
.login-card h1{font-size:20px;margin-bottom:18px}
.login-card .sub{color:var(--muted);font-size:13px;margin:0 0 18px}

/* ---------- 外壳 ---------- */
.shell{display:grid;grid-template-columns:var(--rail) minmax(0,1fr);min-height:100vh;background:var(--mist)}
.sidebar{background:var(--near-black);color:rgba(255,255,255,.7);position:sticky;top:0;height:100vh;display:flex;flex-direction:column;padding:20px 12px;overflow-y:auto;flex-shrink:0}
.side-brand{padding:0 10px 20px;margin-bottom:16px;border-bottom:1px solid rgba(255,255,255,.08)}
.side-brand .mark{display:block;font-size:17px;font-weight:700;letter-spacing:-.02em;color:#fff}
.side-brand .tag{display:block;margin-top:2px;font-size:10px;font-weight:500;letter-spacing:.12em;text-transform:uppercase;color:rgba(255,255,255,.4)}
.nav-toggle{display:none}
.nav-group{margin-bottom:24px}
.nav-group + .nav-group{padding-top:20px;border-top:1px solid rgba(255,255,255,.08);margin-top:0}
.nav-label{font-size:11px;font-weight:500;letter-spacing:.04em;text-transform:uppercase;color:rgba(255,255,255,.35);padding:0 10px 8px}
.nav a{display:flex;align-items:center;justify-content:space-between;gap:8px;height:40px;padding:0 10px;border-radius:var(--radius-control);color:rgba(255,255,255,.7);font-size:13px;transition:background .12s,color .12s}
.nav a:hover{background:rgba(255,255,255,.06);color:#fff}
.nav a[aria-current="page"]{background:rgba(255,255,255,.10);color:#fff;font-weight:500}
.nav .count{font-size:11px;color:rgba(255,255,255,.45);font-variant-numeric:tabular-nums}
.nav a[aria-current="page"] .count{color:rgba(255,255,255,.8)}
.side-foot{margin-top:auto;padding:16px 10px 0;border-top:1px solid rgba(255,255,255,.08);display:grid;gap:10px}
.who{font-size:12px;color:rgba(255,255,255,.6);display:flex;align-items:center;gap:8px}
.dot{width:6px;height:6px;border-radius:50%;background:var(--positive);flex:none}
.side-foot a{font-size:12px;color:rgba(255,255,255,.5)}
.side-foot a:hover{color:#fff}

/* ---------- 主区 ---------- */
.main{min-width:0;display:flex;flex-direction:column;background:var(--mist)}
.toolbar{background:var(--card);border-bottom:1px solid var(--line-2);padding:12px 24px;display:flex;align-items:center;justify-content:space-between;gap:16px;position:sticky;top:0;z-index:20}
.toolbar .tb-title{font-size:14px;font-weight:600;color:var(--ink)}
.toolbar .tb-right{display:flex;align-items:center;gap:12px}
.toolbar .tb-user{font-size:12px;color:var(--muted);display:flex;align-items:center;gap:7px}
.content{flex:1;padding:24px;max-width:var(--page-max);width:100%}
.page-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:24px}
.page-head .eyebrow{font-size:11px;font-weight:500;letter-spacing:.04em;text-transform:uppercase;color:var(--muted-2);margin-bottom:4px}
.page-head p{margin:4px 0 0;color:var(--muted);font-size:13px;max-width:64ch}
.head-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.crumbs{font-size:12px;color:var(--muted);margin-bottom:8px;display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.crumbs a:hover{color:var(--indigo)}

/* ---------- 卡片 ---------- */
.card{background:var(--card);border:1px solid var(--line);border-radius:var(--radius-card);box-shadow:var(--shadow-card);min-width:0;overflow:hidden;transition:box-shadow .15s,background .15s}
.card-pad{padding:20px}
.card-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 20px;border-bottom:1px solid var(--line)}
.card-head h2{font-size:14px;font-weight:600}
.card-head .meta{font-size:12px;color:var(--muted)}
.card-body{padding:20px}
.card-body.tight{padding:0}
.stack{display:grid;gap:16px}
/* 凭据行内表单：一个输入 + 保存/清除，避免为每个键放一个常驻大表单 */
.row-form{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:8px;align-items:center;margin-top:8px}
.row-form .inp{min-width:0}
.stack-sm{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.cols-2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;align-items:stretch}
/* cols-2 内卡片内容区撑满，避免一高一矮 */
.cols-2 > .card{display:flex;flex-direction:column}
.cols-2 > .card > .card-body,.cols-2 > .card > .rows{flex:1}
.cols-3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}
/* 顶部对齐的双列：卡片高度差异大时（如设置页），不强行拉平，避免短卡留下大片空白 */
.cols-2.cols-top{align-items:start}
.cols-2.cols-top > .card > .card-body{flex:none}
.cols-main{display:grid;grid-template-columns:minmax(0,1.7fr) minmax(0,1fr);gap:16px;align-items:start}

/* ---------- KPI 卡：指标名、数字、变化率 ---------- */
.metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px;margin-bottom:24px}
.metric{background:var(--card);border:1px solid var(--line);border-radius:var(--radius-card);padding:20px;box-shadow:var(--shadow-card);transition:background .15s,box-shadow .15s}
.metric:hover{background:var(--mist);box-shadow:var(--shadow-hover)}
.metric .k{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:13px;color:var(--muted);font-weight:400}
.metric .v{font-size:36px;font-weight:700;line-height:1.15;letter-spacing:-.02em;margin-top:8px;font-variant-numeric:tabular-nums;text-align:right}
.metric .d{font-size:11px;color:var(--muted-2);margin-top:4px}
.chip{display:inline-flex;align-items:center;padding:2px 8px;border-radius:8px;font-size:11px;font-weight:500;white-space:nowrap}
.chip.up{background:var(--positive-soft);color:var(--positive)}
.chip.down{background:var(--negative-soft);color:var(--negative)}
.chip.flat{background:var(--warning-soft);color:var(--warning)}
.chip.neutral{background:var(--mist);color:var(--muted)}

/* ---------- 表格 ---------- */
.tbl-wrap{overflow-x:auto;max-width:100%}
table.tbl{width:100%;border-collapse:collapse;table-layout:auto}
.tbl th{text-align:left;font-size:11px;font-weight:500;letter-spacing:.04em;text-transform:uppercase;color:var(--muted);padding:0 20px;height:36px;background:var(--mist);border-bottom:1px solid var(--line-2);white-space:nowrap}
.tbl th.right,.tbl th.num{text-align:right}
.tbl td.num{align-items:flex-end}
.tbl td{padding:0 20px;height:44px;border-bottom:1px solid var(--line);vertical-align:middle;font-size:13px;color:var(--ink-2)}
.tbl td .cell-id{display:flex;align-items:center;gap:8px;min-width:0}
.tbl td .cell-id b{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tbl tbody tr:last-child td{border-bottom:0}
.tbl tbody tr:hover{background:var(--mist)}
.tbl td.num,.tbl .num{font-variant-numeric:tabular-nums;text-align:right;font-family:var(--mono);font-size:12px}
.tbl a.cell-link{font-weight:500;color:var(--ink)}
.tbl a.cell-link:hover{color:var(--indigo)}
.mono{font-family:var(--mono);font-size:12px;color:var(--muted);overflow-wrap:anywhere;word-break:break-word}
.nowrap{white-space:nowrap}

/* ---------- 状态芯片 ---------- */
.badge{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:var(--radius-control);font-size:11px;font-weight:500;white-space:nowrap;border:1px solid transparent}
.badge::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}
.badge.neutral{background:var(--mist);color:var(--muted);border-color:var(--line-2)}
.badge.ok{background:var(--positive-soft);color:var(--positive)}
.badge.warn{background:var(--warning-soft);color:#b45309}
.badge.bad{background:var(--negative-soft);color:var(--negative)}
.badge.live{background:var(--indigo-soft);color:var(--indigo)}
.pill{display:inline-block;padding:2px 8px;border-radius:6px;background:var(--mist);font-size:11px;color:var(--muted);font-family:var(--mono);border:1px solid var(--line-2)}

/* ---------- 技能页：上传区与只读正文 ---------- */
.collector-icon{object-fit:contain;vertical-align:middle;flex:none;max-width:100%}
.dropzone{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;
  padding:32px 20px;border:1.5px dashed var(--line-2);border-radius:var(--radius-card);
  background:var(--mist);cursor:pointer;text-align:center;transition:border-color .12s,background .12s}
.dropzone:hover{border-color:var(--indigo);background:var(--indigo-soft)}
.dropzone.is-dragging{border-color:var(--indigo);background:var(--indigo-soft)}
.dropzone.has-file{border-style:solid;border-color:var(--positive);background:var(--positive-soft)}
.dropzone.is-invalid{border-color:var(--negative);background:var(--negative-soft)}
.dropzone-input{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;
  clip:rect(0 0 0 0);white-space:nowrap;border:0}
.dropzone-icon{font-size:20px;line-height:1;color:var(--indigo);font-family:var(--mono)}
.dropzone-main{font-size:13px;font-weight:500;color:var(--ink);word-break:break-all;max-width:100%}
.dropzone-sub{font-size:11.5px;color:var(--muted-2)}
.upload-hint{margin-top:14px;font-size:12px}
.upload-hint > summary{cursor:pointer;color:var(--muted);padding:4px 0}
.upload-hint > summary:hover{color:var(--ink)}
.upload-hint .note{margin-top:8px}
.agents-form{display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap}
.skill-readonly{margin:0;padding:12px 14px;background:var(--mist);border:1px solid var(--line);
  border-radius:var(--radius-control);font-family:var(--mono);font-size:11.5px;line-height:1.65;
  white-space:pre-wrap;word-break:break-word;max-height:340px;overflow:auto;color:var(--ink-2)}
.empty-inline{padding:28px 20px;text-align:center}
.empty-inline .empty-title{font-size:13px;font-weight:500;color:var(--ink-2)}
.empty-inline .empty-sub{margin-top:4px;font-size:12px;color:var(--muted-2)}

/* ---------- 运行轨迹：Cursor 式折叠时间线 ---------- */
.tl-agent,.tl-row{background:var(--card);border:1px solid var(--line);border-radius:var(--radius-control);margin-bottom:8px;overflow:hidden}
.tl-agent>.tl-body{padding:8px 12px 12px}
.tl-agent>summary,.tl-row>summary{display:flex;align-items:center;gap:10px;padding:9px 12px;cursor:pointer;list-style:none;font-size:13px}
.tl-agent>summary::-webkit-details-marker,.tl-row>summary::-webkit-details-marker{display:none}
.tl-agent>summary:hover,.tl-row>summary:hover{background:var(--mist)}
.tl-icon{flex:none;width:18px;text-align:center;color:var(--muted-2);font-family:var(--mono)}
.tl-title{flex:none;font-weight:500;color:var(--ink);max-width:32ch;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tl-summary{flex:1;min-width:0;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px}
.tl-dur{flex:none;font-family:var(--mono);font-size:11.5px;color:var(--muted-2);font-variant-numeric:tabular-nums}
.tl-body{padding:0 12px 10px 40px}
.tl-children{margin-top:4px}
.tl-children .tl-row{margin-bottom:6px;background:var(--mist)}
.tl-steps>.tl-row:first-child{margin-top:4px}
.tl-subagents{margin-top:10px;padding-left:10px;border-left:2px solid var(--line-2)}
.tl-subagents .tl-agent{background:var(--mist)}
.tl-agent.is-failed{border-color:var(--negative)}
.tl-row.is-failed{border-color:var(--negative);background:var(--negative-soft)}
.tl-actions{margin-top:8px}
/* 长入参/长结果：展开后也不撑破页面 */
.tc-full{white-space:pre-wrap;word-break:break-word;max-height:320px;overflow:auto;background:var(--mist);border-radius:6px;padding:8px 10px;margin-top:6px;font-size:11.5px}
.mono-prompt{font-family:var(--mono);font-size:12px;line-height:1.6;white-space:pre;overflow-x:auto}
.week-pill.is-wide{width:auto;padding:0 14px;border-radius:999px;font-size:12px}

/* ---------- 表单 ---------- */
.form{display:grid;gap:16px}
.field{display:grid;gap:6px}
.field > label{font-size:12px;font-weight:500;color:var(--ink-2)}
.field .hint{font-size:11px;color:var(--muted-2)}
.inp,select.inp,textarea.inp{width:100%;padding:8px 12px;border:1px solid var(--line-2);border-radius:var(--radius-control);background:var(--card);font-size:13px;transition:border-color .12s,box-shadow .12s}
.inp::placeholder{color:var(--muted-2)}
.inp:focus,select.inp:focus,textarea.inp:focus{outline:none;border-color:var(--indigo);box-shadow:0 0 0 3px var(--indigo-soft)}
textarea.inp{min-height:80px;resize:vertical}
.field-row{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}
.form-actions{display:flex;gap:8px;justify-content:flex-end;margin-top:4px}

/* ---------- 按钮 ---------- */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:7px 14px;border-radius:var(--radius-control);border:1px solid var(--line-2);background:var(--card);color:var(--ink-2);font-size:13px;font-weight:500;transition:background .12s,border-color .12s,color .12s}
.btn:hover{background:var(--mist);border-color:#d1d5db;color:var(--ink)}
.btn.primary{background:var(--indigo);border-color:var(--indigo);color:#fff}
.btn.primary:hover{background:var(--indigo-dark);border-color:var(--indigo-dark)}
.btn.accent{background:var(--indigo);border-color:var(--indigo);color:#fff}
.btn.accent:hover{background:var(--indigo-dark);border-color:var(--indigo-dark)}
.btn.danger{color:var(--negative);border-color:#fecaca;background:var(--negative-soft)}
.btn.danger:hover{background:#fee2e2;border-color:#fca5a5}
.btn.quiet{border-color:transparent;background:transparent;color:var(--muted)}
.btn.quiet:hover{background:var(--mist);color:var(--ink)}
.btn.sm{padding:4px 10px;font-size:12px}
.btn.block{width:100%}

/* 标识类文本：单行截断，不因列窄折行 */
.truncate{display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kv dd.truncate{max-width:100%}
.kv dd .truncate{max-width:100%}

/* ---------- 其他 ---------- */
.flash{display:flex;gap:8px;align-items:flex-start;padding:10px 14px;border-radius:var(--radius-control);font-size:13px;margin-bottom:16px;border:1px solid}
.flash.ok{background:var(--positive-soft);border-color:#a7f3d0;color:#047857}
.flash.bad{background:var(--negative-soft);border-color:#fecaca;color:#b91c1c}
.note{background:var(--mist);border:1px solid var(--line-2);border-radius:var(--radius-control);padding:10px 12px;font-size:12px;color:var(--muted)}
/* 警示型说明：失效连接器引用这类「需要用户动手处理」的信息不能和普通灰底提示混在一起 */
.note.warn{background:var(--warning-soft);border-color:rgba(245,158,11,.35);color:#b45309}
.note code{font-family:var(--mono);font-size:11.5px;background:#fff;padding:1px 5px;border-radius:4px;border:1px solid var(--line-2)}
.empty{padding:32px 20px;text-align:center;color:var(--muted);font-size:13px}
.empty .em{font-size:14px;font-weight:500;color:var(--ink-2);display:block;margin-bottom:4px}
.kv{display:grid;grid-template-columns:116px minmax(0,1fr);gap:0 16px;font-size:13px;align-items:center}
.kv dt,.kv dd{min-height:32px;display:flex;align-items:center;padding:2px 0}
.kv dt{color:var(--muted);font-size:12px}
.kv dd{margin:0;min-width:0;color:var(--ink-2)}
.kv dd.mono{overflow-wrap:anywhere}
/* grid 项默认 min-width:auto，会被长文本撑开；这里强制可收缩，否则操作按钮被挤出可视区 */
.rows{display:grid;grid-template-columns:minmax(0,1fr)}
.rows > .row{min-width:0}
.row{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:12px 20px;border-bottom:1px solid var(--line);min-height:44px}
.row:last-child{border-bottom:0}
.row:hover{background:var(--mist)}
.row .t{min-width:0;flex:1 1 auto;overflow:hidden}
.row .t b{display:block;font-size:13px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.row .t small{display:block;font-size:11px;color:var(--muted-2);margin-top:1px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.row .t .cell-link{display:block;font-size:13px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* 行内操作区不参与压缩：否则长描述会把按钮挤出可视区 */
.row .row-actions{flex:none;display:flex;align-items:center;gap:6px;flex-wrap:nowrap}
.searchbar{display:flex;gap:8px;align-items:center;margin-bottom:16px;flex-wrap:wrap}
.searchbar .inp{max-width:280px}
.pager{display:flex;justify-content:space-between;align-items:center;padding:12px 20px;border-top:1px solid var(--line);font-size:12px;color:var(--muted)}
.avatar{width:26px;height:26px;border-radius:50%;background:var(--indigo-soft);display:inline-flex;align-items:center;justify-content:center;font-size:11px;font-weight:600;color:var(--indigo);flex:none}
.mob-bar{display:none}

/* 时间线 */
.timeline{display:grid;gap:0;padding:4px 0}
.tl-item{display:grid;grid-template-columns:9px minmax(0,1fr);gap:12px;padding:9px 20px}
.tl-item .bar{position:relative}
.tl-item .bar::before{content:"";position:absolute;left:3px;top:5px;width:6px;height:6px;border-radius:50%;background:var(--line-2)}
.tl-item .bar::after{content:"";position:absolute;left:5.5px;top:14px;bottom:-9px;width:1px;background:var(--line)}
.tl-item:last-child .bar::after{display:none}
.tl-item.accent .bar::before{background:var(--indigo)}
.tl-item .what{font-size:12.5px;color:var(--ink-2)}
.tl-item .when{font-size:11px;color:var(--muted-2)}

/* 日报分节 */
.section-list{display:grid;gap:16px}
.sec{border:1px solid var(--line-2);border-radius:var(--radius-card);overflow:hidden;background:var(--card)}
.sec-head{background:var(--mist);padding:10px 16px;font-size:12px;font-weight:600;color:var(--ink);border-bottom:1px solid var(--line-2);display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.sec-item{padding:12px 16px;border-bottom:1px solid var(--line)}
.sec-item:last-child{border-bottom:0}
.sec-item h4{font-size:13px;font-weight:600;margin-bottom:4px;color:var(--ink)}
.sec-item p{margin:0;font-size:12.5px;color:var(--muted);line-height:1.55}
.sec-item .ids{margin-top:6px;display:flex;gap:6px;flex-wrap:wrap}
/* 日报摘要：正文之前的一段概述，与正文视觉上区分开。 */
.brief-summary{margin:0 0 18px;padding:12px 14px;border-left:3px solid var(--indigo);background:var(--indigo-soft);border-radius:0 var(--radius-control) var(--radius-control) 0;font-size:13.5px;line-height:1.7;color:var(--ink-2)}

/* 日报正文：成稿要读得舒服，行宽与行距按长文排版，不按表格密度。 */
/* 日报正文：完整 Markdown 渲染后的排版。
   全局 reset 把 h1-h4 的 margin 清零了，这里必须逐个补回间距，
   否则小标题会紧贴下一段，整篇糊成一片。 */
.brief-body{max-width:72ch;font-size:14px;line-height:1.75;color:var(--ink-2)}
.brief-body > :first-child{margin-top:0}
.brief-body p{margin:0 0 14px}
.brief-body p:last-child{margin-bottom:0}

/* 小标题：与上文拉开、与自己的正文贴近 */
.brief-body h1,.brief-body h2,.brief-body h3,.brief-body h4,.brief-body h5,.brief-body h6{
  color:var(--ink);font-weight:600;line-height:1.45;letter-spacing:-0.01em}
.brief-body h1{font-size:19px;margin:26px 0 10px}
.brief-body h2{font-size:17px;margin:26px 0 10px}
.brief-body h3{font-size:15.5px;margin:22px 0 8px}
.brief-body h4,.brief-body h5,.brief-body h6{font-size:14px;margin:18px 0 8px}
.brief-body h1:first-child,.brief-body h2:first-child,.brief-body h3:first-child{margin-top:0}
/* 标题后面紧跟的段落不要额外上边距，但要有行距 */
.brief-body h1 + p,.brief-body h2 + p,.brief-body h3 + p,
.brief-body h4 + p,.brief-body h5 + p,.brief-body h6 + p{margin-top:0}

.brief-body a{color:var(--indigo);text-decoration:underline;text-underline-offset:2px;text-decoration-thickness:1px}
.brief-body a:hover{color:var(--indigo-dark)}

/* 列表 */
.brief-body ul,.brief-body ol{margin:0 0 14px;padding-left:22px}
.brief-body li{margin:0 0 6px}
.brief-body li:last-child{margin-bottom:0}
.brief-body ul ul,.brief-body ol ol,.brief-body ul ol,.brief-body ol ul{margin:6px 0 0}
.brief-body ul{list-style:disc}
.brief-body ol{list-style:decimal}

/* 引用 */
.brief-body blockquote{margin:0 0 14px;padding:2px 0 2px 14px;border-left:3px solid var(--line-2);color:var(--muted)}
.brief-body blockquote p{margin:0 0 8px}
.brief-body blockquote p:last-child{margin-bottom:0}

/* 行内代码与代码块 */
.brief-body code{font-family:var(--mono);font-size:12.5px;background:var(--mist);border:1px solid var(--line);
  border-radius:4px;padding:1px 5px;color:var(--ink)}
.brief-body pre{margin:0 0 14px;padding:12px 14px;background:var(--mist);border:1px solid var(--line);
  border-radius:var(--radius-control);overflow-x:auto}
.brief-body pre code{background:none;border:0;padding:0;font-size:12px;line-height:1.6;white-space:pre}

/* 分隔线与表格 */
.brief-body hr{margin:22px 0;border:0;border-top:1px solid var(--line-2)}
.brief-body table{margin:0 0 14px;border-collapse:collapse;width:100%;font-size:13px}
.brief-body th,.brief-body td{border:1px solid var(--line-2);padding:6px 10px;text-align:left;vertical-align:top}
.brief-body th{background:var(--mist);font-weight:600;color:var(--ink)}

/* 强调 */
.brief-body strong{font-weight:600;color:var(--ink)}
.brief-body em{font-style:italic}
.brief-body del{color:var(--muted-2)}

/* 图片不撑破容器 */
.brief-body img{max-width:100%;height:auto;border-radius:var(--radius-control)}

/* Agent 轨迹 */
.agent{border:1px solid var(--line-2);border-radius:var(--radius-card);margin-bottom:16px;overflow:hidden;background:var(--card)}
.agent:last-child{margin-bottom:0}
.agent-head{display:flex;gap:10px;align-items:center;justify-content:space-between;background:var(--mist);padding:10px 16px;border-bottom:1px solid var(--line-2);flex-wrap:wrap}
.agent-title{display:flex;gap:8px;align-items:center;font-size:13px;min-width:0;font-weight:500}
.agent-meta{display:flex;gap:8px;align-items:center;flex:none}
.agent-children{padding:12px 16px 4px 24px;background:var(--mist);border-top:1px solid var(--line-2)}
.steps{display:grid;gap:8px;padding:12px 16px}
.step{border:1px solid var(--line);border-radius:var(--radius-control);padding:10px 12px;background:var(--card)}
.step-head{display:flex;gap:8px;align-items:center;font-size:12.5px;flex-wrap:wrap;color:var(--ink-2)}
.step-seq{width:18px;height:18px;border-radius:50%;background:var(--mist);color:var(--muted);font-size:10.5px;font-weight:600;display:inline-flex;align-items:center;justify-content:center;flex:none;border:1px solid var(--line-2)}
.step-out{padding:8px 10px;margin-top:8px;font-size:11.5px;color:var(--muted);background:var(--mist);border-radius:6px;word-break:break-word}
.tc{margin-top:8px;padding:8px 10px;border:1px solid var(--line);border-radius:6px;background:var(--mist)}
.tc.bad{border-color:#fecaca;background:var(--negative-soft)}
.tc-head{display:flex;gap:7px;align-items:center;font-size:12px;flex-wrap:wrap}
.tc-line{display:flex;gap:6px;margin-top:5px;font-size:11.5px;min-width:0}
.tc-k{flex:none;color:var(--muted-2);min-width:28px}
.tc-v{color:var(--ink-2);word-break:break-word;min-width:0}
.tc-more{margin-top:5px;font-size:11.5px}
.tc-more>summary{cursor:pointer;display:flex;gap:6px;min-width:0;list-style:none}
.tc-more>summary::-webkit-details-marker{display:none}
.tc-more>summary::before{content:"▸";color:var(--muted-2);flex:none}
.tc-more[open]>summary::before{content:"▾"}
.tc-full{margin:8px 0 0;padding:10px;background:var(--card);border:1px solid var(--line-2);border-radius:6px;font-size:11px;white-space:pre-wrap;word-break:break-word;max-height:320px;overflow:auto;font-family:var(--mono)}


/* ---------- 模态框：原生 dialog ---------- */
.modal{
  border:0;padding:0;border-radius:var(--radius-card);background:var(--card);
  width:min(560px,calc(100vw - 32px));max-height:calc(100vh - 48px);
  box-shadow:0 20px 50px -12px rgba(17,24,39,.25);
  color:var(--ink);overflow:hidden;
}
.modal::backdrop{background:rgba(17,24,39,.45);backdrop-filter:blur(2px)}
.modal-form{display:flex;flex-direction:column;max-height:calc(100vh - 48px)}
.modal-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 20px;border-bottom:1px solid var(--line)}
.modal-head h2{font-size:16px;font-weight:600}
.modal-close{
  border:0;background:transparent;color:var(--muted);font-size:22px;line-height:1;
  width:32px;height:32px;border-radius:var(--radius-control);cursor:pointer;flex:none;
}
.modal-close:hover{background:var(--mist);color:var(--ink)}
.modal-body{padding:20px;display:grid;gap:16px;overflow-y:auto;flex:1}
.modal-foot{display:flex;justify-content:flex-end;gap:8px;padding:14px 20px;border-top:1px solid var(--line);background:var(--mist)}
@media(max-width:768px){
  .modal{width:calc(100vw - 16px);max-height:calc(100vh - 24px);margin:12px auto}
  .modal-head,.modal-body,.modal-foot{padding-left:16px;padding-right:16px}
}


/* ---------- 概览：状态分布网格与快捷入口 ---------- */
.status-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px 16px}
.status-cell{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:32px;font-size:13px}
.status-cell b{font-variant-numeric:tabular-nums;font-weight:600;color:var(--ink)}
.quick-links{display:flex;gap:8px;flex-wrap:wrap;margin-top:16px;padding-top:16px;border-top:1px solid var(--line)}



/* 表格行内操作 */
.row-actions{display:inline-flex;gap:6px;align-items:center}
/* 邀请码页：新码要一眼能抄走，用等宽大字 + 可换行 */
.invite-code{margin-top:4px;font-size:18px;font-weight:600;letter-spacing:.08em;color:var(--ink);word-break:break-all;background:var(--mist);border:1px solid var(--line-2);border-radius:var(--radius-control);padding:12px}
/* 用户页档位下拉：行内小控件，不撑高表格 */
.tier-form{display:inline-flex;gap:6px;align-items:center}
.inp.sm{padding:3px 6px;font-size:12px;height:28px}


/* ---------- 频道编辑器：时间选择器与多选下拉 ---------- */
.modal-wide{width:min(680px,calc(100vw - 32px))}
.time-grid{display:grid;gap:2px;border:1px solid var(--line-2);border-radius:var(--radius-control);padding:8px 12px}
.time-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-height:30px}
.time-row > label{width:36px;flex:none;font-size:12px;color:var(--muted)}
.time-list{display:flex;gap:6px;flex-wrap:wrap;flex:1;min-width:0}
.time-chip{display:inline-flex;align-items:center;gap:2px;flex:none}
.inp.time{width:auto;padding:4px 8px;font-size:12.5px;font-variant-numeric:tabular-nums}
.time-remove{
  border:0;background:transparent;color:var(--muted-2);
  font-size:15px;line-height:1;padding:0;
  width:22px;height:22px;min-width:22px;flex:0 0 22px;
  display:inline-flex;align-items:center;justify-content:center;
  border-radius:4px;cursor:pointer;
}
.time-remove:hover{background:var(--negative-soft);color:var(--negative)}
select.inp.multi{height:auto;min-height:64px;max-height:120px;padding:6px 8px}
select.inp.multi option{padding:3px 4px;border-radius:4px}


/* 连接器已选项：可移除标签 */
.chosen-tags{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px;min-height:24px}
.connector-tag{display:inline-flex;align-items:center;gap:4px;padding:3px 4px 3px 9px;border-radius:6px;background:var(--indigo-soft);color:var(--indigo);font-size:12px;font-weight:500;border:1px solid #ddd6fe}

/* ---------- 采集时间：闹钟式 ---------- */
.alarm{display:grid;gap:12px}
.alarm-list{display:grid;gap:6px}
.alarm-empty{padding:12px 14px;border:1px dashed var(--line-2);border-radius:var(--radius-control);color:var(--muted-2);font-size:12px;background:var(--mist)}
.alarm-row{display:flex;align-items:center;gap:10px;padding:9px 12px;border:1px solid var(--line-2);border-radius:var(--radius-control);background:var(--card)}
.alarm-time{font-family:var(--mono);font-size:15px;font-weight:600;font-variant-numeric:tabular-nums;color:var(--ink);min-width:52px}
.alarm-days{flex:1;font-size:12.5px;color:var(--muted);padding-left:4px}
.alarm-add{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.alarm-add .inp.time{width:130px;flex:none}
.alarm-error .alarm-add .inp.time{border-color:var(--negative);box-shadow:0 0 0 3px var(--negative-soft)}
.week-picker{display:flex;gap:4px;flex-wrap:wrap}
.week-pill{width:32px;height:32px;border-radius:50%;border:1px solid var(--line-2);background:var(--card);color:var(--muted);font-size:12px;font-weight:500;transition:background .12s,color .12s,border-color .12s;padding:0}
.week-pill:hover{border-color:var(--indigo);color:var(--indigo)}
.week-pill.is-on{background:var(--indigo);border-color:var(--indigo);color:#fff}
.alarm-hidden{display:none}

/* ---------- 连接器：胶囊 + 下拉 ---------- */
.connector-picker{display:grid;gap:8px}
.picker-row{position:relative}
.picker-menu{position:absolute;z-index:30;top:calc(100% + 6px);left:0;right:0;max-height:260px;overflow-y:auto;background:var(--card);border:1px solid var(--line-2);border-radius:var(--radius-control);box-shadow:var(--shadow-hover);padding:4px}
.picker-menu[hidden]{display:none}
.picker-item{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;padding:8px 10px;border:0;border-radius:6px;background:transparent;color:var(--ink-2);font-size:12.5px;text-align:left}
.picker-item:hover:not(:disabled){background:var(--mist);color:var(--ink)}
.picker-item:disabled{color:var(--muted-2);cursor:default}
.picker-item.is-picked{opacity:.5}
.picker-empty{padding:10px;color:var(--muted-2);font-size:12px}
.connector-hidden{display:none}
.tag-remove{border:0;background:transparent;color:inherit;font-size:14px;line-height:1;width:18px;height:18px;border-radius:4px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0}
.tag-remove:hover{background:rgba(99,102,241,.18)}

/* ---------- 响应式 ---------- */
@media(max-width:1200px){
  .shell{grid-template-columns:216px minmax(0,1fr)}
  .metrics{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media(max-width:1024px){
  .cols-main,.cols-2,.cols-3{grid-template-columns:minmax(0,1fr)}
  .metrics{grid-template-columns:repeat(2,minmax(0,1fr))}
  .content{padding:16px}
}
@media(max-width:768px){
  .shell{display:block}
  .sidebar{position:static;height:auto;width:auto;padding:12px;border-bottom:1px solid rgba(255,255,255,.08)}
  .side-brand{padding:0 4px 10px;margin-bottom:8px;border-bottom:0;display:flex;align-items:baseline;justify-content:space-between;gap:10px}
  .side-brand .tag{margin-top:0}
  .nav-toggle{display:inline-flex;align-items:center;justify-content:center;min-height:40px;padding:0 12px;border:1px solid rgba(255,255,255,.2);border-radius:8px;background:transparent;color:#fff;flex:none}
  .sidebar .nav-wrap,.sidebar .side-foot{display:none}
  .sidebar.nav-open .nav-wrap{display:block}
  .sidebar.nav-open .side-foot{display:flex}
  .nav-group{margin-bottom:8px}
  .nav-group + .nav-group{padding-top:8px;border-top:0;margin-top:0}
  .nav-label{display:none}
  .nav{display:flex;gap:4px;overflow-x:auto;padding-bottom:2px;-webkit-overflow-scrolling:touch}
  .nav a{height:36px;padding:0 12px;white-space:nowrap;flex:none;font-size:12.5px}
  .nav .count{display:none}
  .side-foot{margin-top:8px;padding:8px 4px 0;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px}
  .toolbar{padding:10px 16px;position:static}
  .toolbar .tb-title{font-size:13px}
  .content{padding:16px 12px 40px;max-width:100%}
  .page-head{margin-bottom:16px}
  h1{font-size:18px}
  .metrics{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-bottom:16px}
  .status-grid{grid-template-columns:minmax(0,1fr)}
  .metric{padding:14px}
  .metric .v{font-size:28px}
  .card-body,.card-pad{padding:14px}
  .card-head{padding:12px 14px}
  .stack,.cols-2,.cols-3,.cols-main{gap:12px}
  .field-row{grid-template-columns:minmax(0,1fr)}
  .time-row > label{width:100%}
  .alarm-add{display:grid;grid-template-columns:1fr;gap:8px}
  .alarm-add .inp.time{width:100%}
  .week-picker{justify-content:space-between}
  .week-pill{width:36px;height:36px}
  .modal-wide{width:calc(100vw - 16px)}
  .kv{grid-template-columns:96px minmax(0,1fr);gap:8px 12px}
  .row{padding:10px 14px;flex-wrap:wrap}
  /* 窄屏下卡片头部的操作按钮允许换行，避免被裁掉 */
  .card-head{flex-wrap:wrap;row-gap:8px}
  .card-head .btn{flex:none}
  .pager{flex-wrap:wrap;gap:8px}
  .steps{padding:10px 12px}
  .agent-children{padding:10px 10px 2px 12px}
  .tbl th{padding:0 14px}
  .tbl td{padding:0 14px}
  table.tbl{min-width:0;table-layout:auto}
  .tbl thead{display:none}
  .tbl tbody tr{display:block;border-bottom:1px solid var(--line-2);padding:6px 0}
  .tbl tbody tr:last-child{border-bottom:0}
  .tbl td{display:flex;justify-content:space-between;align-items:center;gap:12px;height:auto;padding:6px 14px;border-bottom:0;min-height:0;text-align:left!important}
  .tbl td::before{content:attr(data-label);font-size:11px;font-weight:500;letter-spacing:.04em;text-transform:uppercase;color:var(--muted-2);flex:none}
  .tbl td[data-empty="1"]{display:none}
}
@media(max-width:420px){
  .metrics{grid-template-columns:minmax(0,1fr)}
}
`;
