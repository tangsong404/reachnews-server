# PR #1 集成审查与补修

PR：tangsong404/reachnews-server#1，Admin console: Data Dense restyle。

- 基线：4743cd58ca4ea6f2aa0a7b30fc387c469c35501d。
- 作者候选：d9c6be49b63c4904533225fb14e7f16f0af60fcf，10个原始提交保留为合并父历史，不squash、不force push。
- 用户授权：普通PR审查、合并并部署；正式doctor无法恢复人工流程记录后，用户另明确指定master作为有效恢复来源，撤回无效新增流程元数据，原始资料保存在[作者资料](<pr-1-author/README.md>)，4份文件逐字节一致。Comet status已恢复，仅既有archived/done历史，无active change；未关闭Hook或伪造Run/批准。

## Standards

独立只读审查：0项硬性规范违规；1项非阻塞可能重复代码（dirty绑定），不为此重构框架。新增后台读取均保留admin scope+tier鉴权，新增复制值/邀请码/失败原因经escape；SMTP与验证码完整掩码按作者已明确取舍实施，未把24px按钮或未使用邀请码可复制当成违反旧视觉规范。

## Spec

独立审查发现4个P2，集成中已补修并加测试：

1. 删除已有提醒/连接器前捕获form及dialog，删除本身正确置dirty；Esc拒绝关闭后保留弹窗，确认丢弃后不重复beforeunload。
2. 空筛选显式清除当前路径旧缓存；sessionStorage按user.id隔离，丢弃旧共享key、退出清理本用户缓存。
3. 时区恢复自由IANA输入，以datalist提供建议，Europe/Berlin和Asia/Kolkata可用，不受固定11项限制。
4. 验证码空值与同值保存准确返回changed=false，不写配置/密文/时间戳/审计，界面反馈“没有改动”；真实修改原子提交并仅审计configured布尔值，错误或缺失主密钥失败关闭，部分SQL失败整体回滚。

另将旧.rows精确CSS字符串断言改为对准确selector分别验证grid、可收缩列和顶部对齐，防止允许新增align-content:start时误报；保留全部行为要求，不删失败测试。

## 实际验证

- 合并候选全量641/641通过，0失败/取消/跳过，以dsh运行，临时SQLite与本地mock，不请求真实模型或生产来源。
- 补修专项：UI/VM+admin+admin-usability 51/51；验证码与account 51/51；最终样式/补修组合48/48。
- 真实Chromium 131.0.6778.0，隔离种子数据库、动态端口、合成管理员/用户/来源：196 checks通过、0失败、41截图，1440px桌面与390px手机，18路由含详情页，0浏览器JS错误、0外部浏览器请求、无横向溢出，Data Dense按钮阈值24px。
- 实测time-only/connector-only删除后Esc dismiss/accept、清空failed筛选后侧栏导航、任意IANA输入与离页保护、同标签页跨管理员筛选隔离。使用既有Noto CJK字体并实际看过截图，临时浏览器/server均已关闭。
- 浏览器种子日报正文是降级示例，未据此宣称完整真实正文段落渲染已验证；该能力由现有自动测试覆盖。
- 浏览器工具只在ignored .tmp-shots下安装，无项目依赖或生产依赖变更；官方Playwright下载不支持当前系统后改用便携构建；未把失败或中断的旧浏览器运行当作通过。

本地证据（不推送测试数据库、截图或密钥）：

```text
/var/lib/dsh/reach-news/.tmp-shots/pr1-delivery-full-tests.log
/var/lib/dsh/reach-news/.tmp-shots/pr1-browser-fixture-3JPh5j/report.json
/var/lib/dsh/reach-news/.tmp-shots/pr1-browser-fixture-3JPh5j/screenshots/
```

代码补丁diff检查通过；作者原始spec副本保留其末尾空行，可能被diff --check提示新增EOF空行，作为历史原件不改写。生产切换与公网验证另见发布记录，不能用本报告替代部署证据。
