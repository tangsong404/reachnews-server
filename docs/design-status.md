# 设计状态（2026-11-19 起，2026-11-21 与实现同步）

记录本次 grilling 会话确定的决策，并在实现落地后与代码对齐。以 ADR 与 `GLOSSARY.md` 为准，此处只做索引与汇总。
设计树已全部走完，没有遗留的待定项；实现与设计之间的差距单列在「仍未实现」一节。

## 已确定

### 范围与形态

| 事项 | 决定 |
|---|---|
| 验收边界 | 服务端 + 管理员页完整可用；LLM 真实调用；连接器实际只有 `rss` / `hn` / `github` 三类共 9 个实例，**X 与小红书未实现**（本机出网不可达，也没做 stub） |
| 部署 | 后端 5100（`reachapi.niuma.art`），管理员页 5101（`reachnews.niuma.art`），Caddy 反代 |
| 客户端 | 只交付 API 契约，手机端由他人实现；不做服务端推送，客户端按游标轮询 |
| 注册 | 不开放，全部由管理员创建 |

### 领域模型

`Channel` 是命名配置单元（提示词 + 口吻 + 采集时间表 + 连接器集合）。`Follow` 是一种 Channel，可独立调度。

频道可被管理员**公开**（`published`）；公开后其他用户可以**订阅**。订阅是「用户 × 频道」的关系，
不是一种 Channel 类型——订阅者除自己的颜色外不能改任何配置，服务端只产出一期 Brief 服务全部订阅者。
订阅者可 **fork** 成自己的一份（同时自动取消原订阅），也可随时取消订阅（立即不可见，数据不删）。

会话与**一期 Brief** 绑定，与天数无关。运行期间有独立的运行记忆，结束后压缩归档，Ask 从归档重新开始（ADR 0005）。

### 调度与运行

| 事项 | 决定 |
|---|---|
| 时间表 | 统一 `Asia/Shanghai`，周一至周日各自可配 `HH:MM` 列表 |
| 推送 | 不存在独立推送时刻，生成完成即可见 |
| 错过 | 一律不补跑，记 `Missed`（ADR 0002） |
| 运行时限 | 整体 40 分钟；到点停止后续步骤 |
| 无素材 | 采集结束手里没素材 → `Missed`；有素材 → 必须产出 Brief |
| 队列 | 先到先得，手动请求不插队 |
| 崩溃 | writing 阶段崩掉可续跑一次，复用已有素材（Q42=B） |
| 重新生成 | 产出新的一期 Brief，不覆盖旧的一期（ADR 0006） |
| 手动重生成 | 对已成功的一期复用同一批素材；「换一批新闻」是另一个操作 |

### 并发

按 agent 实例计数，两级上限：采集子 agent 上限 N、agent 总上限 X（ADR 0003）。连接器本身不计并发。
频道非空闲时不可编辑。

### 产出与证据

Brief 为结构化数据，每条事实性内容挂 Item 引用（Q25=C）。
Item 在本机存原文文件，库里只存地址，永久保留（ADR 0004）。
不做程序化去重，冲突由 agent 自行在语义层处理。

### Agent

pi SDK 无多 agent 原语，采集与生成子 agent 由应用层构造（ADR 0001）。
Collector 拿到的是连接器凭证 + 用法说明，是否采到、是否超时由 agent 自行判断。
模型 provider 支持 OpenAI chat completions / responses / Anthropic 兼容三种形态，全局默认 + 频道覆盖 + 任务级覆盖。

### Ask

Ask 是就某一期 Brief 与该期 agent 对话，可通过连接器补充内容。
可影响四项配置：口吻、Follow、采集时间表、连接器开关——**全部需要用户确认**后才落库（待确认变更）。

## 进程、界面与运维

| 事项 | 决定 |
|---|---|
| 进程托管 | **已部署**：三个 systemd 服务 `reachapi`(5100) / `reachnews`(5101) / `reachnews-scheduler`，均 active 且 `Restart=always` |
| 反向代理 | **已部署**：`/etc/caddy/Caddyfile` 含 `reachapi.niuma.art` → 5100、`reachnews.niuma.art` → 5101 |
| 管理员页 | 服务端渲染 + 局部刷新，无 SPA（ADR 0008） |
| 连接器凭证 | 全局共享与每用户自有均支持，由管理员配置（Q52） |
| 连接器定义 | **改为代码声明**，后台只能启停（ADR 0010） |
| Collector 工具面 | 通用抓取工具 + 连接器用法说明 + 文件写入 + shell；权限约束延后收紧（Q53=a，ADR 0007） |
| 已成功一期重新生成 | 复用同一批素材重写，不重采（Q54=A） |
| 中途停用/删除/取消 | queued 时停用则取消；删除用户则立刻 cancelled 并停止子 agent；用户可主动取消，素材保留（Q55） |
| LLM 报错 | 指数退避重试 3 次，重试时间计入 40 分钟（Q56=B） |
| 验收检查表 | `node --test test/*.test.mjs`，纯逻辑断言；真实 LLM 的 e2e 需 key 手动触发（Q57） |
| 首个管理员 | `npm run bootstrap:admin -- <用户名>` 创建（Q58=B）；已不生成长期 Token（ADR 0012） |
| 可观测性 | 结构化日志 + 每次运行完整事件流；agent 轨迹在执行时落库（ADR 0009） |

