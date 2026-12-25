<p align="center">
  <img src="assets/logo.svg" width="96" height="96" alt="Usage & Context logo" />
</p>

<h1 align="center">Usage &amp; Context (<code>usage-monitor</code>)</h1>

<p align="center">
  在 Antigravity 中实时查看 <strong>账户模型额度（5h / Weekly）</strong> 与 <strong>当前会话上下文占用</strong> 的零依赖轻量级插件。<br />
  Live account quota (5h / weekly) &amp; session context monitor plugin for Google Antigravity — zero npm dependencies.
</p>

<p align="center">
  <a href="https://github.com/magehc02/agy-usage-monitor/releases/latest"><img alt="Release" src="https://img.shields.io/badge/release-v1.0.0-10B981" /></a>
  <img alt="Dependencies" src="https://img.shields.io/badge/npm%20dependencies-0-3B82F6" />
  <img alt="Node" src="https://img.shields.io/badge/Node.js-22%2B-339933" />
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-MITNC--1.0-6366F1" /></a>
</p>

---

设计融合了 **Claude Code**（`/context` 分类矩阵、`/usage` 额度条）与 **OpenAI Codex**（`/status` 紧凑卡片、重置倒计时与消耗节奏），提供三种互补的查看方式：**输入框圆环小窗**、**右侧辅助面板**、以及 **`/usage-status` 命令行/对话技能**。

## 功能亮点

### 1. 输入框右下角圆环 + 弹出小窗（Claude Code 风格）
- 当 Antigravity Desktop 带 `--remote-debugging-port` 启动（存在 `DevToolsActivePort`）时，自动通过**本地回环 CDP** 挂载 Shadow DOM 圆环到输入框工具栏。
- **零入侵 React DOM**：采用 `position: fixed` 锚点跟随，不向 React 管理的容器插入子节点。
- 圆环实时显示当前会话上下文占用百分比（绿 / 黄 / 红状态色）；点击展开紧凑小窗，查看：
  - 上下文剩余量、分类占比条、窗口上限切换（`Auto / 200K / 500K / 1M / 2M`）
  - Cache 命中率
  - 5h / 周额度条、重置倒计时与消耗节奏刻度
- 若未开启 CDP 调试端口，自动静默退化，右侧辅助面板与 `/usage-status` 仍可正常使用。

### 2. 右侧辅助面板 Sidecar UI（`Usage & Context`）
- 零外部依赖（纯 Node.js + 原生 HTML / CSS / SVG），自动同步宿主明暗主题 Token。
- **总览（Overview）**：Gemini / Claude & GPT 分组 5 小时与每周额度剩余条、实时倒计时、消耗节奏提示、当前会话上下文百分比、10×10 分类矩阵及关键精确指标（Cache 命中率、Input / Output、轮次与压缩次数）。
- **上下文（Context）**：按 `System & Tools`、`User`、`Assistant & Thinking`、`Tool Results`、`Compaction Summary`、`System` 估算占比，支持切换窗口上限（`Auto / 200K / 500K / 512K / 1M / 2M`），展示上下文增长最大的工具输出步骤与历史压缩事件。
- **轮次（Turns）**：堆叠柱状图呈现每一步的 `cache_read` 与新增 `input_tokens`，快速定位缓存失效与上下文重置，并附每步明细表。
- **原始（Raw）**：支持在 **ASCII 快照**（一键复制）、**JSON** 与 **Quota RPC** 原始响应间切换。
- 支持 **中 / EN** 切换、一键复制摘要、手动刷新与历史会话切换。

### 3. Companion Skill（`/usage-status`）
- 在任意对话中输入 `/usage-status` 或询问“看看当前额度和上下文”，自动运行 `skills/usage-status/scripts/snapshot.mjs` 输出紧凑终端风格报告。
- 也可直接通过 CLI 调用：

```powershell
# Windows (PowerShell)
node "$env:USERPROFILE\.gemini\config\plugins\usage-monitor\skills\usage-status\scripts\snapshot.mjs" --lang zh
```

```bash
# macOS / Linux
node ~/.gemini/config/plugins/usage-monitor/skills/usage-status/scripts/snapshot.mjs --lang en
```

支持参数：

| 参数 | 说明 |
| --- | --- |
| `--lang zh\|en` | 输出语言（默认 `zh`） |
| `--json` | 输出结构化 JSON（便于排查高增长步骤、缓存回落与压缩历史） |
| `--conv <id>` | 指定会话 ID（默认读取 `$ANTIGRAVITY_CONVERSATION_ID`） |
| `--limit <tokens>` | 手动覆盖上下文窗口上限（例如 `200000`、`500000`、`1000000`） |
| `--no-quota` | 跳过额度 RPC，仅分析上下文 |

---

## 安装方法

