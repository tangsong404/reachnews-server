# 登录身份热修复部署（2026-11-28）

## 修复

代码提交 `259a02496078a70897d6aca0c8aee9778c21ae54`，基于原已部署生产版本 `6f0a5fd`。只修改身份查找与两个邮箱找回入口，另附回归测试：

- 登录昵称/邮箱查询先排除已删除账号，避免旧同名记录挡住新账号。
- 邮箱验证/找回密码必须匹配实际绑定邮箱，不能借邮箱形状的昵称重置其他邮箱账号。
- 不恢复旧账号、不更改密码、不删除历史数据。

## 验证

新回归4项在修改前全部失败，修复后通过；HTTP验证昵称和邮箱均返回当前账号，旧密码401；邮箱形状昵称不能借错误邮箱验证码重置，真正绑定邮箱仍可重置。完整生产基线回归355/355，0失败0跳过（`/tmp/login-hotfix-final-suite.log`）。独立只读审查复核安全边界无剩余阻塞。

## 生产运行位置发生变化

主目录有未接受的采集Skill候选，不能直接重启并加载该候选。实际热修复使用固定干净发布目录：

`/opt/reach-news/releases/259a02496078a70897d6aca0c8aee9778c21ae54`

三个systemd服务的 `login-hotfix.conf` drop-in只覆盖绝对ExecStart，WorkingDirectory仍为 `/var/lib/dsh/reach-news`，沿用原环境文件和绝对DB_PATH，素材/头像/Skill相对路径也保持不变。代码由热修复提交git archive生成，不含采集Skill架构变更；node_modules链接共享依赖。

**未来正式部署采集候选时必须先合入该登录修复，并显式更新/移除这三个ExecStart覆盖；只重启旧工作目录不会加载新代码。** 主目录候选仍在Verify等待用户接受，未修改其源码/候选/批准；热修复不意味着接受采集迁移。

生产备份：`/var/lib/dsh/reach-news/data/backup-login-hotfix-2026-11-28T03-07-08-938Z.sqlite`。

激活后只读检查：tangsong404昵称与绑定邮箱均matchesLiveAccount=true，旧deleted记录仍deleted，用户数量6未变；公网API健康200、后台登录页200，三个服务active、NRestarts0、无error日志。没有用户密码，未代用户在生产实际登录。
