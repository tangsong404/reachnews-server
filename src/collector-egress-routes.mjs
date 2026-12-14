/**
 * 按连接器选择采集出口。
 *
 * 默认所有连接器直连；只有显式配置了上游代理的连接器才走代理，并且只允许
 * 访问该连接器自己的域名白名单，避免共享代理被当成任意转发出口。
 *
 * 配置方式是服务端环境变量（不是连接器包可读取的凭据）：
 *   X_RESEARCH_EGRESS_PROXY=http://127.0.0.1:17890
 *   GITHUB_RESEARCH_EGRESS_PROXY=http://127.0.0.1:17890
 * 代理地址可带 user:pass（会转成 Proxy-Authorization），但不会进入沙箱。
 *
 * 代理不可用时该连接器直接失败，不回退直连。
 */
const ROUTES = Object.freeze({
  "x-research": {
    env: "X_RESEARCH_EGRESS_PROXY",
    hosts: ["x.com", "twitter.com", "api.x.com", "api.twitter.com", "abs.twimg.com", "pbs.twimg.com", "video.twimg.com"],
  },
  "github-research": {
    env: "GITHUB_RESEARCH_EGRESS_PROXY",
    hosts: ["api.github.com", "github.com", "raw.githubusercontent.com", "codeload.github.com", "objects.githubusercontent.com"],
  },
});

function parseProxy(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error("采集出口代理地址不是合法 URL"); }
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("采集出口代理只支持 HTTP 代理");
  if (!url.hostname) throw new Error("采集出口代理缺少主机");
  return {
    host: url.hostname,
    port: Number(url.port || (url.protocol === "https:" ? 443 : 80)),
    authorization: url.username
      ? "Basic " + Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString("base64")
      : null,
  };
}

/** 连接器名称 -> egressOptions；未配置代理时返回空对象（直连）。 */
export function egressOptionsForSkill(skill) {
  const name = typeof skill === "string" ? skill : skill?.name;
  const route = ROUTES[name];
  if (!route) return {};
  const raw = process.env[route.env];
  if (!raw || !String(raw).trim()) return {};
  return { upstream: parseProxy(String(raw).trim()), allowedHosts: [...route.hosts] };
}

export function allowedEgressHost(host, allowedHosts) {
  const name = String(host || "").toLowerCase().replace(/\.$/, "");
  if (!name || !Array.isArray(allowedHosts) || !allowedHosts.length) return false;
  return allowedHosts.some(allowed => {
    const base = String(allowed).toLowerCase().replace(/^\./, "");
    return name === base || name.endsWith("." + base);
  });
}
