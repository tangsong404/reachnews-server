export const styles = `
*,*::before,*::after{box-sizing:border-box}
:root{
  --paper:#f6f4ef;
  --surface:#fffefb;
  --surface-2:#faf8f3;
  --ink:#191817;
  --ink-2:#403d38;
  --muted:#7c776e;
  --line:#e4dfd5;
  --line-strong:#d3cdc0;
  --accent:#b4451f;
  --accent-soft:#fdf0ea;
  --ok:#1f6b4f;
  --ok-soft:#e9f4ee;
  --warn:#8a5a12;
  --warn-soft:#fdf3e0;
  --bad:#a3243c;
  --bad-soft:#fcecef;
  --radius:10px;
  --shadow:0 1px 2px rgba(25,24,23,.05),0 8px 24px -16px rgba(25,24,23,.22);
  --sans:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",Roboto,Helvetica,Arial,sans-serif;
  --serif:"Iowan Old Style","Palatino Linotype",Palatino,Georgia,"Songti SC","Noto Serif CJK SC",serif;
  --mono:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,monospace;
}
html,body{margin:0;padding:0}
body{
  background:var(--paper);color:var(--ink);
  font-family:var(--sans);font-size:14px;line-height:1.55;
  -webkit-font-smoothing:antialiased;
}
a{color:inherit;text-decoration:none}
h1,h2,h3,h4{margin:0;font-weight:600;letter-spacing:-.01em}
h1{font-family:var(--serif);font-size:26px;font-weight:600;letter-spacing:-.02em}
h2{font-size:15px}
h3{font-size:13px}
button{font:inherit;cursor:pointer}
input,select,textarea{font:inherit;color:inherit}

/* ---------- login ---------- */
.login-page{min-height:100vh;display:grid;place-items:center;padding:24px;background:
  radial-gradient(1100px 520px at 50% -20%,#efe9dd 0%,transparent 60%),var(--paper)}
.login-card{width:100%;max-width:392px}
.login-brand{display:flex;align-items:baseline;gap:10px;margin-bottom:26px}
.login-brand .mark{font-family:var(--serif);font-size:22px;font-weight:600;letter-spacing:-.03em}
.login-brand .tag{font-size:11px;text-transform:uppercase;letter-spacing:.14em;color:var(--muted)}
.login-card .card{padding:26px}
.login-card h1{font-size:22px;margin-bottom:6px}
.login-card .sub{color:var(--muted);font-size:13px;margin:0 0 22px}
.login-foot{margin-top:18px;text-align:center;font-size:12px;color:var(--muted)}

/* ---------- app shell ---------- */
.shell{display:grid;grid-template-columns:236px minmax(0,1fr);min-height:100vh}
.sidebar{
  border-right:1px solid var(--line);background:var(--surface-2);
  position:sticky;top:0;height:100vh;display:flex;flex-direction:column;
  padding:20px 14px;
}
.side-brand{padding:0 8px 20px;border-bottom:1px solid var(--line);margin-bottom:14px}
.side-brand .mark{display:block;font-family:var(--serif);font-size:19px;letter-spacing:-.03em}
.side-brand .tag{font-size:10px;letter-spacing:.15em;text-transform:uppercase;color:var(--muted)}
.nav-group{margin-bottom:6px}
.nav-label{font-size:10px;letter-spacing:.13em;text-transform:uppercase;color:#a49e93;padding:14px 10px 6px}
.nav a{
  display:flex;align-items:center;justify-content:space-between;gap:8px;
  padding:7px 10px;border-radius:7px;color:var(--ink-2);font-size:13px;
}
.nav a:hover{background:#efece4;color:var(--ink)}
.nav a[aria-current="page"]{background:var(--surface);color:var(--ink);font-weight:600;box-shadow:var(--shadow)}
.nav .count{font-size:11px;color:var(--muted);font-variant-numeric:tabular-nums}
.nav a[aria-current="page"] .count{color:var(--accent)}
.side-foot{margin-top:auto;padding:12px 10px 0;border-top:1px solid var(--line);display:grid;gap:8px}
.who{font-size:12px;color:var(--muted);display:flex;align-items:center;gap:7px}
.dot{width:6px;height:6px;border-radius:50%;background:var(--ok);flex:none}

/* ---------- main ---------- */
.main{min-width:0;padding:26px clamp(18px,3.4vw,44px) 64px}
.page-head{display:flex;align-items:flex-start;justify-content:space-between;gap:18px;flex-wrap:wrap;margin-bottom:22px}
.page-head .eyebrow{font-size:11px;letter-spacing:.13em;text-transform:uppercase;color:var(--accent);font-weight:600;margin-bottom:5px}
.page-head p{margin:6px 0 0;color:var(--muted);font-size:13px;max-width:60ch}
.head-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.crumbs{font-size:12px;color:var(--muted);margin-bottom:10px;display:flex;gap:7px;align-items:center;flex-wrap:wrap}
.crumbs a:hover{color:var(--accent)}

/* ---------- cards ---------- */
.card{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow);min-width:0;overflow:hidden}
.card-pad{padding:18px}
.card-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 18px;border-bottom:1px solid var(--line)}
.card-head h2{font-size:13px;letter-spacing:.02em}
.card-head .meta{font-size:12px;color:var(--muted)}
.card-body{padding:18px}
.card-body.tight{padding:0}
.stack{display:grid;gap:16px}
.cols-2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;align-items:start}
.cols-3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}
.cols-main{display:grid;grid-template-columns:minmax(0,1.7fr) minmax(0,1fr);gap:16px;align-items:start}

/* ---------- metrics ---------- */
.metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin-bottom:18px}
.metric{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);padding:14px 16px}
.metric .k{font-size:11px;letter-spacing:.09em;text-transform:uppercase;color:var(--muted)}
.metric .v{font-family:var(--serif);font-size:28px;line-height:1.15;margin-top:4px;font-variant-numeric:tabular-nums}
.metric .d{font-size:11px;color:var(--muted);margin-top:2px}

/* ---------- table ---------- */
.tbl-wrap{overflow-x:auto;max-width:100%}
table.tbl{width:100%;border-collapse:collapse;min-width:520px}
.tbl th{
  text-align:left;font-size:10px;letter-spacing:.1em;text-transform:uppercase;
  color:var(--muted);font-weight:600;padding:9px 18px;border-bottom:1px solid var(--line);
  white-space:nowrap;background:var(--surface-2);
}
.tbl td{padding:11px 18px;border-bottom:1px solid #efece5;vertical-align:middle;font-size:13px}
.tbl tbody tr:last-child td{border-bottom:0}
.tbl tbody tr:hover{background:var(--surface-2)}
.tbl a.cell-link{font-weight:600}
.tbl a.cell-link:hover{color:var(--accent)}
.mono{font-family:var(--mono);font-size:11.5px;color:var(--muted);overflow-wrap:anywhere;word-break:break-word}
.nowrap{white-space:nowrap}

/* ---------- badges ---------- */
.badge{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;border:1px solid transparent;white-space:nowrap}
.badge::before{content:"";width:5px;height:5px;border-radius:50%;background:currentColor;opacity:.8}
.badge.neutral{background:#f0ede6;color:#6a655c;border-color:#e2ddd2}
.badge.ok{background:var(--ok-soft);color:var(--ok);border-color:#cfe6da}
.badge.warn{background:var(--warn-soft);color:var(--warn);border-color:#f0e0c2}
.badge.bad{background:var(--bad-soft);color:var(--bad);border-color:#f2d3da}
.badge.live{background:var(--accent-soft);color:var(--accent);border-color:#f4d8cc}
.pill{display:inline-block;padding:1px 7px;border-radius:5px;background:#f0ede6;font-size:11px;color:#6a655c;font-family:var(--mono)}

/* ---------- forms ---------- */
.form{display:grid;gap:12px}
.field{display:grid;gap:5px}
.field > label{font-size:12px;font-weight:600;color:var(--ink-2)}
.field .hint{font-size:11px;color:var(--muted)}
.inp,select.inp,textarea.inp{
  width:100%;padding:8px 10px;border:1px solid var(--line-strong);border-radius:7px;
  background:var(--surface);transition:border-color .12s,box-shadow .12s;
}
.inp:focus,select.inp:focus,textarea.inp:focus{
  outline:none;border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft);
}
textarea.inp{min-height:78px;resize:vertical}
.field-row{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.form-actions{display:flex;gap:8px;justify-content:flex-end;margin-top:4px}

/* ---------- buttons ---------- */
.btn{
  display:inline-flex;align-items:center;justify-content:center;gap:6px;
  padding:7px 13px;border-radius:7px;border:1px solid var(--line-strong);
  background:var(--surface);color:var(--ink);font-size:13px;font-weight:600;
  transition:background .12s,border-color .12s,transform .06s;
}
.btn:hover{background:var(--surface-2);border-color:#c3bcae}
.btn:active{transform:translateY(1px)}
.btn.primary{background:var(--ink);border-color:var(--ink);color:#fff}
.btn.primary:hover{background:#2b2926;border-color:#2b2926}
.btn.accent{background:var(--accent);border-color:var(--accent);color:#fff}
.btn.accent:hover{background:#9d3a1a;border-color:#9d3a1a}
.btn.danger{color:var(--bad);border-color:#e7c9d0;background:var(--bad-soft)}
.btn.quiet{border-color:transparent;background:transparent}
.btn.quiet:hover{background:#efece4}
.btn.sm{padding:4px 9px;font-size:12px}
.btn.block{width:100%}

/* ---------- misc ---------- */
.flash{display:flex;gap:9px;align-items:flex-start;padding:10px 13px;border-radius:8px;font-size:13px;margin-bottom:16px;border:1px solid}
.flash.ok{background:var(--ok-soft);border-color:#cfe6da;color:#17563f}
.flash.bad{background:var(--bad-soft);border-color:#f2d3da;color:#8a1c31}
.empty{padding:30px 18px;text-align:center;color:var(--muted);font-size:13px}
.empty .em{font-family:var(--serif);font-size:15px;color:var(--ink-2);display:block;margin-bottom:3px}
.kv{display:grid;grid-template-columns:112px minmax(0,1fr);gap:9px 14px;font-size:13px}
.kv dt{color:var(--muted);font-size:12px}
.kv dd{margin:0;min-width:0;overflow-wrap:anywhere}
.rows{display:grid}
.row{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:11px 18px;border-bottom:1px solid #efece5}
.row:last-child{border-bottom:0}
.row:hover{background:var(--surface-2)}
.row .t{min-width:0;flex:1}
.row .t b{display:block;font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.row .t small{color:var(--muted);font-size:11.5px;display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.row > div:last-child{flex:none}
.note{font-size:12px;color:var(--muted);background:var(--surface-2);border:1px solid var(--line);border-radius:8px;padding:10px 12px}
.timeline{display:grid;gap:0;padding:4px 0}
.tl-item{display:grid;grid-template-columns:9px minmax(0,1fr);gap:12px;padding:9px 18px}
.tl-item .bar{position:relative}
.tl-item .bar::before{content:"";position:absolute;left:3px;top:5px;width:6px;height:6px;border-radius:50%;background:var(--line-strong)}
.tl-item .bar::after{content:"";position:absolute;left:5.5px;top:14px;bottom:-9px;width:1px;background:var(--line)}
.tl-item:last-child .bar::after{display:none}
.tl-item.accent .bar::before{background:var(--accent)}
.tl-item .what{font-size:12.5px}
.tl-item .when{font-size:11px;color:var(--muted)}
.section-list{display:grid;gap:12px}
.sec{border:1px solid var(--line);border-radius:8px;overflow:hidden}
.sec-head{background:var(--surface-2);padding:9px 13px;font-size:12px;font-weight:600;border-bottom:1px solid var(--line)}
.sec-item{padding:11px 13px;border-bottom:1px solid #f1eee7}
.sec-item:last-child{border-bottom:0}
.sec-item h4{font-size:13px;margin-bottom:3px}
.sec-item p{margin:0;font-size:12.5px;color:var(--ink-2)}
.sec-item .ids{margin-top:5px;display:flex;gap:5px;flex-wrap:wrap}
.searchbar{display:flex;gap:8px;align-items:center;margin-bottom:14px;flex-wrap:wrap}
.searchbar .inp{max-width:280px}
.pager{display:flex;justify-content:space-between;align-items:center;padding:11px 18px;border-top:1px solid var(--line);font-size:12px;color:var(--muted)}
.avatar{width:26px;height:26px;border-radius:50%;background:#e9e4d9;display:inline-flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;color:#6a655c;flex:none}
.mob-bar{display:none}

@media(max-width:1080px){
  .shell{grid-template-columns:196px minmax(0,1fr)}
  .cols-main,.cols-3{grid-template-columns:minmax(0,1fr)}
  .metrics{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media(max-width:760px){
  .shell{display:block}
  .sidebar{position:static;height:auto;border-right:0;border-bottom:1px solid var(--line);padding:12px 12px 0}
  .side-brand{padding:0 4px 10px;margin-bottom:8px;border-bottom:0;display:flex;align-items:baseline;justify-content:space-between;gap:10px}
  .side-brand .mark{font-size:16px}
  .nav{display:flex;flex-wrap:wrap;gap:4px;padding-bottom:10px}
  .nav-group{display:contents}
  .nav-label{display:none}
  .nav a{white-space:nowrap;padding:6px 10px;font-size:12.5px;border-radius:6px;background:#f0ede6}
  .nav a[aria-current="page"]{box-shadow:none;background:var(--ink);color:#fff}
  .nav a[aria-current="page"] .count{color:#fff}
  .nav .count{display:none}
  .side-foot{display:none}
  .main{padding:18px 13px 54px}
  h1{font-size:21px}
  .page-head{margin-bottom:16px;gap:12px}
  .page-head p{font-size:12.5px}
  .head-actions{width:100%}
  .head-actions .btn{flex:1}
  .metrics{grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}
  .metric{padding:11px 12px}
  .metric .v{font-size:23px}
  .cols-2{grid-template-columns:minmax(0,1fr)}
  .field-row{grid-template-columns:minmax(0,1fr)}
  .card-pad,.card-body{padding:14px}
  .card-head{padding:12px 14px}
  .tbl th,.tbl td{padding:9px 13px}
  .tbl{min-width:460px}
  /* 窄屏：表格行降级为标签/值卡片，避免横向滚动 */
  .tbl-wrap{overflow:visible}
  table.tbl{min-width:0;display:block}
  .tbl thead{display:none}
  .tbl tbody{display:block}
  .tbl tbody tr{display:block;padding:12px 14px;border-bottom:1px solid #efece5}
  .tbl tbody tr:last-child{border-bottom:0}
  /* 窄屏：每行压缩为「主信息 + 展开」两行，详情按需展开 */
  .tbl tbody td{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:3px 0;border:0;text-align:right;font-size:13px}
  .tbl tbody td::before{content:attr(data-label);font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);flex:none;text-align:left}
  .tbl tbody td[data-empty="1"]{display:none}
  .tbl tbody td .btn{min-height:32px;padding:5px 11px;font-size:12px}
  /* 默认只显示前 3 列，其余折叠 */
  .tbl tbody td:nth-child(n+4):not([data-empty="1"]){display:none}
  .tbl tbody tr[data-open="1"] td{display:flex !important}
  .tbl tbody tr{position:relative;padding-right:34px}
  .tbl tbody tr[data-expandable="1"]::after{content:"›";position:absolute;right:14px;top:13px;color:var(--muted);font-size:16px;transform:rotate(90deg);transition:transform .15s}
  .tbl tbody tr[data-open="1"]::after{transform:rotate(-90deg)}
  .tbl tbody tr[data-expandable="1"]{cursor:pointer}
  .row,.tl-item{padding:10px 14px}
  .kv{grid-template-columns:88px minmax(0,1fr);gap:7px 10px}
  .form-actions{position:sticky;bottom:0;background:linear-gradient(transparent,var(--paper) 34%);padding-top:10px}
  .form-actions .btn{flex:1}
  /* 移动端触控目标：不小于 40px */
  .btn,.btn.sm{min-height:40px;padding:9px 14px;font-size:13px}
  .btn.quiet.sm,.btn.sm{min-height:40px}
  .searchbar .btn{min-height:38px}
  .head-actions .btn{min-height:40px}
}
`;
