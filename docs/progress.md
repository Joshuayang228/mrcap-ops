# 进展账本 — mrcap-ops 运营中台

## 健康检查范围

总览、日报和工具结果分开展示非 Node 登记项目、清单不可读和已扫描依赖。加入范围规则失效、坏清单、路径错误和重新接入的回归测试。

## v0.2.1 账本写入

改用 mrcap-data v0.3.0 的 createJsonLog，沿用原账本格式、白名单、单进程写入与 2,000 条上限。健康检查在升级前检测出三项依赖落后。通过 13 项测试和生产构建。

## 中台健康检查与依赖升级

总览、日报、CLI 和 MCP 共享依赖检查。可选私有规则将能力与测试结果绑定到干净提交。升级 UI、LLM，统一文本与语音用量展示，接入 Data 的安全路径与原子写入。验证覆盖版本比较、缺失依赖、过期证据、失败和无效配置。

## 进展总览

| 阶段 | 状态 | 一句话 | 文档 |
|---|---|---|---|
| Phase 1：底座 + 驾驶舱 + MCP/CLI | ✅ 完成 | 落地 `ops-core`、SQLite WAL、GitHub/官网采集器、MCP Server、CLI 与 `mrcap-ui` 驾驶舱 | [001-mrcap-ops-architecture.md](requirements/001-mrcap-ops-architecture.md) |
| Phase 2：发版与官网联动 | ✅ 完成 | 落地官网静态资源/链接巡检、版本漂移 Dry-run Diff 提案、审批执行器与「发版与同步」Tab | [001-mrcap-ops-architecture.md](requirements/001-mrcap-ops-architecture.md) |
| Phase 3：内容工厂 + AI 运营副驾 | ✅ 完成 | 落地 `mrcap-llm` 多平台草稿生成、确定性去 AI 味体检与可自主调工具的 ReAct 运营副驾 | [001-mrcap-ops-architecture.md](requirements/001-mrcap-ops-architecture.md) |
| Phase 4：反馈归口箱 + 每日简报 | ✅ 完成 | 落地 GitHub Issues 拉取、碎片反馈收录、AI 归类、wishlist 审批归档与 Markdown 每日简报 | [001-mrcap-ops-architecture.md](requirements/001-mrcap-ops-architecture.md) |

---

## 流水记录

### 2026-12-21
- **【完成】** 全量交付 Phase 2–4：统一工具注册表扩展至 22 项（Web / MCP / CLI / 内置 AI 副驾完全同源），外部写入全部纳入 `ops_proposals` Dry-run Diff 审批队列；可视化工作台补齐「发版与同步」「内容工厂」「反馈归口箱」三大 Tab 并通过双 AST 门禁与实机巡检验收。
- **【完成】** 完成 Phase 1 全链路交付并通过验收：9 项单测 + `mrcap-ui/gate` 18 条 AST 门禁 + `mrcap-llm/gate` 全绿、`tsc && vite build` 零错、MCP stdio 实测可用、Playwright 桌面/手机截图核验无溢出；首次接通私有 `ops-workspace/` 即自动检出 5 个官网版本漂移项。
- **【坑】** MCP stdio 在 stdin 关闭瞬间直接关闭 SQLite 导致异步工具写入报 `database is not open`，已通过串行 Promise 链等待 pending 请求结束后再关闭数据库修复。
- **【决策】** 确定 `mrcap-ops` 采用「单一内核（`ops-core`）→ 可视化工作台 + MCP Server + 结构化 CLI」三端平权架构，开源引擎放 `中台/mrcap-ops`，真实产品配置与数据隔离在私有 `个人项目/ops-workspace/`。

- 审批仅走工作台专用入口，执行前核对文件快照并条件抢占，失败时逆序补偿。限制跨源请求并绑定模型服务地址。

## 主题选择器同步

设置页复用 mrcap-ui v0.9.0 的 ThemePicker。应用继续负责主题预览和保存，详版卡片按可用宽度换列。

## Kit 设置与用量唯一维护源接入

基于公开入口 `mrcap-kit/settings-source`（v0.3.0）接入固定三份受管文件（`src/components/SettingsModal.tsx`、`src/components/UsagePanel.tsx`、`server/usage-ledger.ts`）的一致性检查与安全同步：新增维护脚本 [scripts/settings-source.ts](../scripts/settings-source.ts) 与 `npm run settings:check` / `npm run settings:sync` 命令，并在 `npm test` 自动核验三文件一致（无 Git 依赖）。同步模式默认只读、仅写固定三文件、要求 Git 工作区干净且待更新文件已纳入 HEAD，拒绝软链接/目录连接点与非普通文件，先核验全部再原子写入；临时目录回归覆盖检查、只读默认、本地改动拦截与整批预检保护。v0.2.4 保持 UI、运行代码与三份现有文件不变。检查 Git 索引标志，拒绝覆盖标记为 assume-unchanged 或 skip-worktree 的改动文件。
