# 采集 Skill 架构生产部署 · 2026-11-28

## 已部署版本

- 采集架构与归档提交：`0e92b61`；独立验收101/101通过。
- 合入生产登录热修复后的版本：`19065c4`（包含 `259a024` 身份查找与邮箱归属修复）。
- 固定发布目录：`/opt/reach-news/releases/19065c4`。
- 生产三个systemd服务均通过现有 `login-hotfix.conf` drop-in显式ExecStart加载该目录，不再加载旧热修复目录。
- WorkingDirectory仍为 `/var/lib/dsh/reach-news`，数据库/素材/头像/技能路径不变。用户与组改为非特权dsh；Skill附件子树属主修正为dsh，未变更旧备份属主。
- 运行中进程已确认 `LLM_MODEL=cursor/auto`、`LLM_BASE_URL=http://127.0.0.1:8080/v1`、OpenAI兼容协议；模型密钥与加密密钥存在，值不记录。

**以后部署必须显式更新固定发布ExecStart；只在主工作区git pull或重启不会切换发布版本。**

## 验证

合并版完整回归339/339，0失败0跳过，exit0：`/tmp/collector-merged-release-tests.log`。此前真实cursor/auto采集→独立写作→发布与引用验证在临时库完成，见Build证据与独立验收报告。

切换前在目标发布代码、非特权dsh运行沙箱：example.com HTTPS200，沙箱uid1000，宿主环境文件不可读。

切换后三服务active、NRestarts0、无error日志；公网API健康200、后台登录页200。昵称tangsong404查找仍正确匹配未删除新账号；没有用户密码，未代用户实际登录。

## 迁移结果与历史完整性

生产没有用户提供的采集Skill，只有两个writer Skill，故有效采集审批数量0。未删除的旧频道“AI前瞻”已自动暂停：enabled=0、collectorSkillIds=[]、pausedReason=collector_skill_required。所有旧connector标记退休/停用，数据保留只作历史。

切换前后记录数一致：6用户、2频道（含历史已删）、8运行、7日报、288素材、2技能。Item ID/原文路径及Brief sections_json/body_json逐项与备份一致。

一度从root默认目录检查相对原文路径产生false；按真实WorkingDirectory并以dsh复核，288份原文全部存在且可读，missing=0/unreadable=0，没有文件丢失。

## 备份与回滚边界

停服后备份目录：`/var/backups/reach-news/collector-20261128-112153`（0700）。包含原env、三个原服务drop-in目录、`database-node.sqlite`一致性备份与`state.json`历史快照。

本机Python sqlite3无Connection.backup，最初尝试失败后使用Node SQLite VACUUM INTO完成一致性备份，确认成功后才部署。只使用完成的 `database-node.sqlite`，不是初次创建的空文件。

若需回滚，先停服并备份新产生数据，再按明确范围恢复原env/服务覆盖。数据库已有新增列与采集迁移标记，不能只回滚代码就假定旧频道会自行启用，也不要直接覆盖有新写入的数据库；需先比较迁移后写入再决定是否恢复快照。

## 接下来如何恢复采集

管理员上传用户提供的采集Skill→指定collector角色→审查附件并选择入口脚本批准整个包版本→配置该Skill所需凭据→频道绑定→手动启用。应用不再内置新闻来源，也没有将测试示例页Skill安装到生产。

安全限制保留：共享内核、RLIMIT与采样watchdog不是硬cgroup/磁盘配额；只支持批准Python/Node入口和有限查看命令，非任意Bash；HTTPS CONNECT不解密路径。详见执行说明。
