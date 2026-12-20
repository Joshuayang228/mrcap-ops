# AGENTS.md — mrcap-ops 运营中台权威规则

<!-- RULE_HIERARCHY:START -->
> 规则层级：**L4 · 独立项目规则**
> 规则链（父 → 子）：`L1 <Vault>/AGENTS.md` → `L2 <Vault>/积核/项目/AGENTS.md` → `L3 <Vault>/积核/项目/个人项目/AGENTS.md` → `L3.5 <Vault>/积核/项目/个人项目/中台/AGENTS.md` → `L4 <Vault>/积核/项目/个人项目/中台/mrcap-ops/AGENTS.md`
> 加载约定：仅适用于 `<Vault>`（`瓶盖的AI碎碎念`）内部；始终按父 → 子读取。若 Agent 从子目录或独立 Git repo root 启动且未自动加载上层规则，必须主动补读；冲突时近层优先，安全红线不可覆盖。
<!-- RULE_HIERARCHY:END -->

> `AGENTS.md` 是本项目面向所有开发 Agent 的 canonical source。
> Claude Code 通过同目录 `CLAUDE.md` 的 `@AGENTS.md` 导入；其他工具直接读取。

## 项目定位

`mrcap-ops` 是瓶盖先生个人 App 工厂的 **AI-Native 运营中台引擎**（开源仓库 `Joshuayang228/mrcap-ops`），以单一工具与状态内核（`ops-core`）同时驱动三大平权入口：

1. **可视化运营工作台**（`mrcap-ui` + `mrcap-llm`）— 总览驾驶舱、发版与官网联动、内容分发工厂、反馈归口箱、全局 AI 运营副驾。
2. **MCP Server**（`bin/mcp.mjs` / `server/mcp.ts`）— 让任何外部 Agent（Antigravity / Claude Code / Codex / OpenMigo）直接读取全盘运营态并调用全套运营动作。
3. **结构化 CLI**（`bin/cli.mjs` / `server/cli.ts`）— 面向脚本、定时任务与编码 Agent 的零 UI JSON 接口。

施工合同见 [docs/requirements/001-mrcap-ops-architecture.md](docs/requirements/001-mrcap-ops-architecture.md)，进展账本见 [docs/progress.md](docs/progress.md)。

## 开源与私有边界（铁律）

- **开源仓零私有信息**：本仓库严禁提交任何真实产品私有路径、API Key、GitHub Token、服务器 IP/密码、真实用户流量库、微信二维码或个人风格私有文案；一切业务配置通过环境变量 `MRCAP_OPS_WORKSPACE` 指向外部私有目录（如 `ops-workspace/`）注入。
- **读写分级门禁**：
  - 读/采集/分析/草稿生成/本地检查：允许 AI 自动直跑；
  - 外部副作用（修改外部仓库文件、Git Push、服务器部署、对外发布）：必须先生成可审计的 `dry-run` 变更方案进入待审批队列，经人工确认后方可执行，全程落审计日志。

## 工程硬约束

- **双 AST 门禁**：前端代码必须通过 `mrcap-ui/gate` 全部 18 条规则；服务端代码必须通过 `mrcap-llm/gate` 安全门禁（禁止绕过 `mrcap-llm` 手写模型请求）。
- **单一内核**：HTTP API、MCP Server、CLI 与内置 AI 副驾必须共享 `server/ops-core/` 的同一套 Tool 注册表与状态存储，禁止为不同入口复制两套业务逻辑。
- **防路径穿越与脱敏**：任何工作区文件读写必须经过安全路径校验；对外接口错误不得泄露堆栈、凭据或内部绝对路径。
- **验证收尾**：每次改动提交前必须跑通 `npm run test` 与 `npm run build` 并追加 [docs/progress.md](docs/progress.md)。
