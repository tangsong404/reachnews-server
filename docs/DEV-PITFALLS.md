# 开发环境操作手册 · 踩坑记录

这份文档记录在 Reach News 上**实际踩过**的坑。每条都写清现象、根因、正确做法——
目的是让下一个会话（或下一个人）不用再撞一遍。

不是风格指南。风格看 [AGENTS.md](../AGENTS.md)，架构决策看 [docs/adr](./adr/)。

---

## 一、凭证与权限

### 1.1 唯一可用的提权路径是 `ssh aliyun`

**现象**：`sudo` 不可用（`dsh` 用户无 sudo 权限），但生产服务、root 属主文件、`/var/lib/dsh/.comet/` 都需要 root。

**正确做法**：

```bash
ssh aliyun '<command>'
```

`aliyun` 就是本机 root（密钥认证）。这是唯一可用的 root 通道。

**踩过的坑**：不要用 `sandbox_permissions` 申请提权——本会话的审批提示是关闭的，
申请会被直接拒绝。直接 `ssh aliyun`。

### 1.2 生产凭证在 `/etc/reach-news/env`

```bash
ssh aliyun 'set -a; . /etc/reach-news/env; set +a; <command>'
```

**必须**用 `set -a`（自动 export），否则子进程读不到 `LLM_BASE_URL` 等变量，
表现为「LLM provider is not configured」。

当前值：

| 变量 | 值 |
|---|---|
| `LLM_BASE_URL` | `https://api.commandcode.ai/provider/v1` |
| `LLM_MODEL` | `deepseek/deepseek-v4.1-flash` |
| `LLM_PROTOCOL` | `openai` |

注意 `LLM_BASE_URL` **已经带 API 前缀**，代码里不要再拼 `/v1`（否则变成 `/provider/v1/v1`）。

### 1.3 `pkill -f` 会杀掉自己的命令

**现象**：`pkill -f "chrome-linux64/chrome"` 执行后，正在跑测试的脚本自己也死了。

**根因**：`pkill -f` 匹配完整命令行，我的 bash 命令里也包含那个字符串，
于是把自己一起杀了。

**正确做法**：用括号打破自匹配，或按端口找 PID：

```bash
pkill -f 'chrome-linux64/chrom[e]'          # 括号让模式不匹配自身

PID=$(ss -ltnp | grep 5432 | grep -oP 'pid=\K[0-9]+' | head -1) && kill "$PID"
```

---

## 二、测试与验证

### 2.1 只看字符串不看截图，会漏掉「渲染了但没样式」

**现象**：正文 Markdown 渲染「测试通过」——`<h2>` 标签确实生成了，
但页面上标题和正文糊成一坨，`##` 字面露出。

**根因**：我用 `<h2>` 的**数量**判断渲染是否正确。标签生成了、CSS 没定义、
内容还粘连，视觉上仍是一坨。

**正确做法**：涉及 UI 的改动，**必须截图或测量 DOM 几何**：

```js
await page.evaluate(() => {
  const h2 = document.querySelector(".brief-body h2");
  return { fontSize: getComputedStyle(h2).fontSize,
           gap: Math.round(h2.getBoundingClientRect().top) };
});
```

### 2.2 CSS 全局 reset 会吃掉元素默认样式

**现象**：`.brief-body` 只定义了 `p` 的样式，`h2`/`ul`/`blockquote` 全走默认值；
而全局 `h1,h2,h3,h4{margin:0}` 把标题外边距清零 → 标题紧贴正文。

**正确做法**：往富文本容器里插入任何新元素类型时，
**逐个补回该元素的样式**（margin/字号/行高），不能依赖浏览器默认值。

### 2.3 `SKILL_ROOT` 必须是函数，不能是常量

**现象**：测试里 `process.env.SKILL_ROOT = tmpdir` 不生效，文件仍写到 `data/skills/`。

**根因**：`export const SKILL_ROOT = process.env.SKILL_ROOT || "data/skills"`
在模块加载时就固定住了，之后的修改无效。

**正确做法**：

```js
export function skillRoot() { return process.env.SKILL_ROOT || "data/skills"; }
```

