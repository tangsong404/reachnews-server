# 用户级Ask v3生产发布 · 2026-12-04

2026-12-04 20:05（Asia/Shanghai）按用户明确授权部署23acfbd785e0ae19e7afb0aa986410ee6bcafdd3，固定release /opt/reach-news/releases/23acfbd。三个服务绝对ExecStart由82d3977切换，dsh身份、WorkingDirectory、模型及密钥环境不变。旧release保留；本次未修改客户端。

## 发布范围

每用户唯一长期Agent，日报只作为可选source；SAVE存档后继续，CLEAR独立清空，ARCHIVE存档+清空，RESTORE保全非空当前后复制到新上下文且不重放旧工具审批；个人说明Agent级独立、冻结到新执行，不随存档覆盖；显式消息ID/segmentSeq/isFinal分泡与独立epoch/revision状态。审批仍严格v2暂停/可信决定/原执行恢复，Ask不带连接器执行或来源凭据，搜索明确未配置。

旧brief URL汇入主Agent；旧kind=brief私人会话保留且不会自动混入，显式ID可只读/核对receipt/取消，不能新批准旧动作。最早共享sessions/asks不导入。

## 前置与备份

生产无采集queued/collecting/writing、无Ask queued/running/waiting_approval；Ask已有13completed/2cancelled，1张早期legacy pending（其execution已completed）保留不迁移授权。原有3个旧私人日报会话保留。

私有预演副本：/var/backups/reach-news/ask-v3-rehearsal-2026-12-04T12-01-18Z。正式备份：/var/backups/reach-news/ask-v3-2026-12-04T12-05-24Z。目录root0700，database/state和旧Ask工作文件tar0600，保存三个旧drop-in；凭据及内容不输出日志。

副本及正式迁移均两次幂等运行，通过integrity_check/foreign_key_check；原44张表原字段逐行摘要保持，未合并旧上下文或改写历史内容；新表创建后Agent数0，直到首次合法访问才惰性初始化。切换启动后再核对原44表一致。

## 测试与上线核验

开发最终全量606/606；固定release以dsh身份专项52/52（临时SQLite、本地可控SSE模型桩、无生产凭据）通过，包括存档/还原/文件哈希/FD竞态、跨进程请求与上下文generation、用户隔离、来源撤权、状态重连、多气泡与审批真实恢复。

公网GET验证：/api/v1/ask返回protocolVersion3及persistentAgent/contextSnapshots/messageSegments/personalPrompt等capability；profile读取200、state idle且独立events200、snapshots列表200、conversation快照200；从可见日报入口取得相同主Agent/context且无旧历史混入；无Bearer401，旧kindbrief decision409 legacy_context_read_only。无新增execution/decision/snapshot，无模型请求、业务写入或提示词修改。该合法GET惰性创建了一个真实用户的空Agent/context和初始状态记录，未删除，也没有测试消息。两分钟维护mobile session已清理。

三个服务active/running、NRestarts0、20:05:25后error级日志无新增。存档/还原变更不在生产用户上下文上试执行，以固定release可重复专项验证为准；本次不宣称真实付费模型已验收。

## 客户端与回退

前端需按ask-agent-v3-api.md及Schema/fixture接入主Agent、个人说明与存档列表，分别保存Agent状态event cursor、conversation event cursor、message seq；isFinal仍为SQLite wire数值0/1/null，非boolean。旧brief入口虽兼容指向同一Agent，新UI仍必须检查protocolVersion/capabilities。

不可在有新generic上下文或waiting审批时盲目回退到v2：旧代码以brief绑定访问，不能理解所有v3数据/新协议。先禁止新Ask写入、明确处理在途任务/授权并评估回退；不能恢复旧DB覆盖上线后新消息/存档/决定。未git push，仍无Git远程仓库。
