# 集中环境变量发布 · 2026-12-01

> **已停用（2026-12-16）**：连接器凭据已改为每用户自连、服务端按用户加密保存；管理端环境变量入口已下线，旧集中变量不再注入采集，并已迁移到各配置者个人凭据。本文件仅保留历史记录，当前方案见 [user-connector-credentials.md](<docs/user-connector-credentials.md>)。


发布代码：`3990a2ce55d773d6e91705431f643501319a7241`；固定目录 `/opt/reach-news/releases/3990a2c`。原发布 `bdcf9e3` 保留。已于 2026-12-01 10:36（Asia/Shanghai）上线。三个服务的 `login-hotfix.conf` 绝对 ExecStart 均已切换，继续以 dsh:dsh 运行，WorkingDirectory、数据库与模型配置保持不变。

最终一致性备份：`/var/backups/reach-news/environment-2026-12-01T02-36-35Z`（root:root 0700）；database.sqlite 与敏感摘要 state.json 均 0600，原三个服务 drop-in 已保留。未备份或改写主密钥文件，原 `/etc/reach-news/env` 仍为 root:root 0600。

## 发布范围与检查

- 后台「配置 → 环境变量」集中加密存储、按连接器获批包版本授权、批准脚本运行时注入；不自动迁移旧专用凭据，不自动授权连接器。
- 补充统一管理员档位门禁、会话绑定 CSRF 及旧页面包版本检查；free/pro 仍可正常使用手机端登录，但不能取得或使用后台会话。
- 不改生产凭证值或加密主密钥，不新增生产测试账号/连接器/变量。
- 开发全量 368/368 通过；固定 release、dsh 身份、临时数据库中新增专项 19/19 通过。
- 数据库与各服务 drop-in 停服备份；对 users/admin_sessions/channels（排除启动检查会刷新的 updated_at）/runs/briefs/items/skills/原专用凭据和审批逐项摘要核对。

## 发布过程中的就绪检查修正

第一次尝试在 systemd `Type=simple` 服务刚 active 后立即查新表，应用尚未完成初始化，检查报表不存在并触发自动回滚。已核对三服务恢复 `bdcf9e3`、原业务数据未变、新表当时未创建。首次备份保留于 `/var/backups/reach-news/environment-2026-12-01T02-35-34Z`。

部署检查已改为先等待两个本地 HTTP health 就绪，再核对 schema 和业务数据。systemd active 不能代替应用或数据库就绪。

## 最终验收

- 三服务 active/running、NRestarts=0；本次成功切换后 error 级日志无条目。
- 公网 API `/health` 200、后台登录页 200；管理员访问 `/admin/environment` 200，带 no-store、CSRF 和新增入口；匿名访问 302，缺 CSRF 的 POST 403。手机 API 无 Bearer 仍为 401。
- 没有提示主密钥缺失；没有输出任何生产 Key、密码、Token、密码哈希或密文。
- 为验收管理员页创建了一个两分钟有效的临时维护会话，用完已删除，最终会话数量恢复；没有改用户密码或创建测试用户。
- 6 用户、10 个原会话、2 频道、8 运行、7 日报、288 素材、2 技能及原专用凭据/审批的内容摘要与备份一致（频道排除启动检查的 updated_at）。新增集中变量与授权表均为 0 行，没有注入测试凭证。
- 发布是本机固定版本部署；未执行 git push，不声称远端已更新。

## 使用与回滚

使用说明见 [集中环境变量](<environment-variables.md>)。发布后需刷新后台，进入「配置 → 环境变量」，添加变量，再明确授权已声明对应键的获批连接器。保存后不回显值。

回滚代码必须恢复三个服务 drop-in 中的绝对 ExecStart，并保持 dsh 运行身份、原 WorkingDirectory 与 DB_PATH。新增两表是增量 schema，可随旧版本保留；不要直接恢复旧数据库覆盖上线后的新写入，也不要删除或轮换主密钥。
