# Shell 包内部 Go 依赖修复 · 2026-12-01

**已于2026-12-01 13:30（Asia/Shanghai）部署生产**，代码 `837da6550c35ea6efab4a0bb8f83cb182142a00b`，固定目录 `/opt/reach-news/releases/837da65`，三个服务继续dsh:dsh运行、NRestarts0、error级日志无新增。原8f53404保留。模型入口仍只接受包内批准的 `.sh`，Go 只作为已审查包的内部依赖，不开放 `go` 工具入口。

## 根因

`rednote-research` 的 `scripts/query.sh` 需要 dirname 并执行 `go run ./cmd/query`。此前错误地将“仅 Shell 入口”实现成“不提供脚本内部 Go 依赖”；导入器又跳过了 .go、go.mod/go.sum，因此仅增加可执行文件并不能解决。

原上传 ZIP 包含完整源代码。导入器现保留 .go 与精确 Go 模块/workspace 文件名，仍拒绝非 UTF-8/NUL 文本，保留 ZIP 路径、大小、数量和符号链接校验。完整包应保存19个附件（13 Go、2模块、3 JSON、query.sh），query.ps1仍不作为支持入口。

包内 tls-client v1.18.1 不继承标准库 ProxyFromEnvironment；已对 httpx/client.go 添加显式 HTTP(S) 代理和关闭 HTTP3，保持受控 CONNECT 出口，不开放直连、不关闭 TLS 校验、不修改签名与登录逻辑。

## 受控运行时

- Go1.27.4 官方 Linux amd64发行包 SHA256：`7226736c2339719cda28fbf3a54d71aa63bcefe376e98cef00034268dab24840`。满足包中最低 go1.27.1，无需降低go.mod。
- 工具链 `/opt/reach-news/runtimes/go1.27.4`、模块 `/opt/reach-news/runtimes/go-modules`、无凭据构建种子 `/opt/reach-news/runtimes/go-build-cache` 由管理员准备，均 root-owned、不可组/其他用户写入，运行中只读挂载。
- Go源码位于模块目录子树时才启用，不向普通纯Shell包挂载Go；不挂宿主/opt树。仅 `.sh` 可作模型入口。
- 模块准备阶段移除Cookie/主密钥/模型密钥，按go.sum与sumdb下载，`go mod verify` 实际通过。执行阶段 GOPROXY=off、GOTOOLCHAIN=local、GOENV/GOWORK=off、CGO=0，不联网装依赖、不自动换工具链。
- 构建缓存先在无凭据阶段准备，运行时复制只读种子到私有/tmp/go-cache，不让包修改共享种子。仅“模块准备无凭据”，不宣称原 `go run` 中的编译器不能继承任务Cookie；工具链与批准源码仍是可信边界。
- GOMAXPROCS2、GOMEMLIMIT384MiB、编译-p1；原60秒采集超时、512MB RSS看门狗和网络/文件限制保持不变。新增dirname/basename/cp仅供已批准包内部使用，不扩大模型工具白名单。GO*/CGO*等控制变量禁止被凭据覆盖。

## 实测

首次完整包冷编译超过60秒，明确失败，未携带Cookie访问登录接口。加入无凭据预热后，完整包无Cookie的status约43秒执行成功，返回missing_XHS_COOKIE；Go专项5/5通过。

随后只执行一次带现有授权XHS_COOKIE的真实 `sh scripts/query.sh -command status`，退出0、ok=true、logged_in=true；仅输出脱敏状态摘要，不输出账号资料/Cookie。没有循环重试、搜索或发布，也没有绕过风控。

## 部署及完整包恢复

全量388/388通过、0失败/取消/跳过；固定release专项54/54通过。真实host dsh验证不可用DSH映射UID65534冒充root信任判断，生产坚持root0且树不可被组/其他用户写入。

用户明确批准停止旧环境任务后，先停服务，通过domain.transitionRun记录实际仍活跃的run_90b68752-5d8b-44a8-a3cd-c35ca6699d51为cancelled，保留素材/历史；没有公开取消API，未伪称调用HTTP取消入口。取消前备份 `/var/backups/reach-news/go-runtime-cancel-2026-12-01T05-30-20Z`；正式发布一致性备份 `/var/backups/reach-news/go-runtime-2026-12-01T05-30-32Z`，目录0700、数据库/state/旧包快照0600。

已从用户提供的原ZIP恢复完整源码并加入已审查代理修正，原已有附件逐字核对不变。DB与磁盘包原子替换，19附件/13Go；新包hash `6436e965729bad864764ea9e8bf45c20811b7598f49c4056304b335a542e0b8d`。在用户“完善并跑通”的授权下针对该确切新版本显式重新批准原scripts/query.sh和XHS_COOKIE范围，并把原同一变量授权重绑新hash；没有扩大键或脚本范围，没有复活暂停频道。

公网health/连接器/环境变量管理员页200；匿名302、缺CSRF403。临时维护会话用后已删除。用户6、原会话10、集中变量1、专用凭据0、素材288、日报7摘要与发布备份一致；Cookie密文未变。未输出Cookie/密码/哈希/模型Key，主密钥未改动。未执行搜索、完整日报生成或生产测试素材写入；status成功不等于新闻采集和发布已验收。未git push。
