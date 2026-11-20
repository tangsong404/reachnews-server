import { styles } from "./css.mjs";

export function esc(value = "") {
  return String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

const STATE_BADGE = {
  published: ["ok", "已发布"],
  collecting: ["live", "采集中"],
  writing: ["live", "写作中"],
  queued: ["neutral", "排队中"],
  failed: ["bad", "失败"],
  missed: ["warn", "Missed"],
  cancelled: ["neutral", "已取消"],
};
export function stateBadge(state) {
  const [tone, label] = STATE_BADGE[state] || ["neutral", state || "未知"];
  return `<span class="badge ${tone}">${esc(label)}</span>`;
}

export function enabledBadge(on) {
  return on ? `<span class="badge ok">启用</span>` : `<span class="badge neutral">停用</span>`;
}

export function fmtTime(value, { short = false } = {}) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return esc(value);
  const p = n => String(n).padStart(2, "0");
  const base = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  return short ? base : `${base} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function shortId(id, head = 8) {
  if (!id) return "—";
  return `<span class="mono">${esc(String(id).slice(0, head))}…</span>`;
}

export function initials(name = "?") {
  const text = String(name).trim();
  return esc(text.slice(0, 1).toUpperCase() || "?");
}

const NAV = [
  {
    label: "概览",
    items: [{ href: "/admin", key: "overview", label: "总览" }],
  },
  {
    label: "内容",
    items: [
      { href: "/admin/channels", key: "channels", label: "频道", count: "channels" },
      { href: "/admin/briefs", key: "briefs", label: "日报", count: "briefs" },
      { href: "/admin/presets", key: "presets", label: "预设模板", count: "presets" },
    ],
  },
  {
    label: "运行",
    items: [
      { href: "/admin/runs", key: "runs", label: "运行记录", count: "runs" },
      { href: "/admin/connectors", key: "connectors", label: "连接器", count: "connectors" },
      { href: "/admin/providers", key: "providers", label: "模型", count: "providers" },
    ],
  },
  {
    label: "管理",
    items: [
      { href: "/admin/users", key: "users", label: "用户", count: "users" },
      { href: "/admin/pending", key: "pending", label: "待确认", count: "pending" },
      { href: "/admin/audit", key: "audit", label: "审计" },
      { href: "/admin/settings", key: "settings", label: "设置" },
    ],
  },
];

export function layout({ user, active, title, eyebrow = "", description = "", actions = "", body, counts = {}, crumbs = "" }) {
  const nav = NAV.map(group => `
      <div class="nav-group">
        <div class="nav-label">${esc(group.label)}</div>
        <div class="nav">
          ${group.items.map(item => {
            const c = item.count ? counts[item.count] : undefined;
            const current = item.key === active ? ' aria-current="page"' : "";
            return `<a href="${item.href}"${current}><span>${esc(item.label)}</span>${c === undefined ? "" : `<span class="count">${c}</span>`}</a>`;
          }).join("")}
        </div>
      </div>`).join("");

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="light">
<meta name="theme-color" content="#f6f4ef">
<title>${esc(title)} · Reach News</title>
<style>${styles}</style>
</head>
<body>
<div class="shell">
  <aside class="sidebar">
    <div class="side-brand">
      <span class="mark">Reach News</span>
      <span class="tag">Admin</span>
    </div>
    <nav class="nav" aria-label="主导航">${nav}</nav>
    <div class="side-foot">
      <div class="who"><span class="dot"></span>${esc(user.name)}</div>
      <form method="post" action="/admin/logout"><button class="btn quiet sm block">退出登录</button></form>
    </div>
  </aside>
  <main class="main">
    ${crumbs ? `<div class="crumbs">${crumbs}</div>` : ""}
    <header class="page-head">
      <div>
        ${eyebrow ? `<div class="eyebrow">${esc(eyebrow)}</div>` : ""}
        <h1>${esc(title)}</h1>
        ${description ? `<p>${esc(description)}</p>` : ""}
      </div>
      ${actions ? `<div class="head-actions">${actions}</div>` : ""}
    </header>
    ${body}
  </main>
</div>
</body>
</html>`;
}

export function flashes(ok, bad) {
  return [
    ok ? `<div class="flash ok" role="status">${esc(ok)}</div>` : "",
    bad ? `<div class="flash bad" role="alert">${esc(bad)}</div>` : "",
  ].join("");
}