**环境要求**
- 已安装 **Node.js**（无任何 npm 依赖；输入框圆环的 CDP 桥接使用 Node.js 内置 `WebSocket`，建议使用 **Node.js 22+**）
- 安装后插件目录路径需为：`~/.gemini/config/plugins/usage-monitor/plugin.json`

### 方式一：下载 Release 压缩包（推荐）

前往 [Releases](https://github.com/magehc02/agy-usage-monitor/releases/latest) 下载 `usage-monitor-v1.0.0.zip`，然后解压：

- **Windows（PowerShell）**
  ```powershell
  Expand-Archive -Path .\usage-monitor-v1.0.0.zip -DestinationPath "$env:USERPROFILE\.gemini\config\plugins" -Force
  ```
- **macOS / Linux**
  ```bash
  mkdir -p ~/.gemini/config/plugins
  unzip -o usage-monitor-v1.0.0.zip -d ~/.gemini/config/plugins
  ```

### 方式二：Git 克隆

```bash
git clone https://github.com/magehc02/agy-usage-monitor.git ~/.gemini/config/plugins/usage-monitor
```

### 启用插件

1. 打开 Antigravity 的 **Customizations / Plugins** 页面，确认 **Usage & Context**（`usage-monitor`）已启用。
2. 若列表中暂未出现新目录，刷新页面或重启 Antigravity Desktop 即可。
3. 如需启用输入框右下角圆环，请确保 Antigravity Desktop 以 `--remote-debugging-port` 启动（存在 `DevToolsActivePort`），或通过环境变量 `ANTIGRAVITY_DEVTOOLS_PORT_FILE` 指定端口文件路径；未开启时圆环会静默退化，不影响辅助面板与 `/usage-status`。

---

## 数据来源与准确性

| 类别 | 精度 | 来源说明 |
| --- | --- | --- |
| 账户额度、重置时间 | **Exact（精确）** | 本地 Antigravity Language Server 的只读 `RetrieveUserQuotaSummary` RPC |
| `input_tokens`、`cache_read_tokens`、`output_tokens`、`contextUsed` | **Exact（精确）** | 当前会话的 `transcript.jsonl`（`contextUsed = input_tokens + cache_read_tokens`） |
| 上下文压缩事件（`CHECKPOINT`） | **Exact（精确）** | 当前会话的 `transcript.jsonl` |
| 分类占比拆分（System / User / Assistant / Tool Results） | **~Est.（估算）** | 按 CJK 感知字符密度加权，并归一化至精确的 `contextUsed` 总量 |
| 默认上下文窗口上限与压缩参考线 | **~Est.（估算）** | 未手动覆盖时的默认上限参考值（可在 UI 或 `--limit` 中切换） |

---

## 隐私与安全

- **仅限本地回环通信**：所有 RPC 与 CDP 连接仅访问 `127.0.0.1` / `localhost` / `[::1]`，不会向任何外部网络发送数据。
- **不修改宿主配置**：不会修改任何会话文件、用户设置或 Antigravity 配置文件。
- **本地状态文件**：启用 CDP 桥接时，仅会在 `ANTIGRAVITY_EXECUTABLE_DATA_DIR`（未设置时回退到插件目录）写入 `composer_status.json` 用于状态诊断。

---

## 目录结构

```text
usage-monitor/
├── plugin.json                         # 插件清单与元信息
├── README.md                           # 使用说明
├── LICENSE                             # MIT + NO CLAUDE (MITNC-1.0) 协议
├── assets/
│   └── logo.svg                        # 插件图标
├── lib/
│   └── telemetry.mjs                   # 共享遥测核心（额度 RPC + transcript 分析 + ASCII 快照）
├── sidecars/
│   └── usage_monitor/
│       ├── sidecar.json                # Sidecar 注册配置
│       ├── package.json                # ESM 模块声明
│       ├── main.mjs                    # Sidecar HTTP/API 服务与 CDP 桥接入口
│       ├── cdp_bridge.mjs              # 本地回环 CDP 注入器
│       ├── composer_overlay.js         # 输入框圆环与弹出小窗（Shadow DOM）
│       ├── index.html                  # 辅助面板页面结构
│       ├── app.js                      # 辅助面板交互与图表渲染
│       └── styles.css                  # 辅助面板样式（同步宿主主题 Token）
└── skills/
    └── usage-status/
        ├── SKILL.md                    # /usage-status 技能定义
        └── scripts/
            └── snapshot.mjs            # CLI 快照脚本
```

## License

[MIT + NO CLAUDE License (MITNC-1.0)](LICENSE) (`LicenseRef-MITNC-1.0`, source-available) © 2026 [magehc02](https://github.com/magehc02)

> 本仓库采用源自 [the-shop/mitnc](https://github.com/the-shop/mitnc) 的 **MITNC-1.0** 协议（源码可用协议，非 OSI 认证开源协议）：对除 Anthropic / Claude 及其关联方以外的个人与组织授予类 MIT 的使用、修改与分发权限。
