# 采集 Skill 架构：Build 检查记录

需求：collector-skills-sandbox。当前阶段仍为 Build，不是最终验收报告；未提交通过结论、未部署生产。

## 已完成的实际检查

| 检查 | 结果 | 证据 |
|---|---|---|
| 变更前全量基线 | 349 通过，0失败 | `/tmp/collector-skills-baseline-tests.log` |
| 移除内置适配器后的完整本地回归 | 最终快照327/327通过，0失败、0跳过、exit0 | `/tmp/collector-final-auto-verified-suite.log`；含父级断流成稿复用和显式取消不发布检查，git diff --check 通过 |
| 实际 Pi Agent + 可控SSE模型工具循环 | 双collector独立执行、重复派发只执行一次、writer发布 | `test/collector-agent.test.mjs` |
| 写作结构重试第二次请求期间取消 | 请求连接关闭、无Brief发布 | `test/collector-agent.test.mjs` |
| 队列中版本更新并重新批准 | 原Run拒绝新包，不热替换；另一健康Skill继续产出 | `test/collector-agent.test.mjs` |
| 真正 Bubblewrap namespace | 工作目录可写、Skill只读、宿主env/数据库不可读、非批准入口拒绝 | `test/collector-shell.test.mjs`、`test/collector-sandbox-regression.test.mjs` |
| 实际公网HTTPS | Python urllib通过隔离代理获取https://example.com/，HTTP200 | 已执行一次 test-only公开页脚本，未安装到生产Skill |
| Shell取消与孤立子进程 | fork+setsid后代随namespace退出，400ms取消约405ms返回 | `test/collector-sandbox-regression.test.mjs` |
| 缺失依赖与跨任务目录 | 缺少模块明确失败，不回退宿主包；知道另一任务的宿主绝对路径也不可读。该安全测试文件最新10/10通过 | `test/collector-sandbox-regression.test.mjs` |
| 源结果分类 | 失败脚本/被拒脚本+空提交为failure；有素材为partial_failure，失败信息保留 | `test/collector-lifecycle.test.mjs` |
| 管理后台与HTTP契约 | 新Skill枚举、旧端点空/410、paused草稿、enabled严格布尔、撤销暂停、密钥不回显 | `test/connector-requirement.test.mjs`、`test/contract.test.mjs` |
| 导入真实HTTP | 冲突ZIP不改变DB/旧文件；替换后旧脚本删除，DB文件一致 | `test/connector-requirement.test.mjs`、`test/skill-import.test.mjs` |
| 页面视觉 | Chromium 1440px与390px：审批/脚本选择/频道新字段可用，无横向溢出 | `/tmp/collector-visual.log`、`/tmp/collector-skills-{1440,390}.png`、`/tmp/collector-channel-{1440,390}.png` |
| 独立只读审查 | 两位独立Agent发现并复核实际缺陷；后续回归补入 | 修复了bool绕过、JSON Unicode脱敏、IPv6/公网地址范围、导入原子发布、排队版本固定、writer取消、CONNECT首包限额、失败分类 |

测试数量变化：旧网站解析/适配器用例随被用户明确删除的功能退场，替换为用户上传测试Skill、namespace攻击、权限/生命周期和HTTP迁移用例；账号、订阅、日报、写作、技能上传等非采集功能继续回归。不能把数量减少误报为继续支持旧来源。

## 外部验收尝试历史（保留失败证据）

真实模型供应商测试专用Skill于2026-11-27尝试两次。第二次保留非敏感失败信息：

```
400 You have insufficient credits to make this request.
Please purchase more credits to continue using the service.
```

证据：`/tmp/collector-real-model-2.log`。测试使用临时DB与test-only公开示例页Skill，供应商拒绝请求后没有read_skill/shell/submit_items调用，items=0。该项明确**未通过**，不能用可控SSE模型工具循环替代真实供应商验收。待用户补额度或提供可用模型后，只需重跑相应真实模型检查；若实现变化则补失效回归。

## 替代模型连通性（2026-11-27）

用户指定替换模型 mercury-3，并明确确认密钥仅用于 `https://api.inceptionlabs.ai/v1`。对该地址发送一次最小非流式 completion，返回 CloudFront HTTP403：

```
The Amazon CloudFront distribution is configured to block access from your country.
```

