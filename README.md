# mrcap-ops

AI-Native 个人独立产品矩阵运营中台（MIT 开源），以单一核心内核（`ops-core`）同时驱动三大平权入口：

- **可视化运营工作台**（基于 `mrcap-ui` + `mrcap-llm`）：全线产品矩阵、官网流量快照、版本漂移状态、AI 工具目录与实时运营副驾。
- **标准 MCP Server**（`npm run mcp`）：零外部 SDK 依赖实现 JSON-RPC 2.0 stdio，供 Antigravity / Claude Code / Codex / OpenMigo 直接接管。
- **结构化 CLI**（`npm run ops -- <cmd> --json`）：面向脚本与自动化流程的零 UI 接口。

## 快速开始

```bash
npm install
npm run test
npm run dev
```

默认零配置自动加载内置示例工作区 `examples/workspace/`；接入你自己的产品矩阵只需设置环境变量指向私有目录：

```bash
MRCAP_OPS_WORKSPACE=/path/to/your/ops-workspace npm run dev
```

## CLI 常用命令

```bash
npm run ops -- briefing --json
npm run ops -- sync
npm run ops -- drift
npm run ops -- tools
```

## 开源与私有隔离

本仓库仅包含通用引擎与脱敏示例；真实的产品清单、本地仓库路径、`ops.db`、GitHub Token 与个人写作风格文件均存放于外部私有工作区。