export function emptyBlock(title, hint = "") {
  return `<div class="empty"><span class="em">${esc(title)}</span>${hint ? esc(hint) : ""}</div>`;
}

/**
 * 表格统一渲染：桌面端为常规表格，窄屏下每行自动降级为「标签 / 值」卡片。
 * 列定义 { label, cell, cls }；cell 返回已转义的安全 HTML。
 */
export function dataTable({ columns, rows, empty }) {
  if (!rows.length) return empty;
  return `<div class="tbl-wrap"><table class="tbl">
      <thead><tr>${columns.map(c => `<th>${esc(c.label)}</th>`).join("")}</tr></thead>
      <tbody>${rows
        .map(row => `<tr data-expandable="1">${columns
          .map(c => {
            const content = c.cell(row);
            const empty = c.optional && (content === "" || content === "—" || content === undefined || content === null);
            return `<td data-label="${esc(c.label)}"${c.cls ? ` class="${c.cls}"` : ""}${empty ? ' data-empty="1"' : ""}>${content}</td>`;
          })
          .join("")}</tr>`)
        .join("")}</tbody>
    </table></div>
    <script>
    (function(){
      var MOBILE = 760;
      function isMobile(){ return window.innerWidth <= MOBILE; }
      document.querySelectorAll('tr[data-expandable]').forEach(function(tr){
        tr.addEventListener('click', function(e){
          if (!isMobile()) return;
          if (e.target.closest('a,button,input,select,textarea,label')) return;
          tr.setAttribute('data-open', tr.getAttribute('data-open') === '1' ? '0' : '1');
        });
      });
      window.addEventListener('resize', function(){
        if (!isMobile()) document.querySelectorAll('tr[data-expandable]').forEach(function(tr){ tr.removeAttribute('data-open'); });
      });
    })();
    </script>`;
}

export function pager(rows, basePath, params = {}) {
  const q = new URLSearchParams(params);
  const next = rows.nextCursor;
  const hasPrev = q.has("cursor");
  if (!next && !hasPrev) return "";
  q.delete("cursor");
  const prevHref = `${basePath}${q.toString() ? `?${q}` : ""}`;
  const q2 = new URLSearchParams(params);
  q2.set("cursor", next || "");
  const nextHref = `${basePath}?${q2}`;
  return `<div class="pager">
      <span>共 ${rows.items.length} 条本页记录</span>
      <span style="display:flex;gap:8px">
        ${hasPrev ? `<a class="btn sm" href="${esc(prevHref)}">上一页</a>` : ""}
        ${next ? `<a class="btn sm" href="${esc(nextHref)}">下一页</a>` : ""}
      </span>
    </div>`;
}

export function loginPage(error = "", { needsBootstrap = false } = {}) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="theme-color" content="#f6f4ef">
<title>登录 · Reach News 管理后台</title>
<style>${styles}</style>
</head>
<body class="login-page">
  <main class="login-card">
    <div class="login-brand"><span class="mark">Reach News</span><span class="tag">Admin</span></div>
    <div class="card card-pad">
      <h1>登录管理后台</h1>
      <p class="sub">使用管理员账号登录。密码以 bcrypt 哈希保存，不会在任何页面回显。</p>
      ${error ? `<div class="flash bad" role="alert">${esc(error)}</div>` : ""}
      ${
        needsBootstrap
          ? `<div class="note" style="margin-bottom:14px">系统还没有可登录的账号。请先在服务器执行 <code>npm run bootstrap:admin</code> 创建管理员。</div>`
          : ""
      }
      <form method="post" action="/admin/login" class="form">
        <div class="field">
          <label for="username">用户名</label>
          <input class="inp" id="username" name="username" type="text" autocomplete="username" required placeholder="管理员账号" autofocus>
        </div>
        <div class="field">
          <label for="password">密码</label>
          <input class="inp" id="password" name="password" type="password" autocomplete="current-password" required placeholder="密码">
        </div>
        <button class="btn primary block">进入后台</button>
      </form>
    </div>
    <p class="login-foot">会话 7 天有效 · 手机 API 使用独立的 Bearer Token</p>
  </main>
</body>
</html>`;
}
