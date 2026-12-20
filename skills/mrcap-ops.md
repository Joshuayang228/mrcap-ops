# mrcap-ops — AI-Native 运营中台技能指南

适用场景：外部编码 / 桌面 Agent（Antigravity、Claude Code、Codex、OpenMigo）需要了解产品矩阵全局数据、检查版本漂移、沉淀多平台宣发草稿或归口用户反馈时使用。

## 1. 接入方式

- **MCP Server（推荐）**：`npm run --silent mcp`（通过 `MRCAP_OPS_WORKSPACE` 指定私有工作区目录），标准 JSON-RPC 2.0 stdio，自动暴露全部工具与 `ops://briefing` / `ops://products` / `ops://audit` 资源。
- **结构化 CLI**：`npm run ops -- <briefing|sync|products|drift|tools|call> --json`。

## 2. 核心工具清单

| 工具名 | 权限 | 用途 |
|---|---|---|
| `ops_get_briefing` | `read` | 一次拿到全盘运营简报（官网 UV/PV、全仓库 Stars/下载量、版本漂移、告警与近期审计） |
| `ops_sync_metrics` | `write_local` | 实时拉取 GitHub 与官网指标并写入 `ops.db` |
| `ops_check_drift` | `read` | 对比官网版本、GitHub Release/Tag 与本地未发版提交 |
| `ops_inspect_product` | `read` | 查看单产品历史快照、未发版提交、草稿与反馈 |
| `ops_upsert_product` | `write_local` | 在 `products.json` 注册或更新产品 |
| `ops_save_content_draft` | `write_local` | 将多平台宣发草稿存入工作台待审阅 |
| `ops_list_content_drafts` | `read` | 查询草稿与已发布记录 |
| `ops_add_feedback` | `write_local` | 录入微信/GitHub/邮件等来源的用户反馈 |
| `ops_list_feedback` | `read` | 按产品/分类/状态查询反馈 |
| `ops_list_actions` | `read` | 查看 AI 与人工操作审计日志 |

## 3. 安全红线

- 禁止将私有工作区中的 `.env`、`ops.db`、真实凭据或个人私有文案提交到 `mrcap-ops` 开源仓库。
- 涉及外部仓库写入、Git Push、服务器部署或对外发布的动作，必须先预览 Diff 并经人工确认。
