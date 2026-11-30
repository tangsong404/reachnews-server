# 公开频道创建者展示部署 · 2026-11-30

已部署代码 `bdcf9e300bc17398029c54b264c6e6fcaa2590a2`，固定发布 `/opt/reach-news/releases/bdcf9e3`。原发布fe01469保留。三个服务绝对ExecStart均切换，dsh运行、WorkingDirectory/数据库/模型配置不变。

本次只在统一频道DTO与cursor摘要增加creator安全展示对象；未部署已取消的独立环境变量功能，确认生产无collector_skill_environment表。原凭据功能保留。

发布前全量349/349通过、独立隐私审查无阻塞。发布后在固定release目录、dsh身份、临时DB运行test/channel-creator.test.mjs通过，涵盖发现/订阅/详情/同步/私有权限/删除创建者/当前昵称头像。没有在生产创建测试账号或测试频道，没有复用用户密码。

停服一致性备份 `/var/backups/reach-news/creator-2026-11-30T07-46-47-366Z`（0700），包含database.sqlite、原服务drop-in和敏感state.json0600。上线逐项比对密码/删除状态/会话不变，6用户2频道8运行7日报288素材2技能数量不变；一个已暂停频道updated_at因启动可用性检查刷新，其他频道字段与公开状态不变。

三服务active/NRestarts0、无error日志，公网API健康200、后台登录页200。用户API仍需Bearer；未授权不开放频道/用户列表。部署不是自动公开原本私有的频道。

前端读取creator{id,name,avatarUrl}，仅published频道、未删除创建者返回；其余null。owner关系字段不变，邮箱等私人资料不下发。创建者资料变更刷新列表/详情，不保证单独触发channel.updated_at游标增量。
