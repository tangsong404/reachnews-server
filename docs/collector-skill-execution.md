# 采集 Skill 执行与迁移说明

状态：**2026-11-28 已部署生产**，固定发布版本19065c4，三个服务以dsh运行。操作与回滚记录见 `docs/collector-production-deployment.md`；下文Build期测试记录保留其发生时语义。

## 操作流程

1. 管理员上传用户提供的 Skill ZIP。应用不自带来源包，不把旧适配器迁成 Skill。
2. 技能详情指定“采集”角色并启用，展开附件审查脚本和辅助模块。
3. 在“采集执行许可”中选择 `scripts/` 下的 `.py`、`.mjs` 或 `.js` 入口，批准当前包版本。可声明所需凭据键。
4. 若需要凭据，可在后台「环境变量」集中保存并授权给当前批准版本的连接器（2026-12-01 已部署 `3990a2c`），或沿用该 Skill 的专用凭据表单；加密主密钥仍是原 `REACH_CREDENTIAL_KEY`。使用和安全边界见 [集中环境变量](<environment-variables.md>)；新方案不自动迁移或移除原专用凭据。
5. 频道选择已批准 Skill，确认时间表，再手动启用。每项选择对应独立子采集 Agent。
6. 更新同名 ZIP 后版本许可失效，相关频道暂停；重新审查批准并手动启用，不自动恢复运行。

## 工具契约

采集 Agent 只有本任务的 `read_skill`、`shell`、`submit_items`，没有旧 `fetch_source`。

```json
{"command":"python3","args":["scripts/fetch.py","普通数据参数"]}
```

命令与参数分开，不支持任意 Bash 文本、管道、命令替换、inline `-c`/`-e`、`source`、动态安装依赖或运行下载到工作区的入口。可用安全查看命令为 ls/cat/head/tail/wc/pwd/stat，参数只能引用任务文件；采集网络由批准脚本自身完成。

- `/skill`：本任务批准包的只读快照，不因后台更新被热替换。
- `/work`：本任务的可写采集目录，工具默认工作目录。
- `/tmp`：当前 Shell namespace 私有临时目录，不与其他任务共享。
- Python：宿主提供受控标准库，`-I -S -B`，只额外允许本只读包的辅助模块路径；第三方包不可用。
- Node：当前运行时及内置模块，不继承宿主应用 node_modules。
- 缺失依赖会返回脚本 stderr/非零退出码，不回退宿主或自动装包。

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
- Python 单进程地址空间512MB、Node旧生代256MB。主机监控采集后代进程与工作区大小，约100ms采样，超过阈值终止整任务。
- **当前主机没有委派的 cgroup/磁盘硬配额**：采样监控不是严格的累计内存/磁盘/CPU隔离，仍有采样窗口和共享内核风险。不把本实现当成多租户运行任意恶意代码的平台；需要强抗资源耗尽应先部署专用 runner/cgroup/配额或微虚拟机。
- 白名单约束工具入口，不是对任意 Python/Node 代码的形式化证明。批准脚本必须由管理员审查；联网脚本本身能解释返回数据，不能声称其绝对无法生成子代码。
- 每 Skill只获得许可键，不继承 LLM/SMTP/hCaptcha/主加密密钥或旧连接器凭据。标准明文/JSON转义脱敏是日志防误泄漏，不保证抵挡脚本故意编码或外传凭据。

## 部署前检查清单

- 备份生产 SQLite（含 WAL 一致性），先确认 API/管理员/调度服务使用同一目标版本。
- 部署将退休旧连接器执行，暂停无 Skill 的旧频道；**没有用户提供的可用 Skill 就不会再采新闻**，这是已确认的迁移行为。
- 旧 connector 表、凭据密文、频道旧引用、Item文件、日报与 itemIds 只保留历史；不清表、不猜映射。
- 确认运行身份为非特权用户，能使用 user namespace，存在 bwrap/socat/prlimit/ldd/受控Python/Node/CA证书。系统工具不存在或启动失败直接失败关闭。
- 临时库执行实际沙箱读写/公网/取消测试，并在真实模型供应商额度可用后跑一次完整链路。
- 更新前端 `collectorSkillIds` 与目录端点；旧 connectorIds 写请求明确拒绝，不能把旧 DTO 整体回传。
- 三个服务启用新版本时再运行一次性迁移。代码 Build 阶段未重启生产，也未触发生产迁移。

## 当前验收状态

最终本地完整回归327/327通过，0失败、0跳过。真实公网 HTTPS、真实 namespace Shell、可控模型驱动的实际 Pi 工具循环均已执行。

真实模型验收已于2026-11-28通过用户指定本机网关的 `cursor/auto` 完成：绑定Skill读取、隔离Shell、公网真实采集、保存Item、独立Writer、发布Brief和原文引用均有实际轨迹。只用临时库及test-only示例页Skill，不将该包作为生产来源。此前余额不足、地区403和网关断连失败记录保留在 `docs/collector-build-evidence.md`。网关仍可能瞬断；复用已校验成稿不等于忽略显式取消，后者有独立禁止发布回归。当前没有覆盖生产配置或重启服务。
