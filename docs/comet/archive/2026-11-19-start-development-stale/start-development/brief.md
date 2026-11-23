# 目标

将 Reach News 从已完成设计的项目推进到可开发、可验收的首个实现版本：服务端和管理员页遵守现有项目文档中确定的领域模型、调度、运行、证据留存与 API 约束。

用户已选择本轮直接覆盖完整 MVP；以下范围和验收项作为 Shape 提案，待用户确认后进入 Build。

# 范围

## 目录结构

- `src/`：Node 服务端、领域模型、调度/运行编排、Connector、pi SDK Agent 集成和持久化实现；具体子目录在技术方案确认后确定。
- `admin/` 或服务端管理员页模块：Node 服务端渲染的管理员界面；最终路径按技术方案确认。
- `test/` 或各模块旁的测试文件：纯逻辑测试和 API/管理员页测试。
- `docs/`：仅在实现需要补充开发说明时修改；现有项目设计文档作为本需求的背景和约束，不在本轮擅自改写。
- `package.json`、运行配置及部署文件：按实现所需补充，使用现有环境事实和项目已确认的端口/域名约束。
- 数据库 schema 与迁移：实现用户、Channel、Follow、Connector、Run、Brief、Item、Session、Ask、Pending Change、事件流及模型配置等持久化结构。
- 调度与 Run 编排：实现时间表触发、队列、40 分钟整体时限、Collector/Writer/Channel Agent/Ask 的容量闸门、取消、Missed、Failed 和 writing 阶段一次续跑。
- Connector：实现 RSS、GitHub、HN 的真实采集，X 和小红书保留 stub；采集原文按 Run/Connector 写入本机文件并持久保存。
- Agent 与 Brief：使用 pi SDK 构造 Channel Agent、Collector、Writer 和 Ask 会话；生成结构化 Brief，事实性条目引用 Item；重新生成创建新 Brief。
- API：完整实现 `API.md` 中的手机端端点、Bearer Token、游标分页、RFC 3339 时间和统一错误结构。
- 管理员页：服务端渲染并局部刷新，覆盖用户、预设频道、Channel/Follow、Connector 凭证、模型 provider、容量配置、运行监控、审计和 bootstrap admin。
- 部署与运维：补充两个 systemd 服务、Caddy 站点配置、结构化日志和运行事件流落库；遵守已记录的部署环境事实。

## 已确认的技术约束

- 首期统一使用 Node 技术栈，沿用项目环境中的 Node 26.13.1、内置 `node:sqlite` 和 pi SDK；不拆分 Go 后端或 Node Worker。

## 已确认的产品约束

- `Channel`、`Follow`、`Run`、`Brief`、`Item`、`Session`、`Ask` 的语义以 `GLOSSARY.md` 为准。
- 调度统一使用 `Asia/Shanghai`，按周一至周日配置 `HH:MM`；到点只触发一次，不自动补跑。
- Run 整体时限为 40 分钟；采集无素材记为 `Missed`，有素材必须生成 Brief；writing 阶段崩溃允许使用已有素材续跑一次。
- Brief 不覆盖旧版本；Item 原文永久落本机文件，数据库只保存地址和元数据；事实性内容引用 Item。
- 并发按 agent 实例计数，区分 Collector 上限和 agent 总上限；Channel 非空闲时不可编辑。
- 管理员页采用服务端渲染加局部刷新；手机端只实现 `API.md` 中的 API 契约，不实现手机客户端。
- 连接器首期真实实现 RSS、GitHub、HN；X 和小红书为 stub。

## 已确认的范围决定

- 本轮选择完整 MVP，不拆分为基础骨架阶段。
- 首期统一使用 Node 技术栈，优先交付端到端可运行链路；实现顺序由 Agent 按依赖关系安排，但所有列出的 MVP 模块都必须纳入验收。

# 非目标

- 不开发手机端应用。
- 不增加服务端推送或 SSE；客户端继续使用普通 HTTP 游标轮询。
- 不把 X、小红书在首期实现为真实采集连接器。
- 不自动补跑 Missed，不覆盖已有 Brief，不把 Item 原文替换成摘要或数据库正文。
- 不在未确认技术方案前擅自添加与既定文档冲突的架构、鉴权或部署行为。

# 验收示例

- 项目首个交付切片的范围、技术落点和验收优先级已由用户确认，并记录在本 change 的正式需求材料中。
- 实现遵守已确认的 Channel、Run、Brief、Item、Ask 领域语义，以及 `API.md` 规定的 JSON、Bearer Token、RFC 3339 和游标分页约定。
- 服务端和管理员页的已确认首批能力可在项目约定的后端 5100、管理员页 5101 端口运行，并可通过自动化检查验证。
- 对已实现的 Run、Brief 和 Item 行为，自动化检查覆盖 40 分钟时限、Missed/Failed/续跑、Brief 不覆盖旧版本及 Item 文件地址留存等已确认规则。
- 管理员页已实现的界面采用服务端渲染和局部刷新，不引入 SPA 路由和客户端状态管理作为首期前提。
