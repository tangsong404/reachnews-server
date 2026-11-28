# SVG采集图标上线记录 · 2026-11-28

生产固定发布版本 `2444bf65475db91ba9d8b285e45016e5079de741`，路径 `/opt/reach-news/releases/2444bf6`。三个systemd服务通过现有drop-in的绝对ExecStart切换，User/Group仍dsh、WorkingDirectory和数据路径不变；模型继续cursor/auto，未更换密钥或配置。

发布前完整回归344/344通过，0失败0跳过；独立安全审查发现的定义递归引用/超长transform回溯已修复并补测试。最后Role图标隐藏与SVG/HTTP受影响测试5/5通过。Chromium1440与390px真实上传SVG预览成功，48px详情图和24px列表图均加载，无横向溢出。加入saxes6.0.0作严格XML解析；npm audit原有Pi SDK代理依赖链6high仍存在，不在新解析器，本次未强制升级无关依赖。

停服一致性备份：`/var/backups/reach-news/icons-2026-11-28T03-51-48-644Z`（0700），包含database.sqlite、原三个drop-in与counts/approvals快照。旧版本 `/opt/reach-news/releases/19065c4` 保留。

上线验证：API健康200，后台登录页200；公网icon.svg未配置目标404 `collector_icon_not_found`，证明新资源路由生效；icon表已创建，现0个图标，未创建测试技能/图标。6用户/2频道/8运行/7日报/288素材/2技能数量不变，脚本审批逐项与快照一致；三个服务active，NRestarts0，error日志无新增。

管理员在技能详情的采集角色Skill上维护SVG；当前生产只有writer技能，因此还没有采集图标可展示。用户上传并绑定collector角色后，详情出现图标入口，不要求先批准脚本才能配置展示图标。前端接iconUrl；SVG需要对应渲染器，不是PNG。

图标存独立表，不进入Skill内容hash，换图不撤销审批。公开读取重建的静态SVG，带image/svg+xml、nosniff、CSP sandbox和ETag重验证；文件限制64KB。合法性失败不覆盖旧图，删Skill一并清理。