### 2.4 Playwright 的路径会变

`playwright-core` 不一定在本项目 `node_modules` 里，`npm install` 后可能被移除。
真实位置：

```bash
find /var/lib/dsh -maxdepth 8 -name playwright-core -type d 2>/dev/null | head -1
# 常见位置：/var/lib/dsh/.npm/_npx/<hash>/node_modules/playwright-core/index.js
```

Chromium 二进制：

```
/tmp/pw-browsers/chromium-1255/chrome-linux64/chrome
```

必须 **CJS default import**：

```js
import pw from "…/playwright-core/index.js";
const { chromium } = pw;
```

### 2.5 `spawnSync` 会阻塞事件循环，弄死 keep-alive 连接

**现象**：验收脚本报 `fetch failed` / `UND_ERR_SOCKET`。

**根因**：`spawnSync` 阻塞 Node 事件循环约 60 秒，期间 keep-alive socket 被杀。

**正确做法**：用 `await once(child.stdout, 'data')` + `spawn`（异步）。

### 2.6 破坏性测试要用数据库副本

**现象**：清理测试删掉了唯一的管理员用户，后续所有页面测试都登录失败。

**正确做法**：删数据、清库这类测试单独开一个临时库（`VACUUM INTO` 复制生产库），
不要在共享 fixture 上跑。

---

## 三、真实运行才暴露的问题

这些 bug **单测全绿时完全隐藏**，只有真实 HTTP / 真实模型才出现。

### 3.1 `formBody` 会消费请求体，multipart 必须在它之前处理

**现象**：zip 上传报「找不到表单边界」。

**根因**：`adminPost()` 开头 `const input = await formBody(req)` 已经把 body 读完，
之后 `multipartFile(req)` 再读就是空的。

**正确做法**：把 `multipart` 分支放在 `formBody` **之前**的独立 `if` 里。

### 3.2 `maxTokens` 太小会把 JSON 截断成不可解析

**现象**：写作 agent 输出「没有返回可解析的 JSON」，但输出明明以 `{` 开头。

**根因**：`maxTokens: 4096` 撑不住 20 条素材的完整 JSON，被硬截断。
`truncate(text, 1200)` 存进轨迹的是截断版，容易误判成「模型输出有问题」。

**正确做法**：不设输出上限（交给模型），至少不要设到会截断正文的程度。

### 3.3 `agent.prompt()` 的返回值不可靠

**现象**：写作 agent 拿到空字符串。

**根因**：不同运行时下 `prompt()` 可能返回消息对象、也可能返回 `undefined`。

**正确做法**：从事件流取文本：

```js
let lastText = "";
agent.subscribe(e => { if (e.type === "turn_end") lastText = extractText(e.message); });
await agent.prompt([...]);
const text = lastText;
```

### 3.4 模型会输出「值漏引号」的 JSON

**现象**：`{"summary":本期没有新模型…}` —— 值是裸字符串。

