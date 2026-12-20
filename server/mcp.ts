import { createInterface } from 'node:readline'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createOpsRuntime, invokeOpsTool, listToolDescriptors, type OpsRuntime } from './ops-core/index.js'

export interface JsonRpcRequest {
  jsonrpc?: string
  id?: string | number | null
  method: string
  params?: Record<string, unknown>
}

export interface JsonRpcResponse {
  jsonrpc: '2.0'
  id: string | number | null
  result?: unknown
  error?: { code: number; message: string }
}

const MCP_RESOURCES = [
  {
    uri: 'ops://briefing',
    name: '全盘运营简报',
    description: '实时产品矩阵指标、官网 UV/PV、版本漂移与告警汇总',
    mimeType: 'application/json',
  },
  {
    uri: 'ops://products',
    name: '产品清单事实源',
    description: '已登记的全部产品、中台包与最新指标',
    mimeType: 'application/json',
  },
  {
    uri: 'ops://audit',
    name: 'AI 与人工操作审计日志',
    description: '近期通过 Web / MCP / CLI 执行的运营操作记录',
    mimeType: 'application/json',
  },
] as const

/**
 * 处理单条标准 MCP JSON-RPC 2.0 消息（供 stdio 服务与单元测试共用）。
 *
 * 背景：外部 Agent（Antigravity / Claude Code / Codex / OpenMigo）需要标准 MCP 协议读写运营中台全部状态与动作。
 * 设计意图：零外部 SDK 依赖直接实现 MCP stdio JSON-RPC 2.0（`initialize` / `tools/*` / `resources/*`），
 * 所有调用统一经 `invokeOpsTool` 落审计日志，与 Web/CLI 完全同源。
 * 关键约束：MCP stdio 协议要求 stdout 仅输出合法 JSON-RPC 行，严禁向 stdout 打印普通调试日志。
 */
export async function handleMcpMessage(
  runtime: OpsRuntime,
  msg: JsonRpcRequest,
): Promise<JsonRpcResponse | null> {
  const id = msg.id ?? null

  // 通知类消息（无 id）无需响应
  if (msg.method === 'notifications/initialized' || msg.method === 'notifications/cancelled') {
    return null
  }

  if (msg.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: {
          tools: {},
          resources: {},
        },
        serverInfo: {
          name: 'mrcap-ops',
          version: '0.1.0',
        },
      },
    }
  }

  if (msg.method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} }
  }

  if (msg.method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        tools: listToolDescriptors().map((t) => ({
          name: t.name,
          description: `[${t.access}] ${t.title} — ${t.description}`,
          inputSchema: t.inputSchema,
        })),
      },
    }
  }

  if (msg.method === 'tools/call') {
    const params = msg.params ?? {}
    const name = typeof params.name === 'string' ? params.name : ''
    const args = (params.arguments && typeof params.arguments === 'object')
      ? (params.arguments as Record<string, unknown>)
      : {}
    const outcome = await invokeOpsTool(runtime, name, args, 'mcp')
    if (!outcome.ok) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: outcome.error }],
        },
      }
    }
    return {
      jsonrpc: '2.0',
      id,
      result: {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ summary: outcome.summary, data: outcome.data }, null, 2),
          },
        ],
      },
    }
  }

  if (msg.method === 'resources/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { resources: MCP_RESOURCES },
    }
  }

  if (msg.method === 'resources/read') {
    const uri = typeof msg.params?.uri === 'string' ? msg.params.uri : ''
    const toolMap: Record<string, string> = {
      'ops://briefing': 'ops_get_briefing',
      'ops://products': 'ops_list_products',
      'ops://audit': 'ops_list_actions',
    }
    const toolName = toolMap[uri]
    if (!toolName) {
      return { jsonrpc: '2.0', id, error: { code: -32602, message: `未知资源 URI：${uri}` } }
    }
    const outcome = await invokeOpsTool(runtime, toolName, {}, 'mcp-resource')
    if (!outcome.ok) {
      return { jsonrpc: '2.0', id, error: { code: -32603, message: outcome.error } }
    }
    return {
      jsonrpc: '2.0',
      id,
      result: {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(outcome.data, null, 2),
          },
        ],
      },
    }
  }

  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `不支持的 MCP 方法：${msg.method}` },
  }
}

export function startMcpStdioServer(workspaceDir?: string): void {
  const runtime = createOpsRuntime({ workspaceDir })
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
  let pending = Promise.resolve()

  rl.on('line', (line) => {
    pending = pending.then(async () => {
      const trimmed = line.trim()
      if (!trimmed) return
      let parsed: JsonRpcRequest
      try {
        parsed = JSON.parse(trimmed) as JsonRpcRequest
      } catch {
        process.stdout.write(`${JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'JSON 解析失败' },
        })}\n`)
        return
      }
      const response = await handleMcpMessage(runtime, parsed)
      if (response) {
        process.stdout.write(`${JSON.stringify(response)}\n`)
      }
    })
  })

  rl.on('close', () => {
    void pending.finally(() => {
      runtime.close()
    })
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const wsIdx = process.argv.indexOf('--workspace')
  const wsDir = wsIdx >= 0 ? process.argv[wsIdx + 1] : undefined
  startMcpStdioServer(wsDir)
}
