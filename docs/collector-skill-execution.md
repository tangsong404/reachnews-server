# 采集 Skill 执行与迁移说明

状态：**2026-12-01 仅 .sh 入口与受控Go内部依赖已部署生产**，固定发布 `837da65`，见[Go环境修复与发布记录](<go-collector-runtime.md>)；此前仅Shell发布记录保留历史语义。下文是当前线上操作契约；历史 Python/Node/Go 入口不再接受，需更新 .sh 包并重新审批。历史验证记录保留其发生时语义。

## 操作流程

1. 管理员上传用户提供的 Skill ZIP。应用不自带来源包，不把旧适配器迁成 Skill。
2. 技能详情指定“采集”角色并启用，展开附件审查脚本和辅助模块。
3. 在“采集执行许可”中只选择 `scripts/` 下的 `.sh` 入口，批准当前包版本。可声明所需凭据键。旧 Python/Node/Go 入口和旧审批不会自动转成 Shell 审批；需更新包、重新审查批准，并重新授予集中环境变量。
4. 若需要凭据，可在后台「环境变量」集中保存并授权给当前批准版本的连接器（2026-12-01 已部署 `3990a2c`），或沿用该 Skill 的专用凭据表单；加密主密钥仍是原 `REACH_CREDENTIAL_KEY`。使用和安全边界见 [集中环境变量](<environment-variables.md>)；新方案不自动迁移或移除原专用凭据。
5. 频道选择已批准 Skill，确认时间表，再手动启用。每项选择对应独立子采集 Agent。
6. 更新同名 ZIP 后版本许可失效，相关频道暂停；重新审查批准并手动启用，不自动恢复运行。

## 工具契约

采集 Agent 只有本任务的 `read_skill`、`shell`、`submit_items`，没有旧 `fetch_source`。

```json
{"command":"sh","args":["scripts/fetch.sh","普通数据参数"]}
```

命令与参数分开，模型工具不接受任意 Bash 文本、管道、命令替换、`sh -c`/`sh -s`、其他语言解释器或未批准路径。`sh` 固定映射为隔离环境中的 Bash POSIX 模式，不读取 profile/rc；数据参数按 argv 原样传入，不 eval。可用安全查看命令仍为 ls/cat/head/tail/wc/pwd/stat，参数只能引用任务文件。

批准脚本内部可正常使用 Shell 管道、重定向、函数和 `. /skill/scripts/helper.sh` 加载包内已审查辅助文件，以及有限运行时工具（如 curl）。这是整包管理员审批的信任边界，不是对 Shell 语法做禁用。不得运行下载内容或动态安装依赖；入口白名单不保证恶意获批脚本不能解释/生成代码。

- `/skill`：本任务批准包的只读快照，不因后台更新被热替换。
- `/work`：本任务的可写采集目录，工具默认工作目录。
- `/tmp`：当前 Shell namespace 私有临时目录，不与其他任务共享。
- 普通Shell包只挂载 Shell、curl、专用代理桥和有限工具/库/CA，不挂载 Python、Node、包管理器或宿主 node_modules。存在 Go 模块与源码的包可按管理员固定安装启用**离线只读 Go 内部依赖**，模型入口仍仅.sh，见[Go依赖修复](<go-collector-runtime.md>)。应用服务自身的Node运行时不进入采集沙箱。
- 批准脚本内部可用 `curl`、`sleep`、`mkdir`、`sed`、`awk`、`grep`、`sort`、`uniq`、`cut`、`tr`、`date`、`dirname`、`basename`、`cp` 及上述只读工具，Shell 自带 printf/read/test 等内建；未安装 jq，不依赖运行时动态安装。curl 的 CA 固定到只读证书，HTTP(S) 仍须通过受控代理。模型不能把这些内部工具任意作为新顶层入口调用。
- `read_skill` 返回 `entrypointCommand: "sh"`、批准脚本路径及 `environmentKeys` 名称，不返回凭证明文。
- 缺失依赖会返回脚本 stderr/非零退出码，不回退宿主或自动装包。

最小脚本示例（仅展示契约，不作为真实新闻来源安装）：

```sh
#!/bin/sh
set -eu
# 无新素材时也必须由批准脚本实际写出空数组。
printf '%s\n' '[]' > /work/result.json
```

脚本把结果写到 `/work/result.json`，内容为数组或 `{items:[]}`：

```json
[{"title":"可核验标题","url":"https://example.com/item","content":"原始素材","publishedAt":"2026-11-27T00:00:00Z"}]
```

然后 Agent 调 `submit_items`，参数为相对路径。必须先完成批准脚本真实执行，不能只在模型回复中编造 Item。无新素材提交空数组。条数/字段/大小/URL/路径均由宿主校验；元数据写入稳定 Skill ID、名称和内容版本。

