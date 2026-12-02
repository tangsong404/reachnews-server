# 小黑盒环境代理修正版生产替换 · 2026-12-02

2026-12-02 14:10（Asia/Shanghai）按用户上传包替换生产heybox-research。原ZIP SHA256：be2833efba40b9ce856608bab5c47b0ea97a6b0056b242bb8e2a40d3f7561782。

## 变更与审查

client.go将transport.Proxy=nil改为http.ProxyFromEnvironment，保留TLS验证和不跟重定向；新增本地代理测试。与生产对比实质源码变更仅client.go与新增proxy_test.go；Skill文档也补环境代理行为。collect统一ok/items协议不变。

无生产凭据离线go test -v ./...与go build成功，覆盖HTTP代理、HTTPS CONNECT、未受信证书拒绝、NO_PROXY直连失败及Cookie/代理密码不出现在输出。仅本地httptest、固定Go1.27.4、GOPROXY=off/GOTOOLCHAIN=local，没有真实站点采集或Cookie有效性验证。

通用导入器跳过无扩展名LICENSE及query.ps1。本次在受控包暂存中保留原MIT LICENSE文本（不改原ZIP），仍不执行PowerShell。最终14个附件。

## 生产结果

- ID保持skl_e308ca4c-1884-435e-be42-ffc5448536b5，图标与历史不变。
- 新包hash：4ef0bc69d4641056c062005417373bfe5f2f94ae9df05b37780cfc08129083c3。
- 原启用状态保持；仅重新确认原scripts/query.sh与HEYBOX_COOKIE范围，原集中授权绑定新hash，无新增权限。
- 凭据密文、账号、频道归属/启用状态、订阅、运行、日报、素材不变；没有自动采集或启用暂停频道。
- 无活跃运行时短暂停服备份，原包目录+一致性数据库+完整快照保存在/var/backups/reach-news/heybox-replace-2026-12-02T06-10-47Z（root0700、文件0600），不输出敏感快照。
- 数据库与磁盘14个附件逐项相等，proxy修正存在、collectorCapability可用、grant hash匹配，active0。
- 三服务active/NRestarts0，切换后error日志无条目；后端代码仍为df08a01，本次不修改平台业务源码。

本次是包替换和离线验证，不宣称已经完成真实小黑盒采集。之前恢复的游戏视界保持暂停/原归属，不顺带修改。
