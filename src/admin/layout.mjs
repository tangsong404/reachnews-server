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
    label: "数据",
    items: [
      { href: "/admin/channels", key: "channels", label: "频道", count: "channels" },
      { href: "/admin/briefs", key: "briefs", label: "日报", count: "briefs" },
      { href: "/admin/runs", key: "runs", label: "运行记录", count: "runs" },
      { href: "/admin/users", key: "users", label: "用户", count: "users" },
    ],
  },
  {
    label: "配置",
    items: [
      { href: "/admin/providers", key: "providers", label: "模型", count: "providers" },
      { href: "/admin/connectors", key: "connectors", label: "连接器", count: "connectors" },
      { href: "/admin/settings", key: "settings", label: "设置" },
      { href: "/admin/pending", key: "pending", label: "待确认", count: "pending" },
      { href: "/admin/audit", key: "audit", label: "审计" },
    ],
  },
];

/**
 * 模态框：用原生 <dialog> 承载表单，页面上只留触发按钮。
 * 自带焦点管理、Esc 关闭、遮罩点击关闭；不依赖任何前端框架。
 */
export function modalButton({ id, label, variant = "primary" }) {
  return `<button type="button" class="btn ${variant}" data-modal-open="${esc(id)}">${esc(label)}</button>`;
}

export function modal({ id, title, body, submitLabel = "保存", formAction, formMethod = "post" }) {
  return `<dialog class="modal" id="${esc(id)}" aria-labelledby="${esc(id)}-title">
    <form method="${esc(formMethod)}" action="${esc(formAction)}" class="modal-form">
      <div class="modal-head">
        <h2 id="${esc(id)}-title">${esc(title)}</h2>
        <button type="button" class="modal-close" data-modal-close aria-label="关闭">×</button>
      </div>
      <div class="modal-body">${body}</div>
      <div class="modal-foot">
        <button type="button" class="btn" data-modal-close>取消</button>
        <button class="btn primary">${esc(submitLabel)}</button>
      </div>
    </form>
  </dialog>`;
}

/** 所有页面共用：打开/关闭、遮罩点击、Esc、焦点回位。 */
const MODAL_SCRIPT = `<script>
(function(){
  function closeDialog(dialog){
    if (dialog.open) dialog.close();
    var trigger = dialog.__trigger;
    if (trigger) { trigger.focus(); dialog.__trigger = null; }
  }
  document.querySelectorAll("[data-modal-open]").forEach(function(btn){
    btn.addEventListener("click", function(){
      var dialog = document.getElementById(btn.getAttribute("data-modal-open"));
      if (!dialog) return;
      dialog.__trigger = btn;
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
      var first = dialog.querySelector("input:not([type=hidden]), select, textarea");
      if (first) first.focus();
    });
  });
  document.querySelectorAll("dialog.modal").forEach(function(dialog){
    dialog.querySelectorAll("[data-modal-close]").forEach(function(btn){
      btn.addEventListener("click", function(){ closeDialog(dialog); });
    });
    // 点遮罩关闭：点击目标是 dialog 本身（面板之外）时关闭
    dialog.addEventListener("click", function(e){
      if (e.target === dialog) closeDialog(dialog);
    });
    dialog.addEventListener("cancel", function(e){ e.preventDefault(); closeDialog(dialog); });
    dialog.addEventListener("close", function(){
      var trigger = dialog.__trigger;
      if (trigger) { trigger.focus(); dialog.__trigger = null; }
    });
  });
  // 采集时间：按天增删 time 输入。
  // 页面上可能有多个频道编辑器弹窗，必须从按钮所在的那一行就近取容器，不能全局 querySelector。
  document.querySelectorAll("[data-add-time]").forEach(function(btn){
    btn.addEventListener("click", function(){
      var day = btn.getAttribute("data-add-time");
      var row = btn.closest(".time-row");
      var list = row ? row.querySelector('.time-list[data-day="' + day + '"]') : null;
      if (!list) return;
      var chip = document.createElement("span");
      chip.className = "time-chip";
      chip.innerHTML = '<input class="inp time" type="time" name="sched_' + day + '">' +
        '<button type="button" class="time-remove" data-remove-time="' + day + '" aria-label="删除">×</button>';
      list.appendChild(chip);
      chip.querySelector("input").focus();
    });
  });
  document.addEventListener("click", function(e){
    var rmTime = e.target.closest("[data-remove-time]");
    if (rmTime) {
      var chip = rmTime.closest(".time-chip");
      if (chip) chip.remove();
      return;
    }
    // 移除已选连接器：同步取消 select 里对应 option 的选中，并移除标签。
    var rmConn = e.target.closest("[data-remove-connector]");
    if (rmConn) {
      var connectorId = rmConn.getAttribute("data-remove-connector");
      var dialog = rmConn.closest("dialog");
      var select = dialog ? dialog.querySelector('select[name="connectorIds"]') : null;
      if (select) {
        var opt = select.querySelector('option[value="' + connectorId + '"]');
        if (opt) opt.selected = false;
      }
      var tag = rmConn.closest(".connector-tag");
      if (tag) tag.remove();
      var wrapEl = dialog ? dialog.querySelector(".chosen-tags") : null;
      if (wrapEl && !wrapEl.querySelector(".connector-tag")) {
        wrapEl.innerHTML = '<span class="meta">未选择连接器</span>';
      }
    }
  });
})();
</script>`;

export function layout({ user, active, title, eyebrow = "", description = "", actions = "", body, counts = {}, crumbs = "", reopen = null }) {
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

  const activeLabel = NAV.flatMap(group => group.items).find(item => item.key === active)?.label || title;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="light">
<meta name="theme-color" content="#111827">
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
    <div class="nav-wrap">${nav}</div>
    <div class="side-foot">
      <div class="who"><span class="dot"></span>${esc(user.name)}</div>
      <form method="post" action="/admin/logout"><button class="btn quiet sm block">退出登录</button></form>
    </div>
  </aside>
  <main class="main">
    <div class="toolbar">
      <div class="tb-title">${esc(activeLabel)}</div>
      <div class="tb-right">
        <span class="tb-user"><span class="avatar">${esc(initials(user.name))}</span>${esc(user.name)}</span>
      </div>
    </div>
    <div class="content">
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
    </div>
  </main>
</div>
${MODAL_SCRIPT}
${reopen ? `<script>
(function(){
  // 表单提交失败后带回 reopen 参数：重新打开对应弹窗并聚焦第一个输入框。
  var dialog = document.getElementById(${JSON.stringify(reopen)});
  if (!dialog) return;
  if (typeof dialog.showModal === "function") dialog.showModal();
  else dialog.setAttribute("open", "");
  var first = dialog.querySelector("input:not([type=hidden]), select, textarea");
  if (first) { first.focus(); if (first.select && first.type === "text") first.select(); }
})();
</script>` : ""}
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
<meta name="theme-color" content="#111827">
<title>登录 · Reach News 管理后台</title>
<style>${styles}</style>
</head>
<body class="login-page">
  <main class="login-card">
    <div class="login-brand"><span class="mark">Reach News</span><span class="tag">Admin</span></div>
    <div class="card card-pad">
      <h1>登录管理后台</h1>
      ${error ? `<div class="flash bad" role="alert">${esc(error)}</div>` : ""}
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
  </main>
</body>
</html>`;
}
