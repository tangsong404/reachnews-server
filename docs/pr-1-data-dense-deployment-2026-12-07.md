# PR #1 Data Dense 后台合并与生产发布

部署时间：2026-12-07T02:49:45Z（服务器记录为Asia/Shanghai 10:49:45）。用户已明确授权合并与部署。

## 合并

- GitHub：tangsong404/reachnews-server PR #1，Admin console: Data Dense restyle。
- 作者head：d9c6be49b63c4904533225fb14e7f16f0af60fcf。
- master基线：4743cd58ca4ea6f2aa0a7b30fc387c469c35501d。
- 已合并并推送：aa138040e01e41641589cb85573b0a320a8cfab9；该merge的两个父提交分别为master基线及作者head，完整保留10个作者提交，不force push、不squash、不删除作者分支。
- 用户另明确授权以master作为已知有效恢复来源，撤回PR新增且正式doctor无法解析的手工Comet元数据；4份原始文件逐字节保存为普通历史资料，见[原始资料说明](<reviews/pr-1-author/README.md>)。未关闭Hook或伪造Run/批准，正式只读status仅既有归档历史，无活跃需求。
- 补修与双轴审查见[PR集成审查](<reviews/pr-1-integration.md>)：删除已有时间/连接器的dirty保护、清空筛选及跨用户缓存隔离、任意合法IANA时区输入、验证码空/同值保存的诚实反馈与原子审计。

## 验证

- 合并候选全量641/641通过，0失败/取消/跳过。
- 固定release专项89/89通过（admin、admin-usability、两份补修专项及skills-page）。
- 隔离真实Chromium浏览器196项通过、0失败、41张桌面/手机截图；中文字体正常、无横向溢出/JS错误/外部浏览器请求，实操验证dirty关闭、默认筛选与时区输入；临时浏览器和server已关闭。
- 全部测试使用临时SQLite、合成账号与本地mock，未使用生产密码、未调用真实模型、来源或SMTP。

## 生产切换与数据保全

固定release：/opt/reach-news/releases/aa13804。三个服务绝对ExecStart由23acfbd切换，继续dsh:dsh、原WorkingDirectory及原环境；旧release保留。SSR样式随服务端发布生效，无客户端构建或Harness GUI替换服务器。

备份：/var/backups/reach-news/pr1-data-dense-2026-12-07T02-49-44Z（目录root0700、数据库/state0600，保存旧三个drop-in）。停服前后确认无采集queued/collecting/writing或Ask queued/running/waiting_approval。

本次无数据库schema变更。切换前后53张原表全部行数及逐行摘要相同，integrity_check和foreign_key_check正常。未修改频道归属/启用状态/订阅、历史日报/素材、Ask上下文/审批、账号/密码/凭据密文、hCaptcha/SMTP配置及主密钥；未执行密钥轮换、自动采集或业务审批。

## 线上烟测

- health双端正常，三服务active/running、NRestarts0，切换后error级journal无新增。
- 合法后台维护session读取10个管理页面均200，Data Dense令牌/192px浅色rail和单h1存在；时区为可自由输入的input+datalist，Site Key不回显，数据库路径不输出。
- /admin/channels/new返回302到列表并携reopen参数；未知后台路径为壳内404无登录密码表单；mobile scope Cookie访问后台设置按既有requireAdmin契约302到login。
- 公网后台login200且新样式存在；公网Ask读取200并保持protocolVersion3，无新增Ask执行，不调用模型。
- 维护临时admin/mobile sessions已删除。所有线上验收均GET或只读错误路径，未在生产提交业务表单。

首次烟测把GET鉴权跳转误写为303，实际既有requireAdmin为302；经读取源码修正测试断言后全过，未为适配烟测修改产品契约。

## 使用与回退

刷新后台 https://reachnews.niuma.art/admin 即可使用新样式；旧筛选共享缓存会被清除并按当前user.id重新建立。未修改手机客户端或Ask API协议。

如需回退使用备份的服务drop-in恢复23acfbd，不恢复旧数据库覆盖新数据；本次没有schema差异。若已有在途采集/Ask，先核对其状态，不盲目中断或重放。