## 信任与资源边界

- 基于 Bubblewrap 的 mount/PID/network namespace；只挂载运行时、批准包、当前工作区和专用代理桥，不挂宿主根/生产库/环境文件。
- Shell 子进程可联网，但只能通过受控代理访问公网 HTTP/HTTPS 的标准端口。直接 socket/DNS 不通；私网、loopback、link-local、云 metadata、保留地址被拒，目标 DNS 解析后按实际 IP 拨号。
- HTTPS 使用 CONNECT 隧道；出口限制主机/IP/端口，**不解密 HTTPS 内容**，因此不能宣称能审查加密后的每个路径或协议内容。
- 每次 Shell 最长60秒，stdout/stderr总量20万字节，CPU/文件大小/FD等 RLIMIT；每次 Shell网络30MB、连接数上限32。每任务最多20次 Shell 调用。
- 主机监控采集后代进程聚合 RSS（512MB）、后代数量和工作区大小，约100ms采样，超过阈值终止整任务；保留 RLIMIT 上限。
- **当前主机没有委派的 cgroup/磁盘硬配额**：采样监控不是严格的累计内存/磁盘/CPU隔离，仍有采样窗口和共享内核风险。不把本实现当成多租户运行任意恶意代码的平台；需要强抗资源耗尽应先部署专用 runner/cgroup/配额或微虚拟机。
- 白名单约束工具入口，不是对任意 Shell 代码的形式化证明。批准脚本必须由管理员审查；Shell 本身能执行内联语法和解释返回数据，不能声称其绝对无法生成子代码。
- 每 Skill只获得许可键，不继承 LLM/SMTP/hCaptcha/主加密密钥或旧连接器凭据。标准明文/JSON转义脱敏是日志防误泄漏，不保证抵挡脚本故意编码或外传凭据。

## 部署前检查清单

- 备份生产 SQLite（含 WAL 一致性），先确认 API/管理员/调度服务使用同一目标版本。
- 部署将退休旧连接器执行，暂停无 Skill 的旧频道；**没有用户提供的可用 Skill 就不会再采新闻**，这是已确认的迁移行为。
- 旧 connector 表、凭据密文、频道旧引用、Item文件、日报与 itemIds 只保留历史；不清表、不猜映射。
- 确认运行身份为非特权用户，能使用 user namespace，存在 bwrap/socat/prlimit/ldd/bash/curl/有限工具与CA证书。系统工具不存在或启动失败直接失败关闭。
- 临时库执行实际沙箱读写/公网/取消测试，并在真实模型供应商额度可用后跑一次完整链路。
- 更新前端 `collectorSkillIds` 与目录端点；旧 connectorIds 写请求明确拒绝，不能把旧 DTO 整体回传。
- 三个服务启用新版本时再运行一次性迁移。代码 Build 阶段未重启生产，也未触发生产迁移。

## 当前验收状态

仅 Shell 候选：真实 bwrap/network namespace 专项 22/22、采集/凭据等迁移定向 56/56、审批/页面补充定向 30/30 通过，0 失败/跳过。覆盖 `.sh` 批准、旧审批失败关闭、参数按 argv 原样传入、其他语言运行时不存在、包内辅助脚本只读、代理出口/NO_PROXY 直连失败、超时取消后的后代清理、资源限制、集中凭据注入与输出/素材/轨迹脱敏。首轮全量 376/376 通过。额外公网 HTTPS 检查发现并修复固定 launcher 的代理桥启动竞态：先有限等待 loopback 代理监听就绪，再执行批准脚本，失败关闭；不会通过 curl 发送探测 HTTP 流量。修复后临时沙箱真实访问 `https://example.com/` 返回 HTTP 200、证书校验结果 0、正文含 Example Domain。含代理就绪修复的最终全量 **378/378 通过**，0 失败、取消或跳过，语法检查和 `git diff --check` 通过。开发验收未使用生产凭证/数据库；随后固定release专项61/61通过并部署，详情见发布记录。不能将历史模型证据当作仅 Shell 新版本的真实模型验收。

以下为历史验收：本地完整回归327/327通过，0失败、0跳过。真实公网 HTTPS、真实 namespace Shell、可控模型驱动的实际 Pi 工具循环均已执行。

真实模型验收已于2026-11-28通过用户指定本机网关的 `cursor/auto` 完成：绑定Skill读取、隔离Shell、公网真实采集、保存Item、独立Writer、发布Brief和原文引用均有实际轨迹。只用临时库及test-only示例页Skill，不将该包作为生产来源。此前余额不足、地区403和网关断连失败记录保留在 `docs/collector-build-evidence.md`。网关仍可能瞬断；复用已校验成稿不等于忽略显式取消，后者有独立禁止发布回归。当前没有覆盖生产配置或重启服务。
