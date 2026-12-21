# mrcap-ops — AI-Native 运营中台技能指南

适用场景：外部编码 / 桌面 Agent（Antigravity、Claude Code、Codex、OpenMigo）需要了解产品矩阵全局数据、巡检官网资源、生成官网版本同步提案、批量起草多平台宣发内容、沉淀并归档用户反馈或生成每日运营简报时使用。

## 1. 接入方式

- **MCP Server（推荐）**：`npm run --silent mcp`（通过 `MRCAP_OPS_WORKSPACE` 指定私有工作区目录），标准 JSON-RPC 2.0 stdio，自动暴露全部 22 项工具与 `ops://briefing` / `ops://products` / `ops://audit` 资源。
- **结构化 CLI**：`npm run ops -- <briefing|sync|products|drift|audit|digest|tools|call> --json`。

## 2. 全部 22 项统一工具

| 分组 | 工具名 | 权限 | 用途 |
|---|---|---|---|
| 态势感知 | `ops_get_briefing` | `read` | 全盘运营简报（流量/Stars/下载/漂移/待办/审计） |
| 态势感知 | `ops_list_products` / `ops_inspect_product` | `read` | 产品矩阵清单与单产品深查（含本地未发版提交） |
| 态势感知 | `ops_sync_metrics` / `ops_upsert_product` | `write_local` | 实时拉取 GitHub 与官网指标、登记/更新产品 |
| 发版联动 | `ops_check_drift` / `ops_audit_site` | `read` | 版本漂移检查、官网本地静态资源与链接完整性巡检 |
| 审批门禁 | `ops_propose_site_sync` / `ops_list_proposals` / `ops_decide_proposal` | `write_external` | 生成官网版本同步 Dry-run Diff 提案与人工审批执行 |
| 内容工厂 | `ops_generate_content` / `ops_save_content_draft` / `ops_update_content_status` | `write_local` | 经 `mrcap-llm` 按工作区风格批量生成多渠道草稿与状态回填 |
| 内容工厂 | `ops_list_content_drafts` / `ops_lint_content` | `read` | 草稿查询与确定性去 AI 味体检（零模型消耗） |
| 反馈与简报 | `ops_sync_github_issues` / `ops_add_feedback` / `ops_list_feedback` / `ops_triage_feedback` | `write_local` | 拉取 GitHub Issues、收录微信/邮件反馈、AI 自动归类 |
| 反馈与简报 | `ops_propose_wishlist_route` / `ops_daily_digest` / `ops_list_actions` | 混合 | 生成归档入 `docs/wishlist.md` 提案、Markdown 运营日报与审计日志 |

## 3. 安全红线

- 禁止将私有工作区中的 `.env`、`ops.db`、真实凭据或个人私有文案提交到 `mrcap-ops` 开源仓库。
- 涉及外部仓库写入的提案（`site_version_sync`、`wishlist_append`），AI 只允许创建 `pending` 提案，必须由人工审批后方可执行。

审批决定仅允许工作台专用入口执行。MCP、CLI 和副驾可查看提案，请用户在工作台核对后确认。若进程中断且状态仍在执行中，请逐项核对目标文件与提案前后快照，不自动重放。