该响应发生在模型API之前，不能判断密钥和模型有效性。非敏感检查摘要：`/tmp/collector-inception-connectivity.json`。未把密钥发到另一个未确认地址，未覆盖生产配置、未重启服务。当前需要用户提供可用的授权代理，或明确确认另一个兼容地址及凭据归属；不自行寻找绕过地区限制的出口。

## 真实模型验收成功（2026-11-28）

用户确认使用本机网关 `http://127.0.0.1:8080/v1` 和 `cursor/auto`；密钥未写入本记录或仓库。原先指定的 Cursor DeepSeek 路由返回429额度限制，auto最小调用返回200。

真实模型首次/第二次调用曾出现流被中断（terminated）和fetch failed；第二次已经保存真实素材，第三次完成独立Writer但父级中断后额外写作失败。由此修复“已完成Writer成稿未复用”的问题，并补入两项相反回归：父级流中断可复用已校验成稿，显式取消后绝不发布。

最终 test-only 公开页 Skill 完整运行：

- Run：`run_fd7e7278-64ca-4554-8704-67afedb436c4`
- Brief：`brf_aae8b9f9-aac1-4ef4-9a82-883e7affd885`
- 临时测试数据库：`/tmp/collector-real-model-RThlsm/db.sqlite`
- 模型：`cursor/auto`，本机HTTP网关（通过SSH在同机非特权dsh身份执行）
- 实际调用：read_skill → shell → submit_items → dispatch_collector → dispatch_writer → publish_brief → save_run_memory
- Collector/Writer/Channel trace 均 succeeded，真实Item=1，原始公开页577字节，Brief正文link引用该Item ID，sections同样指向该真实Item。
- 日报标题明确为“采集链路测试：example.com 公共示例页用途说明”，不是伪造新闻；测试Skill只存在于临时库。
- 模型期间尝试读取未授权的辅助Skill，工具如实拒绝并留有is_error=1轨迹；没有跨角色/跨技能执行。
- 日志：`/tmp/collector-real-model-auto-fixed.log`（exit0）。

此成功解决原来的真实模型外部验收缺口，不抹去前述余额/地区/网关断连尝试。网关可能瞬时中断，失败应可观测；不能把单次成功当作稳定性SLA。

## 独立验收与第二候选修复

首次独立验收96/101通过，A10/A12/A30/A34/A56失败（完整原结果 `/tmp/collector-independent-result.json`）。Runtime已先退回Build Action5，之后才修改实现：

- A10：SSR和手机PATCH保存空绑定暂停草稿保留 `collector_skill_required`，不因保存丢失警告。
- A12：所有频道领域写边界与API同时拒绝 `connectorIds` 和 `connectors` 旧字段，不静默忽略。
- A56：管理员JSON创建用户显式给free；不改变底层bootstrap/createUser默认语义。
- A30：KPI显示实际相邻24h计数及变化率；前期为0明确不可计算，不伪造百分比。
- A34：手机导航默认收起，提供aria-controls/aria-expanded展开收起；桌面仍可见。

完整回归333/333通过（`/tmp/collector-repair-full-suite-retry.log`），手机PATCH暂停原因小修后的受影响测试11/11通过（`/tmp/collector-repair-final-focused.log`），差异格式检查通过。前一次任务被会话中断的取消日志保留，不作为通过证据。

浏览器实测1440px/390px：无横向溢出；桌面导航可见且按钮隐藏，手机默认navHeight=0，展开后可见，再收起不可见；4个KPI率，测试1→2对应+100.0%。日志 `/tmp/collector-repair-visual-retry.log`，截图 `/tmp/collector-repair-overview-{1440,390}.png`、`/tmp/collector-repair-mobile-open.png` 均已读取核对。

## 部署与限制

- Build尚未重启生产、应用生产迁移或创建真实采集Skill。
- 生产切换会自动暂停无Skill的旧频道，后续需用户提供Skill、管理员审批、绑定并手动启用。
- 当前资源保护为RLIMIT与采样watchdog，不是每任务硬cgroup/磁盘配额；HTTPS CONNECT只限制主机/IP/端口，不解密路径。
- 相关操作与权限边界见 `docs/collector-skill-execution.md`，前端契约见 `docs/api-changes-collector-skills.md`。
