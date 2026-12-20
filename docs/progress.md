# 进展账本 — mrcap-ops 运营中台

## 进展总览

| 阶段 | 状态 | 一句话 | 文档 |
|---|---|---|---|
| Phase 1：底座 + 驾驶舱 + MCP/CLI | ✅ 完成 | 落地 `ops-core`、SQLite WAL、GitHub/官网采集器、11 项统一工具、MCP Server、CLI 与 `mrcap-ui` 驾驶舱，通过双 AST 门禁与实机验收 | [001-mrcap-ops-architecture.md](requirements/001-mrcap-ops-architecture.md) |
| Phase 2：发版与官网联动 | ❌ 未开始 | 版本漂移自动同步、截图/外链巡检与 Dry-run 审批执行 | [001-mrcap-ops-architecture.md](requirements/001-mrcap-ops-architecture.md) |
| Phase 3：内容工厂 + AI 运营副驾 | ❌ 未开始 | 多平台去 AI 味宣发流水线与网页内置工具调用副驾 | [001-mrcap-ops-architecture.md](requirements/001-mrcap-ops-architecture.md) |
| Phase 4：反馈归口箱 + 定时巡检 | ❌ 未开始 | GitHub/微信碎片反馈清洗入 wishlist 与每日自动快照周报 | [001-mrcap-ops-architecture.md](requirements/001-mrcap-ops-architecture.md) |

---

## 流水记录

### 2026-12-21
- **【完成】** 完成 Phase 1 全链路交付并通过验收：9 项单测 + `mrcap-ui/gate` 18 条 AST 门禁 + `mrcap-llm/gate` 全绿、`tsc && vite build` 零错、MCP stdio 实测 11 项工具可用、Playwright 桌面/手机截图核验无溢出；首次接通私有 `ops-workspace/` 即自动检出 5 个官网版本漂移项。
- **【坑】** MCP stdio 在 stdin 关闭瞬间直接关闭 SQLite 导致异步工具写入报 `database is not open`，已通过串行 Promise 链等待 pending 请求结束后再关闭数据库修复。
- **【决策】** 确定 `mrcap-ops` 采用「单一内核（`ops-core`）→ 可视化工作台 + MCP Server + 结构化 CLI」三端平权架构，开源引擎放 `中台/mrcap-ops`，真实产品配置与数据隔离在私有 `个人项目/ops-workspace/`。
- **【完成】** 通过 `中台/mrcap-kit`（`web-fullstack --vault`）初始化项目骨架，补全 L4 规则链 `AGENTS.md` 与四阶段施工合同。
