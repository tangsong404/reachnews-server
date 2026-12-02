# X 连接器新版生产替换 · 2026-12-02

2026-12-02 16:54（Asia/Shanghai）按用户上传x-research.zip更新生产同名连接器。原ZIP SHA256：072d8e10857238a29b490cc269e99dcae3b29a7e6555d45a7cb1a6e141ef04e8；源码未修改，保留原MIT LICENSE（通用扩展名过滤会跳过，受控导入时补存），不执行PowerShell附件。

- 原ID skl_874265c3-18eb-4f96-812b-e99dadbf1451、图标、绑定、历史和enabled=true保持。
- 新内容hash ecf056d9dbbcca4db44fcf54771a9ead454af4f15bb9ac304fb1f1166a837962，9附件（含许可证）。
- 原scripts/query.sh与X_COOKIE范围重新绑定新hash；不添加X_SEARCH_QUERY_ID/X_DETAIL_QUERY_ID权限，不扩凭据授权。原Cookie密文未改。
- 新版支持完整Cookie提取auth_token/ct0、标准环境代理、TLS验证和禁跟重定向；collect统一ok/items，长推文/Article仅取真实接口正文，失败不返回部分结果；Query ID过期需之后核实，不能保证网页内部API永久可用。

## 测试与发布

无生产凭据离线go test -v ./...和go build成功：8项顶层xapi测试覆盖分页/去重/长文、目标推文与Article缺正文拒绝、错误非空或非partial、真实空时间线、环境代理、参数/Cookie格式和时间线结构。代理测试只用本地httptest、假Cookie，不请求X站点。

备份 /var/backups/reach-news/x-replace-2026-12-02T08-54-09Z（root0700、数据库/state/原包tar0600）。无活跃任务时停服，包目录与DB原子替换，复核用户/会话/频道/订阅/运行/日报/素材/图标/凭据值不变；仅目标Skill包、审批和原grant版本及审计有预期变动。已预热无凭据编译缓存并保持root只读制品。

三个服务active/NRestarts0，健康正常。后端业务发布仍df08a01，本次仅更新包，不启动采集、不生成日报、不改变频道启用或归属。离线测试不是生产Cookie和X接口的真实可用验收。
