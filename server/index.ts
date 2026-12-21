import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import express, { type Request, type Response } from 'express'
import { classifyLLMError, listModels, maskSecret, testConnection } from 'mrcap-llm'
import { z } from 'zod'
import { AppDataSchema, AppSettingsSchema } from '../shared/types.js'
import {
  readAppData,
  readRawSettings,
  writeAppData,
  writeRawSettings,
} from './json-store.js'
import { resolveLLMConfig } from './llm-config.js'
import { createOpsRuntime, invokeOpsTool, listToolDescriptors, runOpsCopilot, type OpsRuntime } from './ops-core/index.js'
import { readUsage, summarizeUsage } from './usage-ledger.js'

export interface CreateAppOptions {
  workspaceDir?: string
  runtime?: OpsRuntime
}

export function createApp(options?: CreateAppOptions | string) {
  const opts: CreateAppOptions = typeof options === 'string' ? { workspaceDir: options } : (options ?? {})
  const runtime = opts.runtime ?? createOpsRuntime({ workspaceDir: opts.workspaceDir })
  const dataDir = runtime.workspaceDir

  const app = express()
  // 工作台与 API 同源。开发代理需保留 Host，拒绝其他网页发起的本地请求。
  app.use((req, res, next) => {
    const origin = req.get('origin')
    if (origin && origin !== req.protocol + '://' + req.get('host')) {
      res.sendStatus(403)
      return
    }
    next()
  })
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
        hasApiKey: Boolean(resolveLLMConfig(raw).apiKey),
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
        ? (resolveLLMConfig(current).baseUrl === resolveLLMConfig(incoming).baseUrl ? current.llm.apiKey : '')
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
        ? (resolveLLMConfig(current).baseUrl === resolveLLMConfig(incoming).baseUrl ? current.llm.apiKey : '')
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
        ? (resolveLLMConfig(current).baseUrl === resolveLLMConfig(incoming).baseUrl ? current.llm.apiKey : '')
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

  // ==================== Phase 2/3/4 快捷 HTTP 接口（全量复走 invokeOpsTool） ====================
  app.get('/api/ops/audit-site', async (_req: Request, res: Response) => {
    const outcome = await invokeOpsTool(runtime, 'ops_audit_site', {}, 'web')
    if (!outcome.ok) {
      res.status(500).json({ error: outcome.error })
      return
    }
    res.json(outcome.data)
  })

  app.get('/api/ops/proposals', async (_req: Request, res: Response) => {
    const outcome = await invokeOpsTool(runtime, 'ops_list_proposals', { limit: 50 }, 'web')
    if (!outcome.ok) {
      res.status(500).json({ error: outcome.error })
      return
    }
    res.json(outcome.data)
  })

  app.post('/api/ops/proposals/site-sync', async (req: Request, res: Response) => {
    const outcome = await invokeOpsTool(runtime, 'ops_propose_site_sync', req.body ?? {}, 'web')
    if (!outcome.ok) {
      res.status(400).json({ error: outcome.error })
      return
    }
    res.json(outcome)
  })

  app.post('/api/ops/proposals/:id/decide', async (req: Request, res: Response) => {
    const outcome = await invokeOpsTool(
      runtime,
      'ops_decide_proposal',
      { proposalId: String(req.params.id), decision: req.body?.decision },
      'web-approval',
    )
    if (!outcome.ok) {
      res.status(400).json({ error: outcome.error })
      return
    }
    res.json(outcome)
  })

  app.get('/api/ops/content', async (req: Request, res: Response) => {
    const productId = typeof req.query.productId === 'string' && req.query.productId ? req.query.productId : undefined
    const outcome = await invokeOpsTool(runtime, 'ops_list_content_drafts', { productId, limit: 80 }, 'web')
    if (!outcome.ok) {
      res.status(500).json({ error: outcome.error })
      return
    }
    res.json(outcome.data)
  })

  app.post('/api/ops/content/generate', async (req: Request, res: Response) => {
    try {
      const outcome = await invokeOpsTool(runtime, 'ops_generate_content', req.body ?? {}, 'web')
      if (!outcome.ok) {
        res.status(400).json({ error: outcome.error })
        return
      }
      res.json(outcome)
    } catch (err) {
      const classified = classifyLLMError(err)
      res.status(classified.status ?? 400).json({ error: classified.message })
    }
  })

  app.post('/api/ops/content/save', async (req: Request, res: Response) => {
    const outcome = await invokeOpsTool(runtime, 'ops_save_content_draft', req.body ?? {}, 'web')
    if (!outcome.ok) {
      res.status(400).json({ error: outcome.error })
      return
    }
    res.json(outcome)
  })

  app.post('/api/ops/content/:id/status', async (req: Request, res: Response) => {
    const outcome = await invokeOpsTool(
      runtime,
      'ops_update_content_status',
      { id: String(req.params.id), status: req.body?.status, publishUrl: req.body?.publishUrl },
      'web',
    )
    if (!outcome.ok) {
      res.status(400).json({ error: outcome.error })
      return
    }
    res.json(outcome)
  })

  app.post('/api/ops/content/lint', async (req: Request, res: Response) => {
    const outcome = await invokeOpsTool(runtime, 'ops_lint_content', req.body ?? {}, 'web')
    if (!outcome.ok) {
      res.status(400).json({ error: outcome.error })
      return
    }
    res.json(outcome.data)
  })

  app.get('/api/ops/feedback', async (req: Request, res: Response) => {
    const productId = typeof req.query.productId === 'string' && req.query.productId ? req.query.productId : undefined
    const outcome = await invokeOpsTool(runtime, 'ops_list_feedback', { productId, limit: 80 }, 'web')
    if (!outcome.ok) {
      res.status(500).json({ error: outcome.error })
      return
    }
    res.json(outcome.data)
  })

  app.post('/api/ops/feedback', async (req: Request, res: Response) => {
    const outcome = await invokeOpsTool(runtime, 'ops_add_feedback', req.body ?? {}, 'web')
    if (!outcome.ok) {
      res.status(400).json({ error: outcome.error })
      return
    }
    res.json(outcome)
  })

  app.post('/api/ops/feedback/sync-github', async (req: Request, res: Response) => {
    const outcome = await invokeOpsTool(runtime, 'ops_sync_github_issues', req.body ?? {}, 'web')
    if (!outcome.ok) {
      res.status(400).json({ error: outcome.error })
      return
    }
    res.json(outcome)
  })

  app.post('/api/ops/feedback/:id/triage', async (req: Request, res: Response) => {
    const outcome = await invokeOpsTool(runtime, 'ops_triage_feedback', { feedbackId: String(req.params.id) }, 'web')
    if (!outcome.ok) {
      res.status(400).json({ error: outcome.error })
      return
    }
    res.json(outcome)
  })

  app.post('/api/ops/feedback/:id/propose-wishlist', async (req: Request, res: Response) => {
    const outcome = await invokeOpsTool(runtime, 'ops_propose_wishlist_route', { feedbackId: String(req.params.id) }, 'web')
    if (!outcome.ok) {
      res.status(400).json({ error: outcome.error })
      return
    }
    res.json(outcome)
  })

  app.get('/api/ops/digest', async (_req: Request, res: Response) => {
    const outcome = await invokeOpsTool(runtime, 'ops_daily_digest', {}, 'web')
    if (!outcome.ok) {
      res.status(500).json({ error: outcome.error })
      return
    }
    res.json(outcome.data)
  })

  // ==================== AI 运营副驾（真 Tool-Calling Loop，可自主调全套运营工具） ====================
  app.post('/api/ops/ask', async (req: Request, res: Response) => {
    try {
      const { prompt } = z.object({ prompt: z.string().min(1).max(4000) }).parse(req.body)
      const result = await runOpsCopilot(runtime, prompt)
      res.json(result)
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
