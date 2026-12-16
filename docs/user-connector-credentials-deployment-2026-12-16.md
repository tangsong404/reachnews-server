# 用户级连接器凭据上线（2026-12-16）

部署版本 `3b66cbaec6afbc525bc74be4cc96415680945a4b`，固定 release `/opt/reach-news/releases/3b66cba`，由 `7447338` 切换（12:20 CST）。

## 结果

- 采集运行时只按频道所属用户读取 `user_connector_credentials`，不再读管理员集中环境变量或旧的共享凭据。
- 用户端 API `/api/v1/connectors` 与 `/api/v1/connectors/:id/credentials` 已上线；凭据值不回显，审计只记键名。
- 管理端「环境变量」入口与连接器凭据表单已下线，`/admin/environment` 返回 404；连接器详情页只显示各键有多少用户已连接。
- 旧集中凭据一次性迁移：5 个变量全部归属 admin 用户个人凭据（GITHUB_TOKEN、HEYBOX_COOKIE、TAVILY_API_KEY、XHS_COOKIE、X_COOKIE），对应 5 个连接器技能；迁移后 `collector_environment_variables`、`collector_environment_grants`、`collector_skill_credentials` 均为 0 行。

## 验证

- 全量测试之前一次通过 657/657；固定 release 专项 64/64（用户凭据模块/HTTP、采集代理、环境凭据执行、连接器许可、后台、契约）。
- 生产迁移脚本：`centralMigrated=5`、`centralKept=[]`、`legacyMigrated=0`、`legacyKept=[]`；54 张表完整性与外键正常，after-start 状态与 capture 一致。
- 生产移动端 API（临时会话）：返回 7 个连接器，admin 的 5 个带凭据连接器均为 connected；响应不含凭据值；临时会话删除。
- 生产运行路径：用 admin 个人凭据解密后经沙箱执行：
  - `github-research` 经代理成功取回 1 条 README；
  - `x-research` 返回 `network_error`；同一时间 mihomo 访问 `x.com` 返回 200，需更新 X 凭据后复测（可能为 X_COOKIE 失效或来源端拒绝，未确认具体原因）。
- 三服务 active、NRestarts 0，切换后 error 日志无新增。
- 备份：`/var/backups/reach-news/user-connector-2026-12-16T04-20-17Z`（数据库 + 旧 drop-in）。

## 其他用户

- admin 自己拥有的 AI前瞻、开源速递、游戏视界等频道继续使用迁移后的个人凭据（以及无凭据的 dev-news/finance-news）。
- tonywu 的「金融资讯」只用 finance-news（无凭据），不受影响。
- 若其他用户之后启用带凭据连接器（如 tangsong404 的金融快车启用 X），须先在客户端连接对应凭据；否则运行会以 `credential_required` 明确失败。

## 备注

- 首次部署尝试因脚本未导出 `BACKUP` 在备份阶段中止；服务被回滚逻辑短暂停止后已立即恢复，再执行成功。最终部署使用了修正后的脚本与上述备份。
- 模型网关 Key 仍待管理员在后台「模型」页填新值；填好前采集运行仍会在模型调用阶段遇到 401。
