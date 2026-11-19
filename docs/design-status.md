# 设计状态（2026-11-19）

记录本次 grilling 会话已确定的决策。已确定部分以 ADR 与 `GLOSSARY.md` 为准，此处只做索引与汇总。
设计树已全部走完，没有遗留的待定项。

## 已确定

### 范围与形态

| 事项 | 决定 |
|---|---|
| 验收边界 | 服务端 + 管理员页完整可用；LLM 真实调用；连接器以 RSS / GitHub / HN 为真实实现，X / 小红书为 stub |
| 部署 | 后端 5100（`reachapi.niuma.art`），管理员页 5101（`reachnews.niuma.art`），Caddy 反代 |
| 客户端 | 只交付 API 契约，手机端由他人实现；不做服务端推送，客户端按游标轮询 |
| 注册 | 不开放，全部由管理员创建 |

### 领域模型

`Channel` 是命名配置单元（提示词 + 口吻 + 采集时间表 + 连接器集合）。`Follow` 是一种 Channel，可独立调度。
用户从预设实例化时**复制**，管理员改模板不影响已有实例。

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
| 进程托管 | 两个 systemd 服务，`Restart=always`，日志进 journald；允许在本机（aliyun）以 root 写 unit 与 Caddyfile |
| 管理员页 | 服务端渲染 + 局部刷新（Q51=C） |
| 连接器凭证 | 同时支持全局共享与每用户自有两套，管理员配置采用哪一种（Q52） |
| Collector 工具面 | 通用抓取工具 + 连接器用法说明 + 文件写入 + shell；权限约束延后收紧（Q53=a） |
| 已成功一期重新生成 | 复用同一批素材重写，不重采（Q54=A） |
| 中途停用/删除/取消 | queued 时停用则取消；删除用户则立刻 cancelled 并停止子 agent；用户可主动取消，素材保留（Q55） |
| LLM 报错 | 指数退避重试 3 次，重试时间计入 40 分钟（Q56=B） |
| 验收检查表 | `pnpm test` 跑纯逻辑断言；`pnpm test:e2e` 需真实 key 手动触发（Q57） |
| 首个管理员 | `pnpm bootstrap:admin` 命令创建（Q58=B） |
| 可观测性 | 结构化日志 + 每次运行的完整事件流落库（Q59=B） |

## 待产出的开发物

- 数据库 schema
- 验收断言清单（对应原始需求 1–8）
- Caddy 站点配置
- systemd unit

## 环境事实

- Node 26.13.1 内置 `node:sqlite` 可用（WAL / JSON1 / FTS5），无原生模块编译能力。
- 无 headless 浏览器；`x.com`、`reddit`、`google` 不可达；`api.github.com` 带 UA 可用。
- 5100 / 5101 空闲；`reachapi` 与 `reachnews` 均已解析到本机；Caddyfile 尚无 reach 站点。
- 本机即 aliyun（`iZwz9a4aimk3w2ffh4b3eyZ`），但沙箱内 `sudo -n` 不可用（`/usr/bin/sudo` 的 setuid 位与属主异常）。
- `ssh aliyun` 当前会失败：`/etc/ssh/ssh_config.d/05-redhat.conf` 属主为 `nobody:nobody`。
  可用替代入口：`ssh -F /dev/null -o StrictHostKeyChecking=no -p 8787 root@47.112.210.73`（实测 `id -u` 返回 0）。
  部署 systemd unit 与重载 Caddy 走这条路径；不要去修那个 ssh_config 文件的属主。
