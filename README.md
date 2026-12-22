# mrcap-ops

## 中台健康检查

非 Node 项目可在私有工作区的 `platform-scopes.json` 登记，例如 `{"demo":"Android"}`。可选类型为 Python、Python/Tauri、Android、静态站点。只有没有直接依赖规则且根目录没有 package.json 的项目会单列为范围外。未登记本地路径会明确标注。清单损坏、已登记的路径失效仍报警，若后来加上 package.json 则自动恢复扫描。范围外不算验证通过。

工作台总览和每日简报自动检查。CLI 执行 `node --import tsx server/cli.ts health --json`，MCP 使用只读工具 `ops_platform_health`。扫描登记根目录的 package.json，比较直接声明的固定版本与中台最近可达 Git 标签、已采集发布快照中较高的稳定版本。范围、分支、不可读清单单独标记。此结果不代表锁文件、实际安装版本或远端最新状态。

私有工作区可新增 platform-health.json。每个项目和依赖组合一条规则。下例要求接入 UI 门禁，验收后将 commit 换为受测提交完整 SHA，并填写实际覆盖的能力和测试结果。

```json
[{
  "project": "demo",
  "dependency": "mrcap-ui",
  "required": ["gate"],
  "evidence": {
    "commit": "0000000000000000000000000000000000000000",
    "passed": true,
    "capabilities": ["gate"]
  }
}]
```

没有 evidence 记为未验证。提交变化或工作区有改动时标记待复验。只在匹配的证据中核对所需能力，缺项表示未提供覆盖证据。请让验收流程更新此文件。扫描器不会执行消费仓库中的脚本或自动升级依赖。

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