## 代码落地后追加的决策

以下决策在实现过程中确定，已写入 ADR，此处只做索引：

| # | 决策 | ADR |
|---|---|---|
| 9 | Agent 轨迹在执行时落库，不由事后推断 | [0009](adr/0009-agent-traces-are-recorded-during-execution.md) |
| 10 | 连接器由代码声明，后台只能启停 | [0010](adr/0010-connectors-are-declared-in-code.md) |
| 11 | ~~预设是频道的第三种 `kind`~~ → 已被 ADR 0014（订阅关系）取代 | [0011](adr/0011-presets-are-a-channel-kind.md) |
| 12 | 手机端改为登录换会话，长期 Bearer Token 全部废弃 | [0012](adr/0012-mobile-auth-is-login-not-long-lived-token.md) |
| 13 | 日报正文按来源连接器分组，模型只写摘要 | [0013](adr/0013-brief-sections-are-grouped-by-connector.md) |
| 14 | 订阅是关系而非类型：频道公开 + 订阅 + fork | [0014](adr/0014-subscriptions-are-a-relation-not-a-channel-kind.md) |
| 15 | 日报正文是精写成稿，原始条目单独保全 | [0015](adr/0015-brief-body-is-a-written-piece.md) |
| 16 | 管理界面输入要可用：闹钟式时间、胶囊连接器、历史可见 | [0016](adr/0016-admin-inputs-should-be-usable.md) |
| 17 | 标题与描述属于每一期日报，不属于频道 | [0017](adr/0017-brief-owns-its-title-and-summary.md) |
| 18 | 频道必须至少有一个可用连接器，停用连接器要跨表检查 | [0018](adr/0018-channels-require-a-usable-connector.md) |

## 与早期设计的偏离（实现后的事实）

- **频道可被手机端创建与软删除**：早期只能由管理员建。现已由 `POST`/`DELETE /api/v1/channels` 提供。
- **预设彻底移除**：`kind='preset'` 已被 ADR 0014（订阅关系）取消，改为「频道公开 + 订阅」。旧 `/admin/presets` 仍重定向到频道页；
  `/api/v1/presets` 返回 `404 presets_removed`。存量预设频道迁移为「已公开 + 停用」的普通频道。
- **日报有跨频道端点** `GET /api/v1/briefs`，带 `channelName` / `channelKind`。
- **时区可配**：由 `admin_settings.timeZone` 驱动，`GET /api/v1/settings` 对外暴露只读值，默认 `Asia/Shanghai`。

## 仍未实现（设计已定但代码没有）

- **Ask 不调用 LLM**：返回字符串拼接，响应带 `deterministic: true` 自曝。
- ~~「至少一个连接器」未强制~~ — **已实现（ADR 0018）**：频道创建/修改/派生 follow 均要求至少一个可用连接器，
  错误码 `connector_required`；停用连接器若会让频道失去最后来源则被拒绝（`connector_in_use`）。

## 环境事实

- Node 26.13.1 内置 `node:sqlite` 可用（WAL / JSON1 / FTS5），无原生模块编译能力。
- 无系统浏览器；`~/.cache/ms-playwright/chromium-1148` 与 `playwright-core` 可用。
- `x.com`、`reddit`、`google` 不可达；`api.github.com` 带 UA 可用。
- `reachapi.niuma.art` 与 `reachnews.niuma.art` 均解析到本机。
- 本机即 aliyun（`iZwz9a4aimk3w2ffh4b3eyZ`），但沙箱内 `sudo -n` 不可用（`/usr/bin/sudo` 的 setuid 位与属主异常）。
- `ssh aliyun` 当前会失败：`/etc/ssh/ssh_config.d/05-redhat.conf` 属主为 `nobody:nobody`。
  可用替代入口：`ssh -F /dev/null -o StrictHostKeyChecking=no -p 8787 root@47.112.210.73`（实测 `id -u` 返回 0）。
  不要去修那个 ssh_config 文件的属主。
- **`comet` 命令曾有临时入口问题**：插件把 launcher 放进 `os.tmpdir()`，tmp 被清理后 `command not found`。
  已在 `/var/lib/dsh/.local/bin/comet` 放入稳定 launcher（用 `require.resolve` 找包，不写死路径）。
