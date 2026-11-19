# 目标

继续验收已保留的 Reach News 首个实现切片：复用当前工作区已有实现，不重置或删除代码，在现有完整 MVP 范围内完成可验证的 Build/Verify。

# 范围

## 目录结构

- `src/`：Node 服务端、领域模型、调度/运行编排、Connector、Agent 集成和持久化实现。
- `admin/` 或服务端管理员页模块：服务端渲染的管理员界面。
- `test/` 或各模块旁的测试文件：逻辑、API 和管理员页测试。
- `docs/`：需求与验收正式材料；不删除或覆盖已有实现文档。
- `package.json`、运行配置及部署文件：按现有实现和项目约定验证。
- 数据库 schema 与迁移：用户、Channel、Follow、Connector、Run、Brief、Item、Session、Ask、Pending Change 及运行事件相关结构。
- 调度与 Run 编排：时间表触发、队列、40 分钟整体时限、容量闸门、取消、Missed、Failed 和 writing 阶段一次续跑。
- Connector：RSS、GitHub、HN 的真实采集，X 和小红书为 stub；采集原文按 Run/Connector 持久保存。
- Agent 与 Brief：生成结构化 Brief，事实性条目引用 Item；不覆盖旧 Brief。
- API：遵守 `API.md` 的 JSON、Bearer Token、游标分页和 RFC 3339 约定。
- 管理员页：服务端渲染和局部刷新，不引入 SPA 路由或客户端状态管理作为首期前提。

## 已确认的技术约束

- 首期统一使用 Node 技术栈，沿用项目环境中的 Node、内置 SQLite 能力和既定 Agent 集成。

## 已确认的产品约束

- `Channel`、`Follow`、`Run`、`Brief`、`Item`、`Session`、`Ask` 的语义以项目正式文档和既有 change 需求为准。
- 调度使用 `Asia/Shanghai`，Run 整体时限为 40 分钟。
- 无素材记为 `Missed`；有素材必须生成 Brief；writing 阶段崩溃允许使用已有素材续跑一次。
- Brief 不覆盖旧版本；Item 原文永久落本机文件，数据库保存地址和元数据；事实性内容引用 Item。
- 管理员页采用服务端渲染加局部刷新。

# 非目标

- 不开发手机端应用。
- 不增加 SSE 或服务端推送。
- 不把 X、小红书实现为首期真实采集连接器。
- 不自动补跑 Missed，不覆盖已有 Brief，不以数据库正文替换 Item 原文。
- 不重置、删除或迁移当前工作区已有实现。

# 验收示例

- 首个交付切片的范围、技术落点和验收优先级已记录在本 change 的正式需求材料中，并可由当前工作区材料核对。
- 实现遵守已确认的 Channel、Run、Brief、Item、Ask 领域语义，以及 `API.md` 规定的 JSON、Bearer Token、RFC 3339 和游标分页约定。
- 服务端和管理员页的已确认首批能力可在项目约定的后端 5100、管理员页 5101 端口运行，并可通过自动化检查验证。
- 对已实现的 Run、Brief 和 Item 行为，自动化检查覆盖 40 分钟时限、Missed/Failed/续跑、Brief 不覆盖旧版本及 Item 文件地址留存规则。
- 管理员页采用服务端渲染和局部刷新，不引入 SPA 路由和客户端状态管理作为首期前提。
