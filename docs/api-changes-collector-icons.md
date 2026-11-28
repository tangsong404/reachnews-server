# 本次 API 变更：采集器 SVG 图标

日期：2026-11-28。**已部署生产，固定发布版本2444bf6**。完整回归344/344通过，桌面/手机实际预览通过；这里只描述 SVG 图标增量，不改变采集脚本或频道绑定请求。

## 新字段 iconUrl

以下采集器对象新增 `iconUrl: string | null`：

- `GET /api/v1/collector-skills` 的 `items[]`
- 频道列表、详情、创建/修改响应与 cursor 中的 `collectorSkills[]`
- 管理员采集 Skill 枚举的对象

```json
{
  "id": "skl_…",
  "name": "user-collector",
  "description": "…",
  "iconUrl": "/api/v1/collector-skills/skl_…/icon.svg?v=<内容哈希>",
  "version": "Skill包内容版本",
  "available": true,
  "reason": null,
  "message": "可用"
}
```

- 没有配置图标或技能已不存在时为 **null**，客户端显示默认图标。
- `iconUrl` 是相对后端 API 域名的路径，客户端拼接 API origin；不要拼到带 `/api/v1` 的路径后。
- 图标URL与Skill执行包版本无关。管理员更换SVG不撤销脚本审批、不暂停频道。

## 图标读取

```http
GET /api/v1/collector-skills/:id/icon.svg?v=<内容哈希>
HEAD /api/v1/collector-skills/:id/icon.svg?v=<内容哈希>
```

静态展示资源公开读取，**不需要Bearer**（和目录枚举的Bearer要求不同）。只返回安全重建的SVG，不含Skill代码或凭据。

| 情况 | 响应 |
|---|---|
| 已配置 | 200，`Content-Type: image/svg+xml; charset=utf-8` |
| If-None-Match 与当前ETag相等 | 304 |
| 未配置／已移除图标／技能已删除或不再是collector | 404 `collector_icon_not_found` |

管理员替换图标后 `iconUrl` 内容哈希变化；客户端获取新的采集器对象后使用新URL。图标端点返回当前版本并要求缓存重新验证（`max-age=0, must-revalidate`），旧URL不会永久缓存旧图标。客户端仍需处理404和加载失败，退回默认图标。

## 管理方式

后台“技能→详情→采集器图标 · SVG”支持上传、更换、预览与移除：

- POST `/admin/skills/:id/icon`，管理员Cookie、multipart文件字段 `icon`
- POST `/admin/skills/:id/icon/delete`，管理员Cookie
- SVG最大64KB，仅支持UTF-8静态图形。脚本、事件、CSS、外部引用、内嵌图片、use、foreignObject等拒绝，非法文件不会覆盖原图标。
- 支持path/基础几何图形/group/安全内部渐变、clipPath、mask及title/desc。超限结构、数值和递归引用拒绝。
- 该设置不是Skill包内附件，更新同名Skill包不主动覆盖管理员图标；技能被删除时一并清除。移除collector角色时图标不下发/不可读取，恢复角色后可继续使用。

## 客户端接入

1. 采集器图标显示使用 `iconUrl`，null或读取失败用默认占位。
2. **文件为SVG，不是PNG/JPEG**；iOS原生图片解码器不一定支持，使用SVG渲染组件或受控WebView/框架对应的SVG图片组件。
3. 网页使用 `<img src="…">`，不要将远程SVG通过innerHTML内联注入DOM。
4. 管理员换图标后重新获取采集器/频道数据，不要把本地缓存仅绑定到Skill包 `version`。
5. 不向频道POST/PATCH提交 `iconUrl`；图标仅由管理页维护。
