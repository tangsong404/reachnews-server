# 新会话从这里开始

最后核实：2026-12-30（Asia/Shanghai）。

请先阅读 **[完整交接与避坑清单](<docs/session-handoff-2026-11-30.md>)** 与 **[12月1日集中环境变量发布增量](<docs/environment-variables-deployment.md>)**，以及 **[仅Shell入口发布增量](<docs/shell-entrypoint-deployment.md>)**，再核对当前状态；旧交接中的版本、登录待确认与环境变量取消状态以本页及增量为准，不要直接重启或重部署。

关键事项：

- 生产固定发布为`0651995`（2026-12-30 上线模型自定义请求头），不是仅文档更新后的主工作区HEAD；systemd绝对ExecStart通过名为login-hotfix.conf的drop-in指定。三个服务以dsh运行。采集入口仍仅批准.sh；有Go源码模块的包可启用管理员准备的离线Go内部依赖，不开放Go工具入口，见[Go环境修复与上线结果](<docs/go-collector-runtime.md>)。旧3b66cba/8f53404/3990a2c保留。
- 频道编辑userId漏存已修：归属与配置同事务保存，新owner清自身订阅，旧owner不自动订阅且不能凭旧缓存改/删；全量468/468、固定release专项22/22通过。游戏视界12月2日13:26被用户手机端软删，原归属转移当时未成功；用户明确要求后于13:58已恢复，仅解除软删并保持暂停/原tangsong404归属，未转admin，原5次运行保留，见[归属修复发布](<docs/channel-ownership-transfer-fix.md>)。
- heybox-research于12月2日14:10按用户新ZIP替换，14附件（含原MIT LICENSE），hash4ef0bc69…，ProxyFromEnvironment已修；原query.sh/HEYBOX_COOKIE范围不变，离线代理/TLS测试和编译通过，未触发真实采集。见[小黑盒包替换记录](<docs/heybox-package-replacement-2026-12-02.md>)。
- public-news于12月2日16:28按用户确认原ID更名替换为dev-news，12附件/hash02c99f87…，原图标/绑定/启用状态与query.sh无凭据授权保持，新增Linux.do RSS，离线test/build通过、未启动采集，见[dev-news替换记录](<docs/dev-news-package-replacement-2026-12-02.md>)。
- x-research于12月2日16:54按新ZIP更新，9附件（含MIT LICENSE）/hashecf056d9…，原ID/图标/绑定及query.sh/X_COOKIE范围不变，完整Cookie解析和环境代理等8项离线测试、编译通过，未执行真实X请求，见[X包替换记录](<docs/x-package-replacement-2026-12-02.md>)。
- Ask私人后台Agent已于12月3日08:13**部署3ae16e0**，全量519/519通过：每user×brief独立会话、持久队列/事件/SSE恢复、取消、私人文件与需用户确认的channel/follow操作。用户最新明确Ask不携带任何连接器工具、不解密来源凭据；search明确未配置。旧共享sessions/asks不迁给个人，不再作为新接口fallback。新POST为202异步且需requestId，前端必须按[Ask后端API](<docs/ask-backend-api.md>)联动，UI参考[设计稿v1.1](<docs/ask-ui-design.md>)；固定release专项51/51通过，公网快照/事件通过，旧sessions10/asks4保留，未触发真实模型，见[Ask上线记录](<docs/ask-deployment-2026-12-03.md>)。
- Ask审批v2与后台Ask提示词编辑已于12月3日18:07**部署82d3977**，全量554/554、固定release专项45/45通过；生产副本及正式迁移原43表数据保全、FK/integrity正常，公网protocol2与后台编辑器验证通过。新增waiting_approval持久暂停、202可信决定+稳定requestId/expectedVersion、原execution/toolCall恢复、本地动作与receipt同事务、紧凑summary/effects/warnings与失权后最小receipt；Ask业务提示词在后台agent页可覆盖/恢复，固定权限guard不可编辑。前端按[审批v2契约](<docs/ask-approval-v2-api.md>)、[完整Schema](<docs/ask-approval-v2.schema.json>)和[13组fixture](<docs/fixtures/ask-approval-v2.json>)联调，不能fallback v1直接apply。用户客户端交接只读，未改客户端；未触发模型或业务变更，1张旧legacy pending卡保留但不能v2授权，见[审批v2部署记录](<docs/ask-approval-v2-deployment-2026-12-03.md>)。
- Ask用户Agent v3已于12月4日20:05**部署23acfbd**，全量606/606、固定release专项52/52通过；副本及正式迁移原44表保全、FK/integrity正常，旧3个日报私人会话保留不混史；公网protocol3、用户Agent、state/events/存档列表及旧入口同Agent核验通过，见[用户Agent v3上线记录](<docs/ask-agent-v3-deployment-2026-12-04.md>)。每用户唯一Agent；存档SAVE保存快照继续、CLEAR另行清空、ARCHIVE存档+清空、RESTORE先保全非空当前再复制到新上下文，不合并、不重跑旧工具审批。个人说明Agent级独立且enqueue冻结版本，不覆盖后台system/固定guard；消息按稳定ID/segmentSeq/isFinal分气泡，Agent状态epoch/revision与conversation事件cursor独立。无连接器工具/来源凭据/search仍不可用。旧brief入口汇主Agent，旧v2上下文不混史、只读并可取消但不可新决定；部署前需处理旧在途任务，不能擅自迁移grant。前端按[用户Agent v3](<docs/ask-agent-v3-api.md>)及[Schema](<docs/ask-agent-v3.schema.json>)/[fixture](<docs/fixtures/ask-agent-v3.json>)联调；存档含消息/已存安全上下文/文件，不含内部思维链或未持久化模型状态，模型窗口仍有预算。
- GitHub origin已配置为tangsong404/reachnews-server（仓库专用SSH Deploy Key，私钥仅在.git本地，不入库）；master已推送。PR #1 Data Dense后台已merge并于2026-12-07T02:49:45Z发布aa13804：全量641/641、固定release专项89/89、隔离Chromium 196项/41截图通过。4处交互补修、captcha真实noop零审计与全掩码；53表逐行摘要不变、Ask仍protocol3、服务active/NRestarts0。PR无效人工Comet元数据经用户授权以master恢复，原4份资料byte-for-byte保留普通docs/reviews目录，Hook未关闭、无活跃Comet。见[PR集成审查](<docs/reviews/pr-1-integration.md>)与[发布记录](<docs/pr-1-data-dense-deployment-2026-12-07.md>)。
- 连接器凭据已改为用户自连（2026-12-16 部署3b66cba）：每用户加密存`user_connector_credentials`，运行时按频道主人解析，管理员集中变量/凭据表单/环境变量入口下线；5个旧变量已迁移到 admin 个人凭据(0泄漏)，tonywu仅无凭据finance-news不受影响。X实测`network_error`待更新X_COOKIE，GitHub成功。见[说明](<docs/user-connector-credentials.md>)与[上线记录](<docs/user-connector-credentials-deployment-2026-12-16.md>)。
- 日报正文结构已改（12-14部署7447338）：writer提示词与`daily-brief-writing`改为每个小标题下2–4个短段、段间空行、仅真正并列时用列表；JSON示例与默认提示词同步；多段结构有回归用例。见[说明](<docs/brief-paragraph-structure-2026-12-14.md>)。
- 「去AI味」writer技能已于12-14替换：原`lieflat-less-ai-tone`保留ID改为`qu-ai-wei`（上游`LifelongLazyLearner/qu-ai-wei@19e0600`，7附件，MIT），writer/enabled不变；旧目录与数据库备份在`/var/backups/reach-news/qu-ai-wei-2026-12-14T05-06-20Z`。见[替换记录](<docs/skill-qu-ai-wei-replacement-2026-12-14.md>)。
- 出口代理已于12-14晚由sing-box切换为mihomo（`reach-egress-mihomo.service`，127.0.0.1:17890，29个VLESS/Hysteria2节点自动选路）；X与GitHub均走该出口并实测各取回1条，旧sing-box服务禁用保留。见[mihomo切换记录](<docs/collector-egress-mihomo-2026-12-14.md>)。节点凭据仅在`/etc/reach-egress/mihomo.yaml`(0640 root:reachvpn)。
- X与GitHub采集出口已分流（2026-12-14 部署2616be0）：仅`x-research`/`github-research`经本机sing-box `127.0.0.1:17890`（`reach-egress-vpn.service`）出网，域名白名单，失败不回退直连；其他连接器直连。订阅/节点仅存root目录，环境变量在`/etc/reach-news/env`。实测X/GitHub各取回1条，直连小红书正常。见[出口分流文档](<docs/collector-egress-routing.md>)与[上线记录](<docs/collector-egress-deployment-2026-12-14.md>)。
- 模型配置已改为后台「模型」页填写（2026-12-14 部署d0fcc2e）：基础地址/模型/协议/API Key加密存库，页面与审计不回显，留空不改；后台优先、为空才回退`LLM_*`。频道/采集/写作/Ask统一走`makeModelRuntime(db)`。2026-12-30 核实后台模型配置源为 admin（本次上线未改配置值），当前未配置自定义请求头。见[模型配置说明](<docs/model-config-admin.md>)与[上线记录](<docs/model-config-deployment-2026-12-14.md>)。
- 模型自定义请求头已上线（2026-12-30 部署0651995）：后台「模型」页支持多行 `Header-Name: value`，请求头值加密存 `modelHeader:<名称>`，页面与审计只显示名称不回显值；留空不改、新内容整体替换，提供清除请求头按钮；pi-ai 调用与写作回退手动 fetch 均注入。全量663/663、固定release专项13/13通过，54表摘要不变、三服务active/NRestarts0。见[模型自定义请求头上线记录](<docs/model-headers-deployment-2026-12-30.md>)。
- 连接器是产品名，Skill是实现；会员只有admin/free/pro。
- 用户12月1日重新选择并授权部署集中「环境变量」页，现已上线；按当前获批包版本显式授权，原连接器专用凭据兼容保留。后台统一限制admin档位，不让free/pro获得或使用后台会话；手机登录不受影响。
- 运行记录/详情已有正式「终止运行」，采集工作目录允许read_file/write_file，stdout捕获与rednote-note正文入库闭环已补齐；取消跨服务持久化，取消后不得发布，自动失败最多3次重试。详见[终止与素材闭环修复发布](<docs/run-cancellation-and-collector-files.md>)。
- 日报已新增connectors:[{id,name,iconUrl,deleted}]，按本期引用素材归属；连接器软删保留历史图标、撤销执行授权。同名归档不可覆盖导入。全量445/445、固定release专项15/15通过，见[日报连接器API与发布](<docs/api-changes-brief-connectors.md>)。
- Writer复用固定release专项19/19通过。同一运行dispatch_writer默认复用成功稿/正在执行的Promise，只有rewrite=true+revisionReason才重写；返回完整正文及readyToPublish，见[Writer重复执行修复](<docs/writer-reuse-fix.md>)。
- 用户17:33上传统一输出skills.zip已17:43替换生产：github13附件hashd3fccf82…、rednote24附件hash6ff4ef9b…，原ID/图标/query.sh与GITHUB_TOKEN/XHS_COOKIE范围保持，仅授权补回小红书受控代理；新public-news11附件hashbf829e3f…停用未审批。collect统一ok/items，不再按连接器加平台专用适配，见[包替换记录](<docs/skills-bundle-replacement-2026-12-01.md>)。
- 用户14:34手动运行已真实发布1篇日报（11素材），后16:59 GitHub任务因旧输出schema转换被挡已由用户取消。新包只做无凭据离线test/build，不自动采集/启用频道、不重复Cookie状态检查。
- 登录查找与后台重置密码曾分别命中已删除旧同名账号，两条路径已修复；**用户已确认登录问题解决**，不再是待确认事项，没有代用户改密码。
- 历史reach-news-login-hotfix工作树已按用户要求不备份删除，已合并分支fix/live-account-login仍保留；客户端reachnews-brief未动。
- 凭据权威来源是root0600的 `/etc/reach-news/env` 和数据库密文；完整交接列有变量名、网关配置、SSH入口、权限和安全使用办法。**不把真实Key／密码／Token放入Git文档，不随意轮换加密主密钥。**
- Comet核实时无selection、无活跃未归档需求；下一会话按实际配置重新检查，普通任务不自动初始化Comet/Eval。

当前用户请求优先；交接不是额外的部署、账号重置或密钥轮换授权。
