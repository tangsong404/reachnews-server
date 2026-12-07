# Admin console: Data Dense restyle — brief

## Goal

把 Reach News 管理后台（`src/admin/*`，服务端渲染）从现有的 StyleKit Dashboard
Layout 视觉体系（深色侧栏、Indigo 强调色、12px 圆角、阴影）整体换成 StyleKit
**Data Dense** 风格（浅色、高密度），并在换肤的同时落地 2026-12-03 两次评审
（视觉评审 3/10 + 18 条人机交互问题）里属于后台交互与 UI 的整改项。

参考：`~/workspace/reachnews-server-data-dense.md`（StyleKit Data Dense 完整规格），
`~/workspace/reachnews-fix-list.md`（P0–P3 + 18 条交互问题），
`~/workspace/reachnews-launch-blockers.md`（7 项上线前必修）。

## Scope

- 只动 `tangsong404/reachnews-server` 这一个仓库，只动管理后台。
- 主要文件：`src/admin/css.mjs`（设计令牌 + 全部样式）、`src/admin/layout.mjs`、
  `src/admin/pages.mjs`、`src/admin/environment-page.mjs`。
- 最小的例外（均在 brief 里记下，属后台行为而非新功能）：
  - `src/server.mjs`：`/admin/channels/new` 路由错误（命中频道详情路由返回“找不到这个频道”+登录表单）
    改为重定向到频道列表并自动打开新建弹窗；未知后台路径改走壳内 404 页；
    改 tier 时若档位未变，给出诚实反馈且不写审计。
  - `src/connector-credentials.mjs` 的 `maskValue`：由“保留末 4 位”改为全掩码（`••••••••`），
    与环境变量页“不回显明文或末尾字符”的既有做法一致。
  - `src/captcha.mjs` 的 `saveCaptchaConfig`：Site Key 留空表示不修改（与 secret 字段一致），
    否则把输入框改成空值密码框会把已存的 Key 清空。
- 不改：任何后端业务逻辑与 API、路由（除上述两处修 bug）、不新增页面、
  不动 Ask/agent/采集/调度、不部署、不合并。

## Data Dense 要点（完整规格见参考文件）

- 浅色主题：白 `#ffffff` + 行底 `#f8fafc`，墨 `#1e293b`，灰 `#64748b`，
  主蓝 `#3b82f6`，危险 `#ef4444`，成功 `#22c55e`。
- Inter 10–12px（最大 18px），10px 大写标签；JetBrains Mono 用于数字/ID/时间戳，
  `tabular-nums`，数值右对齐。
- 4px 间距单位；表格行 28px、表头 32px；圆角全部 4px；无阴影、无渐变；
  192px 左栏；页面上限 1600px；卡片内边距 12px；按钮高 24px；
  状态标签 10px、10% 底色 + 实色文字（不只用颜色区分）。

## 用户已定事项（覆盖 capability spec 的部分条款，见 change spec 顶部修订块）

- `dashboard-layout-visual` 指定的 Dashboard Layout（深色侧栏、Indigo、12px 圆角、阴影、
  表格行高 ≥40px、KPI 三项）由 Data Dense 取代。
- `density-and-text-fit` 的卡片内边距 20px 改为 12px；KV 行高由 ≤36px 收紧为 28px。
- `invite-code-management` 的“完整码只显示一次、列表只给前缀”改为：
  **未使用**的码在列表里可查看完整码值并复制；已使用/已作废的仍只显示前缀；
  审计日志仍只记前缀。这是上线 blocker 第 7 项的决定，属有意的 trade-off。
- `verify-admin.mjs` 的移动端触控目标检查由 30px 改为 24px（Data Dense 按钮高度），
  检查本身保留，阈值变更在脚本注释里写明原因。
- 密钥轮换不在代码里做：Site Key 与 SMTP 密码即使已在页面上暴露过，也只在代码里
  全掩码；轮换本身是运维动作，留给用户决定。

## 整改范围（按评审清单）

- P0：Site Key 全掩码（密码框、留空不改）、SMTP 密码全掩码（去掉末 4 位回显）、
  删除“运行环境”卡片里的 SQLite 路径等调试信息。
- P1：删除/作废按钮降级（不再是页面上最醒目的实心粉色 pill）；危险操作加确认；
  修复 `/admin/channels/new` 路由 bug；邀请码完整显示 + 复制；频道 ID 截断加复制；
  已删除用户行状态清晰。
- P2：每页只印一次标题；日报行截断 + 搜索/排序/分页；运行记录分页 + 状态筛选
  芯片译成中文；仪表盘统计卡重做（无大片留白、“Missed”译成中文、失败按原因
  分类而不是六个相同红色 pill）。
- P3：导航图标 + 可读徽标；新建频道弹窗尺寸；登录页品牌；设置页按钮统一；
  500px 移动端表格。
- HCI 严重/高：邀请码作废确认；禁止删除当前登录的 admin 账号（服务端已有
  `cannot_delete_self`/`last_admin` 保护，UI 上隐藏/禁用并说明）；订阅者弹窗
  只读展示，“取消公开”降级为普通操作且只在频道详情页经确认执行；
  邀请码生成后仍可找回；未保存改动保护；空操作有反馈；成功提示诚实
  （`?ok=` 横幅不再谎报未发生的改动）；失败原因用人话写；必填项有可见标记；
  列表有搜索/排序/分页；状态文案译成中文；筛选状态在点侧栏导航后保留。

## Non-goals

- 不改任何业务语义与 API 契约；不加新页面；不改手机端 API；不做密钥轮换；
  不改 Ask/agent/采集/调度；不合并、不部署。

## Delivery

- 分支 `feat/admin-data-dense`（自 master 快照 `4743cd58`），提交分支 + PR 到 `master`，
  PR 标题 “Admin console: Data Dense restyle”。不合并、不部署。
- PR 已提交：#1（https://github.com/tangsong404/reachnews-server/pull/1，由父代理提交），
  验收 A1–A23 已全部标为 passed（见 comet-state.yaml）。
- 推送只走 `~/workspace/reachnews-server-push-server.py`（Git Data API），
  一次逻辑提交推一次，推完验证。
- 验收：`npm test` 保持通过（admin 两文件 31 项基线全绿；全量基线 526 通过、
  75 项失败均为本机环境原因，与本次改动无关）；本地起服务 + `scripts/verify-admin.mjs`
  （playwright-core + `/opt/meta-chromium/chrome`）做页面验收与前后截图对比。
