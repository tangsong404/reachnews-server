# Shell 包内部 Go 依赖修复 · 2026-12-01

开发已验证，正式发布结果在部署后补充。模型入口仍只接受包内批准的 `.sh`，Go 只作为已审查包的内部依赖，不开放 `go` 工具入口。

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

正式包替换会改变内容hash，必须针对完整新版本重新审查/批准同一个入口和原键范围；不能把旧审批静默当作新包批准。环境变量密文、账号密码和频道启用状态保持不变。
