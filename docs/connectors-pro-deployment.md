# 连接器命名与Pro档位上线记录 · 2026-11-28

固定发布 `/opt/reach-news/releases/20c4eaf`，代码提交 `20c4eaf3caed5878fba544d2ccfdf984b4d0a6fd`。三服务仍以dsh运行，绝对ExecStart更新至此目录，工作目录/数据库/素材/图标/模型配置不变。

恢复产品名称“连接器”，导航提供独立 `/admin/connectors`；底层继续用户Skill、独立子采集Agent、脚本版本审批和SVG图标。通用技能页保留写作/主Agent技能用途。连接器上传默认collector角色且停用，审批后可绑定频道；上传/停启/删除后回连接器页，未审批状态明确提示。

会员仅admin/free/pro，Pro继承原付费10频道/Ask/配图权益。上线实际迁移2条用户（含已删除记录）与1个未使用邀请码；按备份逐项比较，只改变tier，密码、ID、删除状态、会话、邀请码码值/状态/备注等保持不变。未知显式tier输入不会落为admin；底层省略tier的bootstrap默认仍保留。

验证：完整347/347通过，0失败0跳过；focused33通过；迁移幂等和密码会话保持测试通过。Chromium1440/390连接器列表/详情/用户/邀请码无横向溢出，连接器标题正确，Pro下拉存在，不显示旧档名。

备份：`/var/backups/reach-news/pro-2026-11-28T10-13-07-185Z`（0700），database.sqlite、服务覆盖和含敏感字段的state.json（0600）仅root可读；旧发布2444bf6保留。

上线检查：users/admin2 free2 pro2；邀请free作废1已用2、pro未使用1；sessionsUnchanged=true，usersExactlyMigrated=true，invitesExactlyMigrated=true，其他数量不变。API健康200、登录页200、连接器未授权302；三服务active、NRestarts0、无error日志。

前端字段 `collectorSkillIds`/`collectorSkills`/`iconUrl` 与端点不变，仅展示名恢复连接器；tier/capabilities.tier变为pro，前端需刷新me更新旧缓存。历史归档规格和审计不改写，当前接口文档已更正。
