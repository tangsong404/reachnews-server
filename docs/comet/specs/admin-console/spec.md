# 管理员后台与生产验收规格

## Requirement: 管理员会话

管理员站点必须提供用户名 + 密码表单登录。密码以 bcrypt 哈希存储于 `users` 表，只比对哈希。登录成功后签发 HttpOnly、SameSite=Lax 的会话 Cookie；未登录访问后台重定向到登录页。登录页不提供 Token 输入。手机端 `/api/v1/*` 继续只接受 Bearer Token。

### Scenario: 登录并访问后台
- **WHEN** 管理员提交正确的用户名与密码
- **THEN** 服务端创建过期时间明确的会话，页面可通过 Cookie 访问后台，响应不回显密码或哈希

### Scenario: 错误凭据
- **WHEN** 提交错误密码或未设置密码的用户
- **THEN** 返回登录页并给出错误提示，不签发会话

### Scenario: 未授权访问
- **WHEN** 未登录访问后台或无效会话访问管理 API
- **THEN** 页面重定向登录，管理 API 返回 401

## Requirement: 公网入口

管理员域名的公网入口不得再叠加 HTTP Basic Auth。访问者只看到应用自身的登录页，不出现浏览器原生账号密码弹窗。

### Scenario: 直接访问
- **WHEN** 未携带任何凭据访问管理员域名
- **THEN** 返回应用的登录页面而非 401 质询

## Requirement: 响应式 SSR 后台

后台必须继续使用服务端渲染和普通 HTML 表单，提供移动端优先的布局、窄屏可用的导航、触控目标、横向滚动表格、空状态和错误反馈。

### Scenario: 移动端查看
- **WHEN** 使用窄屏 viewport 打开后台
- **THEN** 页面包含 viewport 声明、移动端媒体查询、单列内容布局且不存在必须依赖 SPA 的交互

## Requirement: 完整管理模块

后台必须展示并提供操作入口给用户、Channel/Follow、预设、Connector、模型 Provider、并发设置、运行监控、审计和 Pending Change；Provider 和 Connector 的敏感配置只能展示配置状态或掩码。

### Scenario: 敏感配置脱敏
- **WHEN** 管理员打开 Provider 或 Connector 模块
- **THEN** 页面和管理 API 不输出 API key、token、secret 或密码原文

## Requirement: 生产链路验收

必须在现有生产服务上触发真实 Run，验证真实 Connector、真实模型、Brief 与 Item 关系、原文留存、手机 API 和管理员页的一致可见性；验收记录不得包含凭证。

### Scenario: 一期真实发布
- **WHEN** 使用生产配置触发验收 Channel 的 Run
- **THEN** Run 为 published，Brief 可通过 Bearer API 读取，其 sections 的 itemIds 均可读取 Item 原文，管理员页可见同一 Channel/Run
