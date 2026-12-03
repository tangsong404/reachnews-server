# Ask 私人持久对话后端发布 · 2026-12-03

已于2026-12-03 08:13（Asia/Shanghai）按用户明确授权部署，代码3ae16e081bd540c6a0116f89d37e08baa139fd68，固定发布/opt/reach-news/releases/3ae16e0。三个服务绝对ExecStart切换，保持dsh:dsh、原WorkingDirectory/DB/模型/主密钥不变。旧df08a01保留。

## 范围与协议变更

每用户×日报私人会话、消息FIFO后台执行、事件/SSE恢复、取消、私人文本文件与需用户确认的频道/follow管理已接入。Ask不提供连接器工具、不解密来源凭据；联网搜索明确未配置。前端需按ask-backend-api.md接入：POST Ask为202异步且需要稳定requestId，不是旧201即时answer；SSE为持久事件同步，不是字级流，执行中后发消息排队而非即时steering。

旧sessions/asks没有作者，不迁移、不返回私人接口、不灌入模型，但原表/内容保留。此次不修改客户端、不安装搜索、不进行生产模型测试。

## 备份与数据保全

停服一致性备份/var/backups/reach-news/ask-private-2026-12-03T00-13-21Z，目录root0700、数据库/state0600，保存原三个服务drop-in。发布前无活跃采集任务。

发布前后摘要一致：users6、原mobile/admin会话12、channels8、订阅6、runs70、briefs10、items342、skills9、files111、图标7、审批7、集中变量/授权各5；旧sessions10、asks4逐行摘要不变。未修改密码、Cookie密文、主密钥、频道状态或历史内容。新增Ask独立表，无旧数据分配给私人会话。

## 验证

开发最终全量519/519、固定release以dsh身份Ask专项51/51通过（临时SQLite、本地模型SSE桩，无真实凭据/付费模型），包含多进程幂等/抢占、用户隔离、权限撤销、取消、提案确认和文件安全。

公网验证：health200、合法mobile主体私人快照200、重复打开同conversation、事件快照200；空消息400 invalid_message、不存在会话404、无Bearer401。旧sessions/asks数量及内容保留，执行数未增加，模型请求0。验证GET会惰性建立一个合法用户×真实日报的空私人会话，特此记录；没有写测试消息、任务、提案或文件。两分钟临时mobile维护会话已删除，原会话数恢复。

三服务active/running、NRestarts0，成功切换后error级日志无新增。没有宣称真实生产模型回答已验证；前端联调与真实模型验收需后续安排。

## 回滚注意

原服务覆盖文件已备份。回滚旧代码会重新启用旧共享Ask占位读取路径，存在已知隐私问题，不应把简单恢复ExecStart当作安全回滚；如必须回退应先禁止旧Ask接口访问并评估客户端兼容。不要覆盖恢复旧数据库抹去上线后的私人消息，新表可保留。代码仅本机提交部署，未git push。