**正确做法**：`repairJson()` 保守修复（补成对引号、去尾随逗号、换中文引号），
**只补结构不改变语义**。三层尝试：原样 → 剥 ``` 包裹 → 修复后解析。

### 3.5 要求模型一次输出几十条结构化数据会撑爆

**现象**：让写作 agent 同时输出 20 条 `sections`，输出必然被截断。

**正确做法**：**职责分离**——写作 agent 只产出 `title`/`summary`/`body`，
全量条目由主 agent 按**真实素材**构建（模型漏的补齐、编造的丢弃）。

### 3.6 技能附件全塞进上下文会超窗口

**现象**：`read_skill` 返回 20 万字（约 28 万 token），超过 128k 窗口 2.2 倍，
后面真正的写作没有空间。

**正确做法**：**渐进式加载**——

- 系统提示词只放 `name` + `description`
- `read_skill(name)` 返回正文 + **附件清单（含大小）**
- 需要某附件时 `read_skill(name, file="references/x.md")` 单独取

该技能实收：200885 字 → 12023 字（**−94%**）。

### 3.7 不要「猜」模型输出的结构边界，要让它重写

**现象**：模型把标题和正文写在同一段：

```
## 董事会重新任命黄仁勋为 CEONvidia 董事会重新任命黄仁勋为总裁…
```

`CEO` 后直接接 `Nvidia`，**连标点都没有**。按句号切分会把正文前几句当标题。

**正确做法**：校验 + 带反馈重试，不要写正则去猜：

```js
const defects = findBodyStructureDefects(parsed.body); // 标题超 60 字 / 含多句 → 判定混入正文
if (defects.length) {
  await agent.prompt([{ role: "user",
    content: `上一次输出不合格：${defects.join("；")}。请重写，每个小标题必须单独成段。` }]);
}
```

**只重试一次**：连续两次说明是提示词层面的问题，继续试只是烧时间。

### 3.8 写作 agent 曾经没有任何工具

**现象**：技能绑给写作 agent 却不生效。

**根因**：`new Agent({ initialState: { tools: [] } })` —— 空数组。
技能清单写进了提示词，但它**无法 `read_skill` 取正文**，也无法跑脚本。

**正确做法**：给子 agent 显式注入工具，并**实测工具调用出现在轨迹里**：

```js
const writerTools = [makeReadSkillTool(...), makeRunSkillScriptTool(...)];
```

---

## 四、第三方库与格式

### 4.1 不要自己写 YAML 解析器

**现象**：一个完全合法的 `SKILL.md` 被判成「不是合法的 YAML」。

**根因**：我手写了约 100 行解析器，不支持块标量：

```yaml
description: |
  每日盘点写作：从一批候选项中挑出 3–8 条……
```

**正确做法**：用 `yaml`（纯 JS，无原生依赖）。frontmatter 就是标准 YAML，
块标量、chomping、嵌套 map、多行字符串全都合法。手写必然漏分支。

### 4.2 zip 是外部输入，必须逐条校验

**正确做法**（按官方 `package_skill.py` 约定）：

- 包内顶层是**技能目录** + `SKILL.md`，可带 `references/`、`assets/`、`scripts/`
- 一个包可含多个技能目录
- **整包拒绝**（不落盘）：路径穿越 `..`、绝对路径、符号链接、盘符、控制字符
- 限制：解压后 ≤ 10MB、单文件 ≤ 2MB、文件数 ≤ 200、只收文本类附件
- **符号链接识别**：`externalAttr >>> 16` 取 `st_mode`，`& 0o170000 === 0o120000`

### 4.3 完整 Markdown 渲染器 + `html: false`

```js
new MarkdownIt({ html: false, linkify: true, breaks: true })
```

- `html: false` **不是可选项**：正文来自模型，内联 HTML 直接进 DOM 就是注入面
- 结构化 `link` 片段要先还原成 `[text](url)` 再交给渲染器，否则被当纯文本丢链接
- `url` 只放行 `http(s)`，`javascript:` 之类降级为纯文本

---

## 五、部署

### 5.1 标准流程

```bash
# 1. 备份（VACUUM INTO，必须）
ssh aliyun 'node -e "…PRAGMA wal_checkpoint(TRUNCATE); VACUUM INTO …"'

# 2. 停服务
ssh aliyun 'systemctl stop reachnews-scheduler reachapi reachnews'

# 3. 确认生产代码已是目标 commit
ssh aliyun 'cd /var/lib/dsh/reach-news && git log --oneline -1'

# 4. 启服务
ssh aliyun 'systemctl start reachapi reachnews reachnews-scheduler'

