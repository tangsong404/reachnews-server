# Ask审批v2与后台提示词发布 · 2026-12-03

2026-12-03 18:07（Asia/Shanghai）按用户授权部署82d3977d4c483a157e184d521aaf5264fee08831，固定发布/opt/reach-news/releases/82d3977。原3ae16e0保留；三服务ExecStart切换，WorkingDirectory、dsh身份、凭据主密钥及环境不变。

## 发布验证

开发全量554/554，固定release以dsh身份专项45/45通过（临时SQLite+本地模型桩，不调用生产模型）。生产无活跃采集／Ask运行，已有8次Ask completed、1张legacy pending卡。

先在root0700私有副本验证旧CHECK表迁移：原43表原字段逐行摘要一致，迁移幂等、FK与integrity正常；正式停服备份后迁移并重复验证，原数据保持。新增v2字段及ask_decisions；旧pending卡无toolCallId/checkpoint，不自动恢复、不扩权，不接受v2决定。用户需要重新提出动作。

正式备份：/var/backups/reach-news/ask-v2-2026-12-03T10-07-19Z；数据库/state0600、目录0700，原三服务drop-in保留。预演副本：/var/backups/reach-news/ask-v2-rehearsal-2026-12-03T10-05-21Z。

上线：health双端正常，三个服务active/NRestarts0。公网私人快照protocolVersion2、approvalContinuation/askPromptEditable均true；后台Agent页可见Ask编辑器。首次烟测错误期待默认未自定义也显示reset按钮，实际页面只有自定义后展示reset，已修正烟测断言，未修改产品或生产提示词。

未创建新消息／执行／决定、未应用业务变更、未触发真实模型，维护临时会话均删除。旧shared sessions10/asks4与私人Ask数据保留。前端应按v2严格202决定协议+requestId/expectedVersion接入，不能fallback v1。

后台提示词编辑位置：/admin/agents，Ask agent。保存后对下一次初始执行或审批恢复生效；自定义后可恢复默认，空文本保存也恢复默认。固定权限guard不允许后台编辑。未代用户修改提示词。

回滚：不能在存在waiting_approval／决定恢复任务时简单回滚到v1；旧版不能理解等待状态，且v1decision语义为直接apply，需先停止Ask接入、处理在途任务并评估协议后再做受控回滚。不要恢复旧DB覆盖新增消息／决定。
