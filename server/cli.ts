import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createOpsRuntime, invokeOpsTool, listToolDescriptors } from './ops-core/index.js'

function printHelp(): void {
  console.log(`mrcap-ops CLI — AI-Native 个人产品矩阵运营中台

用法:
  npm run ops -- <命令> [选项]

命令:
  briefing                 输出全盘运营简报（官网流量 + 全仓库指标 + 版本漂移 + 告警）
  sync [--product <id>]    实时采集 GitHub 与官网指标并写入 ops.db
  products                 列出已登记产品清单
  health                   检查中台依赖和回归证据
  drift                    检查官网版本、GitHub Release 与本地未发版提交漂移
  audit                    巡检官网本地静态资源与链接完整性
  digest                   生成每日 Markdown 运营简报
  tools                    列出对 AI 开放的全部工具契约
  call <tool> [jsonArgs]   直接调用任意 ops-core 工具（自动落审计日志）

通用选项:
  --workspace <dir>        显式指定工作区目录（默认读取 MRCAP_OPS_WORKSPACE 或兄弟 ops-workspace）
  --json                   输出纯 JSON（便于 AI Agent / 脚本解析）
  -h, --help               查看帮助
`)
}

export async function runCli(argv: string[]): Promise<number> {
  const args = [...argv]
  if (args.length === 0 || args.includes('-h') || args.includes('--help')) {
    printHelp()
    return 0
  }

  let workspaceDir: string | undefined
  let asJson = false
  const positional: string[] = []
  let productFlag: string | undefined

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i]
    if (token === '--workspace') {
      workspaceDir = args[++i]
    } else if (token === '--json') {
      asJson = true
    } else if (token === '--product') {
      productFlag = args[++i]
    } else {
      positional.push(token)
    }
  }

  const command = positional[0]
  const runtime = createOpsRuntime({ workspaceDir })

  try {
    if (command === 'tools') {
      const list = listToolDescriptors()
      if (asJson) {
        console.log(JSON.stringify(list, null, 2))
      } else {
        for (const t of list) {
          console.log(`- ${t.name} [${t.access}]  ${t.title} — ${t.description}`)
        }
      }
      return 0
    }

    let toolName = ''
    let toolArgs: Record<string, unknown> = {}

    if (command === 'briefing') {
      toolName = 'ops_get_briefing'
    } else if (command === 'sync') {
      toolName = 'ops_sync_metrics'
      if (productFlag) toolArgs = { productId: productFlag }
    } else if (command === 'products') {
      toolName = 'ops_list_products'
    } else if (command === 'health') {
      toolName = 'ops_platform_health'
    } else if (command === 'drift') {
      toolName = 'ops_check_drift'
    } else if (command === 'audit') {
      toolName = 'ops_audit_site'
    } else if (command === 'digest') {
      toolName = 'ops_daily_digest'
    } else if (command === 'call') {
      toolName = positional[1] ?? ''
      const rawJson = positional[2]
      if (!toolName) {
        console.error('缺少工具名，示例：npm run ops -- call ops_get_briefing')
        return 1
      }
      if (rawJson) {
        toolArgs = JSON.parse(rawJson) as Record<string, unknown>
      }
    } else {
      console.error(`未知命令：${command}`)
      printHelp()
      return 1
    }

    const res = await invokeOpsTool(runtime, toolName, toolArgs, 'cli')
    if (!res.ok) {
      if (asJson) {
        console.log(JSON.stringify(res, null, 2))
      } else {
        console.error(`❌ ${res.error}`)
      }
      return 1
    }

    if (asJson) {
      console.log(JSON.stringify(res, null, 2))
    } else {
      console.log(`✅ ${res.summary}`)
      if (command === 'drift') {
        const payload = res.data as { items: Array<{ productName: string; siteVersion: string; latestReleaseTag: string; note: string; state: string }> }
        for (const item of payload.items) {
          console.log(`  [${item.state}] ${item.productName}: 官网=${item.siteVersion || '-'} | 最新=${item.latestReleaseTag || '-'} | ${item.note}`)
        }
      } else if (command === 'digest') {
        const payload = res.data as { markdown: string }
        console.log(payload.markdown)
      } else {
        console.log(JSON.stringify(res.data, null, 2))
      }
    }
    return 0
  } finally {
    runtime.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err))
      process.exitCode = 1
    })
}
