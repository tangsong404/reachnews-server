# 后台重置密码命中旧删除账号：修复与部署

日期：2026-11-30。生产发布 `fe0146989cbac6d46d05a57e9ae53fa1eb805cf3`，固定目录 `/opt/reach-news/releases/fe01469`；三服务绝对ExecStart已切换，WorkingDirectory/DB/模型/dsh运行身份不变。

## 根因与证据

先前登录身份查找已排除软删除记录，但后台POST `/admin/users/password` 独立按昵称取created_at最早的用户，漏了deleted_at过滤。生产审计确认2026-11-28 18:09:44和2026-11-28 01:17:25两次user.password.reset指向已删除旧同名账号；新账号最后一次自助user.password.change为2026-11-26 14:40:46。不能把用户所述修改无效归因于输错密码。

## 修复

- 后台重置昵称查询显式 deleted_at IS NULL，再按目标ID更新/撤销会话/记录审计。
- 领域setPassword禁止写已删除用户ID。
- 领域changePassword查找也排除已删除ID；旧记录保留，不恢复不迁移密码。

新增真实HTTP回归：一旧删一新活同名，后台重置成功后新密码登录200且user.id为活账号，旧账号hash/删除状态不变、旧新原密码401、重置前token401、审计归属正确；仅删除账号拒绝重置，领域两入口均拒绝已删ID。独立只读审查无阻塞。

完整回归348/348通过、0失败0跳过；focused7/7通过。日志 `/tmp/admin-reset-live-full.log`、`/tmp/admin-reset-live-focused.log`。

## 生产

一致性备份 `/var/backups/reach-news/reset-live-2026-11-30T01-29-30-602Z`（0700，包含database.sqlite、原服务覆盖、identity-state.json0600）。

上线后逐项比对：所有password_hash/deleted_at保持不变，sessions保持不变，后台重置SQL目标等于当前活账号。API健康200、后台登录200、三服务active/NRestarts0/error日志无新增。

**没有代用户实际重置任何生产密码**。此前重置改到旧账号，新账号密码仍是原值；需要管理员现在重新重置当前账号或走绑定邮箱找回，再登录验证。用户在会话中曾公开过的旧密码不应直接沿用，建议另设新密码。
