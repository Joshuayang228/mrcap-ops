# 施工合同 001：mrcap-ops AI-Native 运营中台架构与分阶段交付

- 状态：已确认，Phase 1 执行中
- 日期：2026-12-21
- 仓库边界：开源引擎 `中台/mrcap-ops`（MIT）；私有数据工作区 `个人项目/ops-workspace/`（不入开源仓）

## 1. 目标与核心原则

打造一个「可视化 + 极致 AI 驱动」的个人独立产品运营中台，让 AI 能够**了解一切运营状态、调用一切运营能力**，让人通过清爽的 `mrcap-ui` 工作台**看清全局、审稿拍板、随时用自然语言调度运营动作**。

- **单一内核、三端平权**：`server/ops-core/` 提供统一状态存储（SQLite + 原子 JSON）与统一 Tool Registry；Web API、MCP Server（stdio JSON-RPC 2.0）、结构化 CLI（`--json`）和网页内嵌 AI 运营副驾完全复用同一套工具定义。
- **读写分级安全**：只读采集、趋势分析、版本漂移巡检、草稿生成、反馈分类可直接执行；涉及外部仓库写入、部署、对外发布的副作用工具必须走「预览 Diff → 人工审批 → 执行并写审计日志」闭环。
- **零私有泄露**：开源仓仅含通用引擎与示例模板（`examples/workspace/`），实际产品矩阵、流量接口配置、写作规范与数据库全部位于 `MRCAP_OPS_WORKSPACE` 指向的私有工作区。

## 2. 数据模型（`ops-workspace/`）

- `products.json`：全线产品与中台包唯一事实源（`id`, `name`, `category`, `repo`, `localPath`, `sitePath`, `currentVersion`, `platforms`, `channels`, `tags`）。
- `workspace.json`：站点统计接入配置（如官网 `statsUrl`）、默认渠道列表、风格提示词文件路径。
- `ops.db`（Node 22 原生 `node:sqlite` WAL 模式）：
  - `metric_snapshots`：按日/按次采集的站点 UV/PV、页面热度、各 GitHub 仓库 Stars / Forks / Open Issues / Latest Release / Asset Downloads。
  - `release_checks`：版本漂移与巡检结果（GitHub 最新 Tag vs 官网展示版本、本地未发版提交数、资源检查）。
  - `content_items`：按主题/版本组织的多平台宣发草稿（状态 `draft` / `approved` / `published`，带发布链接与自检结果）。
  - `feedback_items`：统一用户反馈箱（来源 `github_issue` / `github_discussion` / `wechat` / `email` / `manual`，AI 归类、去重与关联目标文档）。
  - `ops_actions`：工具调用审计日志与待审批动作队列（`pending_approval` / `executed` / `rejected` / `failed`）。

## 3. 分阶段交付边界（每阶段独立完整可用）

### Phase 1：内核底座 + 全线数据驾驶舱 + MCP Server / CLI（当前执行）
- **交付范围**：
  1. 用 `mrcap-kit`（`web-fullstack`）初始化 `中台/mrcap-ops`，保留并通过 `mrcap-ui/gate` + `mrcap-llm/gate` 双 AST 门禁。
  2. 落地 `server/ops-core/`：工作区加载与安全校验、`node:sqlite` WAL 存储、产品事实源读写、GitHub 全仓库指标采集器（支持 `GITHUB_TOKEN` 与无 Token 公开只读降级）、官网统计采集器（支持公开 `/api/stats` 与可选管理员只读凭证）、版本漂移初检、统一 Tool Registry 与审计日志。
  3. 落地 **MCP Server**（`server/mcp.ts`，标准 JSON-RPC 2.0 stdio，零外部 SDK 依赖，暴露 `initialize` / `tools/list` / `tools/call` / `resources/list` / `resources/read`）与 **结构化 CLI**（`server/cli.ts`，支持 `briefing` / `sync` / `products` / `drift` / `tools` / `call`）。
  4. 落地 **可视化工作台 Phase 1 视图**（遵守 `mrcap-ui` 一屏一主题）：
     - 「总览驾驶舱」：全线核心 KPI、最近趋势、全线产品矩阵卡片（实时版本、Stars、下载数、漂移状态）、一键同步与今日运营简报；
     - 「AI 工具目录与审计」：直观查看当前对 AI 开放的全部工具、实时试跑、复制 MCP 接入配置与查看调用审计日志；
     - 保留 `mrcap-kit` 预装的「模型与外观设置」与用量账本。
  5. 初始化私有 `个人项目/ops-workspace/`（包含瓶盖先生真实 8 个项目 + 官网配置，不入开源仓）并拉取真实基线快照验证。
- **验收标准**：`npm run test`（含双 AST 门禁 + 存储/采集器/MCP 协议单测）全绿、`npm run build` 零错、CLI `briefing --json` 返回真实全线快照、MCP `tools/list` & `tools/call` 实测通过、浏览器截图验收工作台。

### Phase 2：发版与官网联动（Release Ops）
- 深化本地仓库与 GitHub Release 的版本漂移检测（未发版 commit 摘要）、官网卡片/项目页版本与更新日志自动同步适配器（生成 Dry-run Diff）、截图存在性与外链巡检、审批队列执行器与可视化「发版中心」Tab。

### Phase 3：AI 内容分发工厂 + 网页内置 AI 运营副驾（Content Ops & Copilot）
- 经 `mrcap-llm` 接入工作区私有写作风格与去 AI 味规则，从 Release / Commit 一次生成多平台差异化草稿（GitHub / 朋友圈 / 小红书 / 公众号 / 即刻 / V2EX / X），带 AI 腔自检与发布链接回填。
- 在可视化工作台内嵌全局 **AI 运营副驾**（ReAct Tool Loop 直接调用 `ops-core` 全套工具 + 副作用工具走审批卡片）。

### Phase 4：反馈归口箱 + 自动化定时巡检（Feedback Ops & Automation）
- 自动拉取各仓库 GitHub Issues / Discussions + 快速粘贴微信/邮件碎片反馈 → AI 自动归类、识别重复、提取需求 → 一键生成目标仓库 `docs/wishlist.md` 增量补丁（经审批写入）；配套每日定时采集与周报生成。
