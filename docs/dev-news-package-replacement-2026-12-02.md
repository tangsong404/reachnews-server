# public-news 更名升级为 dev-news · 2026-12-02

2026-12-02 16:28（Asia/Shanghai）按用户明确选择“更名替换，保留原身份”，使用上传 dev-news.zip 替换原 public-news。

- 原ZIP SHA256：98bfbba4831637036493c65552505f608b99df4f26bc2ff582d8545664dd3572，未修改源码。
- 保留ID skl_698e3933-b935-4412-86b4-20491dcb6391；名称改为dev-news，没有新增重复连接器。原图标、频道绑定与历史素材/日报引用不变，旧素材内采集时名称快照可继续显示public-news。
- 新包12个附件，原PowerShell脚本按平台规则跳过；query.sh、Go源码/模块/统一输出规范均完整。
- 新内容hash：02c99f87b803970eeb33efebeaf820625f4cbe6aa589b4a7307391ac7c69d686。
- 保留原enabled=true与原scripts/query.sh无凭据授权；不新增任何Key，不自动启用暂停频道，不启动采集。
- 新增Linux.do公开RSS源，仍collect输出统一ok/items；默认all选六源且任一失败整次失败，建议实际任务按需分源、小limit，仍受宿主60秒/200KB输出限制。
- 无凭据离线go test -v ./...与go build通过，涵盖Linux.do默认/分类/标签/帖子RSS、非法URL、失败/空结果及统一输出。使用固定Go1.27.4、离线模块，不请求真实来源；不把单测通过当真实站点采集验收。

## 备份与生产核对

备份 /var/backups/reach-news/dev-news-replace-2026-12-02T08-28-05Z（root0700，DB/state/原目录tar0600）。停服前后核对无活跃任务，DB与新目录原子发布。频道、用户、会话、订阅、素材、日报、图标、凭据密文及集中授权与快照逐项相同；仅目标Skill名称/内容/附件/审批hash与审计有预期变化。

三个服务恢复active、NRestarts0、error日志无新增；collectorCapability可用且keys=[]，DB/新目录逐文件一致，无public-news同名残留记录。原磁盘public-news目录暂保留为旧副本，不参与新ID的DB快照执行，不在本次未经确认删除。

后端代码仍df08a01，本次仅换包，不修改客户端或平台业务源码。没有真实采集验收，没有生成生产测试日报。
