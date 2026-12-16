# 连接器凭据改为用户自连（2026-12-16）

## 目标与结论

连接器账号从“管理员在服务端统一预置”改为“每个用户在自己的客户端自己连接”。服务端按 `(user_id, skill_id, key)` 用 `REACH_CREDENTIAL_KEY` 做 AES-256-GCM 加密保存；**采集运行时只读取频道所属用户的凭据**，不再读取管理员集中环境变量，也不把这些凭据跨用户共享。定时采集仍由服务端执行。

## 数据与运行时

- 新表 `user_connector_credentials(user_id, skill_id, key, encrypted_value, updated_at, updated_by)`，主键 `(user_id, skill_id, key)`，随 `src/db.mjs` 的 `CREATE TABLE IF NOT EXISTS` 初始化。
- 解析入口 `src/user-connector-credentials.mjs`：
  - `readUserConnectorCredentials(db, cap, userId, { secret })`：只读该用户的凭据；缺少任一键明确报 `credential_required`，消息提示“尚未连接…请在客户端填写 KEY 后重试”。
  - 每次 Shell 执行前重新读取，因此用户在客户端解绑/轮换后，正在进行的运行下一次 Shell 也会立即按新状态失败，不会继续使用旧凭据。
  - 校验连接器版本、脚本、许可键未变化（`skill_permission_changed`）；密钥需能解密（`credential_invalid`）。
  - 不会回退到旧的 `collector_environment_variables`、`collector_environment_grants` 或 `collector_skill_credentials`。
- 运行链路：`run-engine` 把频道 `user_id` 作为 `ownerId` 传给 `runChannelAgent` → `runCollectorAgent` → `collectorTools(userId)`。频道主人是谁，就用谁的连接器凭据；订阅者或其他用户无法使用、也无法修改。
- 管理端旧「环境变量」入口已下线；管理员在连接器详情页只能看到“每个许可键当前有多少位用户已连接”，看不到用户列表、值或掩码。旧「保存连接器专用凭据」表单与接口已移除。
- 旧集中变量和旧的共享凭据仍可通过一次性迁移脚本转入个人凭据（见下）；迁移后生产数据库不再保留中央值。

## 用户端 API

均需 `Authorization: Bearer <mobile session>`，只能操作当前登录用户自己。

| 方法 | 路径 | 响应 / 说明 |
|---|---|---|
| GET | `/api/v1/connectors` | `{items:[{id,name,kind:"skill",description,iconUrl,version,keys:[{key,configured}],connected}],nextCursor}`，只含安全元数据与当前用户连接状态 |
| GET | `/api/v1/connectors/:id/credentials` | `{id,name,keys:[{key,configured}]}` |
| POST / PUT | `/api/v1/connectors/:id/credentials` | 请求 `{key,value}`；`200 {key,configured:true}` |
| DELETE | `/api/v1/connectors/:id/credentials/:key`（或 `?key=` / JSON `{key}`） | `200 {key,configured:false,changed}` |

保存校验：连接器当前可用且版本已批准、键在该连接器的许可列表内；值非空、不含控制字符、不超过 16384 字符；写入在 SAVEPOINT 内并再次校验审批。错误码：`invalid_credential`、`credential_not_permitted`、`collector_unavailable`、`skill_approval_required`、`skill_not_found`、`unauthorized`。值永不回显：页面、接口响应与审计仅记录键名；每个用户独立行，互不影响。

## 旧数据迁移

`scripts/migrate-user-connector-credentials.mjs`：

- 对每个旧的 `collector_environment_variables`，归属到其 `updated_by` 用户；若该用户存在，就按 `collector_environment_grants` 里仍获批准且许可该键的连接器，复制同一密文到 `user_connector_credentials`。生产上 5 个变量都是 admin 用户配置的，因此迁移到 admin 自己的账号。
- 随后删除已迁移的集中变量/授权；旧的 `collector_skill_credentials` 同样按 `updated_by` 转到个人；无法归到有效用户或未批准连接器的条目保留并报告。
- 不打印任何值、密文或主密钥；迁移在单个事务内完成，先备份数据库。
- 迁移后：admin 自己的频道继续可用；其他用户（如 tonywu、tangsong404）的频道若要使用带凭据连接器，必须各自在客户端连接，运行会以 `credential_required` 明确失败。

## 不兼容变化

- `GET /api/v1/connectors` 从固定空列表改为返回当前用户连接器目录（安全元数据 + 连接状态）。
- 管理端 `/admin/environment`、`/admin/skills/:id/credentials` 被移除；管理员不再能查看或代填连接器凭据。
- 采集失败码与提示新增：`credential_context_required`（运行缺少频道主人）、`credential_required`（该用户未连接）、`credential_invalid`（密文不可解密）。

## 客户端接入要点

1. 频道创建/编辑时列出 `GET /api/v1/connectors`，对 `connected=false` 的连接器展示“去连接”。
2. 连接器详情逐个键填写；保存成功只返回 configured，不要把值留在本地明文日志。
3. 凭据属于当前登录用户；切换账号后必须重新拉取连接状态。