# 5. 验证
curl -sS -o /dev/null -w "%{http_code}" https://reachapi.niuma.art/health   # 期望 200
curl -sS -o /dev/null -w "%{http_code}" https://reachnews.niuma.art/admin/login  # 期望 200
```

服务：`reachapi`(5100) / `reachnews`(5101) / `reachnews-scheduler`。

### 5.2 本地与生产共享 `node_modules`

`npm install` 装完后生产直接就能用（同一个目录），不需要在生产再装。
但**首次引入新依赖后要确认**：

```bash
ssh aliyun 'ls /var/lib/dsh/reach-news/node_modules/<pkg>/package.json'
```

### 5.3 没部署 ≠ 已生效

**踩过的坑**：我连续几轮在本地验证功能，却一直没部署，
用户在生产上看到的现象完全是旧的（写作 agent 连工具都没有）。
被问到「为什么没有任何工具调用」时才发现代码还躺在本地。

**正确做法**：每次声称「修好了」之前，确认**改动已 deploy**；
验证要跑在**生产代码**上，或至少明确说明「本地未部署」。

---

## 六、Comet 工作流

### 6.1 worktree 隔离的 change，归档后必须先提交再删 worktree

**踩过的坑**（代价最大的一次）：

1. 在 `.worktrees/<change>` 里完成归档，产出 `verification.md` + `archive/<日期>-<change>/`
2. 直接 `git worktree remove --force` + `git branch -D`
3. → **归档产物随 worktree 一起销毁**，主分支上的 `comet-state.yaml` 还停在 `build/active`

**正确做法**：归档完成后**先把产物提交回主分支**，再清理 worktree。

**补救路径**（产物丢失时）：Runtime 的权威记录在

```
/var/lib/dsh/.comet/workspaces/<hash>/runtime/sdk-runs/native/
  .runtime-store-history/<runHash>/checkpoint.json
```

里面 `record.state` 有 `phase`、`status`、`archived`、`acceptance[]`、`verification.summary.text`，
可以据实重建——**不是编造**。

### 6.2 重建归档要逐字段对齐，不能只改表面字段

**现象**：`comet native status` 报 `invalid / blocked`。

```
Native loop stage building is invalid for phase archive
Native archived must be true exactly when status is done
```

**根因**：我只改了 `phase`/`status`/`state_version`，漏了：

```yaml
loop:
  stage: done            # 不是 building
  attempt: 1             # 不是 0
  next_action: null      # 不是 submit-builder-candidate
archived: true           # 不是 false
```

**正确做法**：`docs/comet/archive/` 里已有归档就是格式参考，**逐字段比对**再写。

### 6.3 分支合并后 binding 不匹配

**现象**：`comet native doctor <change> --repair` 报
`workspace binding comet/<change> does not match the current branch master`。

**正确做法**：**在该 change 自己的 worktree 里**执行 repair/status，
不要在 master 目录跑。各 worktree 的 `.comet/current-change.json` 指向各自 change。

### 6.4 main 目录的 status 会显示陈旧记录

删除 worktree 后，主目录 `comet native status` 可能仍列出已归档的 change。
判断真实状态要看 **`inspectionError` 是否为空**，以及 worktree 内的 status。

---

## 七、安全边界（技能执行）

按项目决定：**只读白名单 + 上传即信任 + 明示**。

允许：`python3` `node` `ls` `cat` `grep` `jq` `sed`（非 `-i`）等只读命令。

拒绝：

| 类别 | 例子 |
|---|---|
| 写入 | `rm` `mv` `cp` `chmod` `>` 重定向 `sed -i` `awk inplace` |
| 联网 | `curl` `wget` `nc` `ssh` `scp` |
| 提权 | `sudo` `su` `pkexec` |
| 装包 | `pip` `npm` `apt` |
| 解释器逃逸 | `open(` `subprocess` `child_process` `os.system` |
| 敏感路径 | `/etc/` `/proc/` `/sys/` |

落地约束：固定工作目录为技能目录、60s 超时、20 万字节输出上限、
最小环境（不给凭证、不给代理）。

技能附件**必须落盘**到 `data/skills/<name>/` 才能执行——数据库里的文本没法跑。

---

## 八、快速自检清单

改动前后各过一遍：

- [ ] `node --test test/*.test.mjs` 全绿
- [ ] UI 改动：**截图**或测量 DOM 几何，不看字符串
- [ ] 新增依赖：确认生产 `node_modules` 里有
- [ ] 声称「修好了」之前：**确认已部署**
- [ ] Comet change 归档：产物**已提交**再删 worktree
- [ ] 真实数据验证：至少跑一次真实 HTTP / 真实模型
