import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import cors from 'cors'
import express, { type Request, type Response } from 'express'
import { chatComplete, classifyLLMError, listModels, maskSecret, testConnection } from 'mrcap-llm'
import { z } from 'zod'
import { AppDataSchema, AppSettingsSchema } from '../shared/types.js'
import {
  readAppData,
  readRawSettings,
  writeAppData,
  writeRawSettings,
} from './json-store.js'
import { loadLLMConfig, resolveLLMConfig } from './llm-config.js'
import { createOpsRuntime, invokeOpsTool, listToolDescriptors, type OpsRuntime } from './ops-core/index.js'
import { observeUsage, readUsage, summarizeUsage } from './usage-ledger.js'

export interface CreateAppOptions {
  workspaceDir?: string
  runtime?: OpsRuntime
}

export function createApp(options?: CreateAppOptions | string) {
  const opts: CreateAppOptions = typeof options === 'string' ? { workspaceDir: options } : (options ?? {})
  const runtime = opts.runtime ?? createOpsRuntime({ workspaceDir: opts.workspaceDir })
  const dataDir = runtime.workspaceDir

  const app = express()
  app.use(cors())
  app.use(express.json({ limit: '4mb' }))

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      workspace: runtime.workspaceDir,
      isExample: runtime.isExample,
    })
  })

  // ==================== 用量账本与模型设置（沿用 mrcap-kit 规范） ====================
  app.get('/api/usage/records', async (_req: Request, res: Response) => {
    try {
      res.set('Cache-Control', 'no-store').json(await readUsage(dataDir))
    } catch {
      res.status(500).json({ error: '用量读取失败，请检查本地账本' })
    }
  })

  app.get('/api/usage/summary', async (_req: Request, res: Response) => {
    try {
      res.json(await summarizeUsage(dataDir))
    } catch {
      res.status(500).json({ error: '读取用量失败' })
    }
  })

  app.get('/api/settings', async (_req: Request, res: Response) => {
    try {
      const raw = await readRawSettings(dataDir)
      res.json({
        settings: {
          ...raw,
          llm: { ...raw.llm, apiKey: maskSecret(raw.llm.apiKey) },
        },
        hasApiKey: Boolean(raw.llm.apiKey || process.env.LLM_API_KEY),
      })
    } catch {
      res.status(500).json({ error: '读取配置失败' })
    }
  })

  app.put('/api/settings', async (req: Request, res: Response) => {
    try {
      const incoming = AppSettingsSchema.parse(req.body)
      const current = await readRawSettings(dataDir)
      const apiKey = incoming.llm.apiKey.includes('••••')
        ? current.llm.apiKey
        : incoming.llm.apiKey.trim()
      await writeRawSettings({ llm: { ...incoming.llm, apiKey } }, dataDir)
      res.json({ ok: true })
    } catch {
      res.status(400).json({ error: '配置格式无效，请检查后重试' })
    }
  })

  app.post('/api/settings/test-llm', async (req: Request, res: Response) => {
    try {
      const incoming = AppSettingsSchema.parse(req.body)
      const current = await readRawSettings(dataDir)
      const apiKey = incoming.llm.apiKey.includes('••••')
        ? current.llm.apiKey
        : incoming.llm.apiKey.trim()
      const config = resolveLLMConfig({ llm: { ...incoming.llm, apiKey } })
      const result = await testConnection(config)
      res.status(result.ok ? 200 : 400).json(result)
    } catch {
      res.status(400).json({ ok: false, error: '测试参数无效' })
    }
  })

  app.post('/api/settings/models', async (req: Request, res: Response) => {
    try {
      const incoming = AppSettingsSchema.parse(req.body)
      const current = await readRawSettings(dataDir)
      const apiKey = incoming.llm.apiKey.includes('••••')
        ? current.llm.apiKey
        : incoming.llm.apiKey.trim()
      const config = resolveLLMConfig({ llm: { ...incoming.llm, apiKey } })
      const result = await listModels(config)
      res.status(result.ok ? 200 : 400).json(result)
    } catch {
      res.status(400).json({ ok: false, error: '拉取模型参数无效' })
    }
  })

  app.get('/api/data', async (_req: Request, res: Response) => {
    try {
      res.json(await readAppData(dataDir))
    } catch {
      res.status(500).json({ error: '读取本地数据失败，请检查文件' })
    }
  })

  app.put('/api/data', async (req: Request, res: Response) => {
    const parsed = AppDataSchema.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: '备份格式或版本无效' })
      return
    }
    try {
      res.json(await writeAppData(parsed.data, dataDir))
    } catch {
      res.status(500).json({ error: '写入本地数据失败' })
    }
  })

  // ==================== 运营中台核心 API（与 MCP / CLI 共享 ops-core） ====================
  app.get('/api/ops/briefing', async (_req: Request, res: Response) => {
    const outcome = await invokeOpsTool(runtime, 'ops_get_briefing', {}, 'web')
    if (!outcome.ok) {
      res.status(500).json({ error: outcome.error })
      return
    }
    res.set('Cache-Control', 'no-store').json(outcome.data)
  })

  app.post('/api/ops/sync', async (req: Request, res: Response) => {
    const productId = typeof req.body?.productId === 'string' && req.body.productId.trim()
      ? req.body.productId.trim()
      : undefined
    const outcome = await invokeOpsTool(runtime, 'ops_sync_metrics', productId ? { productId } : {}, 'web')
    if (!outcome.ok) {
      res.status(400).json({ error: outcome.error })
      return
    }
    res.json({ ok: true, summary: outcome.summary, data: outcome.data })
  })

  app.get('/api/ops/tools', (_req: Request, res: Response) => {
    res.json({
      tools: listToolDescriptors(),
      mcpConfig: {
        command: 'npm',
        args: ['run', '--silent', 'mcp'],
        cwd: process.cwd(),
        env: { MRCAP_OPS_WORKSPACE: runtime.workspaceDir },
      },
    })
  })

  app.post('/api/ops/tools/:name', async (req: Request, res: Response) => {
    const toolName = String(req.params.name ?? '')
    const args = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>
    const outcome = await invokeOpsTool(runtime, toolName, args, 'web-playground')
    if (!outcome.ok) {
      res.status(400).json({ ok: false, error: outcome.error })
      return
    }
    res.json(outcome)
  })

  app.get('/api/ops/products/:id', async (req: Request, res: Response) => {
    const outcome = await invokeOpsTool(runtime, 'ops_inspect_product', { productId: String(req.params.id) }, 'web')
    if (!outcome.ok) {
      res.status(404).json({ error: outcome.error })
      return
    }
    res.json(outcome.data)
  })

  app.get('/api/ops/actions', async (req: Request, res: Response) => {
    const limit = Number(req.query.limit ?? 30)
    const outcome = await invokeOpsTool(runtime, 'ops_list_actions', { limit: Number.isFinite(limit) ? limit : 30 }, 'web')
    if (!outcome.ok) {
      res.status(500).json({ error: outcome.error })
      return
    }
    res.json(outcome.data)
  })

  // ==================== AI 运营副驾（实时注入全盘运营简报，经 mrcap-llm 调用） ====================
  app.post('/api/ops/ask', async (req: Request, res: Response) => {
    try {
      const { prompt } = z.object({ prompt: z.string().min(1).max(4000) }).parse(req.body)
      const briefingRes = await invokeOpsTool(runtime, 'ops_get_briefing', {}, 'web-copilot')
      const config = await loadLLMConfig(dataDir)
      const briefingJson = briefingRes.ok ? JSON.stringify(briefingRes.data) : '{}'
      const reply = await chatComplete({
        config,
        messages: [
          {
            role: 'system',
            content: [
              '你是瓶盖先生个人产品矩阵的 AI 运营副驾。请严格基于下面提供的实时运营简报 JSON 回答问题，不编造不存在的数据。',
              '回复直接说人话、讲重点、不堆空泛套话；需要行动建议时给出具体到项目名的可执行步骤。',
              `实时运营简报：${briefingJson.slice(0, 14000)}`,
            ].join('\n\n'),
          },
          { role: 'user', content: prompt },
        ],
        caller: 'ops-copilot',
        onUsage: observeUsage(dataDir),
      })
      res.json({ reply })
    } catch (err) {
      const classified = classifyLLMError(err)
      res.status(classified.status ?? 400).json({ error: classified.message })
    }
  })

  app.use(express.static(resolve('dist')))
  return app
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT ?? 3080)
  const server = createApp().listen(port, '127.0.0.1', () => {
    const address = server.address()
    if (!address || typeof address === 'string') return
    console.log(`[mrcap-ops] server listening on http://127.0.0.1:${address.port}`)
  })
}
