# 出口代理切换为 mihomo（2026-12-14 晚）

## 背景

原订阅的 32 个 trojan 节点（同一域名、6601–6632）在 14:08 前后全部 TCP 超时，DNS 解析出的 IPv4（16.106.7.217、16.163.147.191）连 ping/80/443 都不通，确定为节点侧不可达。X 与 GitHub 的采集因此失败。

用户随后提供了新的 Clash Meta 配置（29 个节点：VLESS Reality + Hysteria2，全部 443）。

## 变更

- 安装 mihomo `v1.19.35`（官方 GitHub release，sha256 校验），配置由用户提供的 29 个节点生成，去掉原配置里的规则、DNS、GEOIP 等与本机出口无关的部分，只保留：
  - `mixed-port: 17890`，`bind-address: 127.0.0.1`，`allow-lan: false`
  - 29 个 proxies
  - 一个 `auto` url-test 组（`https://www.gstatic.com/generate_204`，300s）自动选节点
  - `MATCH,auto`
- systemd 单元 `reach-egress-mihomo.service`，`reachvpn` 用户，`ProtectSystem=strict`、`ProtectHome=yes`、`NoNewPrivileges=yes`，仅写 `/var/lib/reach-egress`。
- 配置 `/etc/reach-egress/mihomo.yaml`，root:reachvpn 0640。
- 旧 `reach-egress-vpn.service`（sing-box）停止并禁用，保留用于回退。
- `X_RESEARCH_EGRESS_PROXY` 与 `GITHUB_RESEARCH_EGRESS_PROXY` 仍指向 `http://127.0.0.1:17890`，因此 GitHub 与 X 自动切到新出口，无需改应用代码。

## 验证

- `x.com` 经代理 HTTP 200（0.58s）；`api.github.com` 经 HTTP 代理 200（0.56s）。
- 生产 release `7447338` 的采集沙箱实测：
  - `x-research`：proxy=true，成功取回 1 条真实推文；
  - `github-research`：proxy=true，成功取回 1 条 README。
- 其他连接器仍 `proxy=false` 直连，不受影响。
- 三个应用服务未重启、未改配置，无新增错误。

## 凭据与清理

- 节点凭据只在 `/etc/reach-egress/mihomo.yaml`；旧订阅 URL/节点密码、旧 sing-box 配置、本地临时转换文件均已删除。
- 用户贴出的订阅 token 与节点密码已出现在聊天，建议在服务商侧重新生成配置。
- mihomo 自动选节点；若全部节点失效，X/GitHub 采集会明确报网络错误，不会回退直连。

## 回退

如需回到 sing-box：`systemctl disable --now reach-egress-mihomo && systemctl enable --now reach-egress-vpn`。旧节点当前不可达，回退通常无意义，仅用于配置排障。
