import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chatJson } from 'mrcap-llm'
import { z } from 'zod'
import { FeedbackCategorySchema, type FeedbackItem, type OpsProposal } from '../../shared/ops-types.js'
import { loadLLMConfig } from '../llm-config.js'
import { observeUsage } from '../usage-ledger.js'
import { buildCompactDiff } from './release-ops.js'
import type { OpsRuntime } from './tools.js'
import { readProductsRegistry } from './workspace.js'

interface GithubIssueItem {
  number?: number
  title?: string
  body?: string | null
  html_url?: string
  pull_request?: unknown
  labels?: Array<{ name?: string }>
}

/**
 * 从已登记的 GitHub 仓库拉取最新 Open Issues（自动过滤 PR，按固定 ID 去重写入 feedback_items）。
 */
export async function syncGithubIssues(
  runtime: OpsRuntime,
  productId?: string,
): Promise<{ syncedCount: number; errors: string[] }> {
  const registry = await readProductsRegistry(runtime.workspaceDir)
  const targets = productId
    ? registry.products.filter((p) => p.id === productId)
    : registry.products.filter((p) => p.repo.includes('/'))

  const fetchImpl = runtime.collectOptions?.fetchImpl ?? fetch
  const token = (runtime.collectOptions?.githubToken ?? process.env.GITHUB_TOKEN ?? '').trim()
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'mrcap-ops/0.1',
  }
  if (token) headers.Authorization = `Bearer ${token}`

  let syncedCount = 0
  const errors: string[] = []

  for (const product of targets) {
    if (!product.repo.includes('/')) continue
    try {
      const res = await fetchImpl(`https://api.github.com/repos/${product.repo}/issues?state=open&per_page=15`, {
        headers,
      })
      if (!res.ok) {
        errors.push(`${product.name}: HTTP ${res.status}`)
        continue
      }
      const list = (await res.json()) as GithubIssueItem[]
      for (const issue of list) {
        if (!issue || issue.pull_request || !issue.number) continue
        const labelNames = (issue.labels ?? []).map((l) => String(l.name ?? '').toLowerCase())
        const category = labelNames.some((n) => n.includes('bug'))
          ? 'bug'
          : labelNames.some((n) => n.includes('question'))
            ? 'question'
            : 'idea'
        runtime.db.addFeedbackItem({
          id: `gh_issue_${product.id}_${issue.number}`,
          productId: product.id,
          source: 'github',
          category,
          title: `#${issue.number} ${issue.title ?? ''}`.trim(),
          body: String(issue.body ?? '').slice(0, 1200) || '(无正文)',
          status: 'new',
          externalUrl: String(issue.html_url ?? ''),
        })
        syncedCount += 1
      }
    } catch (err) {
      errors.push(`${product.name}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  return { syncedCount, errors }
}

const TriageSchema = z.object({
  category: FeedbackCategorySchema,
  cleanTitle: z.string().min(1),
  summary: z.string().min(1),
  suggestedReply: z.string().min(1),
})

/**
 * 调用 `mrcap-llm` 对单条原始反馈做自动归类、提炼标题与回复建议。
 */
export async function triageFeedbackWithAi(
  runtime: OpsRuntime,
  feedbackId: string,
): Promise<{ item: FeedbackItem; summary: string; suggestedReply: string }> {
  const item = runtime.db.getFeedbackItem(feedbackId)
  if (!item) throw new Error(`未找到反馈：${feedbackId}`)

  const config = await loadLLMConfig(runtime.workspaceDir)
  const result = await chatJson({
    config,
    schema: TriageSchema,
    messages: [
      {
        role: 'system',
        content: '你是独立开发者的产品运营助手。请把用户碎片反馈归类为 bug / idea / praise / question，提炼一句清晰标题、一句摘要，并给出一句真诚简短的回复草稿。严格返回 JSON。',
      },
      {
        role: 'user',
        content: `关联产品：${item.productId}\n来源：${item.source}\n原标题：${item.title}\n原文：\n${item.body}`,
      },
    ],
    caller: 'ops-feedback-triage',
    onUsage: observeUsage(runtime.workspaceDir),
  })

  const updated = runtime.db.updateFeedbackItem(item.id, {
    category: result.category,
    title: result.cleanTitle,
    status: 'triaged',
  })
  if (!updated) throw new Error('更新反馈失败')

  return {
    item: updated,
    summary: result.summary,
    suggestedReply: result.suggestedReply,
  }
}

/**
 * 生成「将反馈追加写入目标仓库 docs/wishlist.md」的 Dry-run 变更提案（须人工审批后才会修改目标仓库文件）。
 */
export async function proposeWishlistRoute(
  runtime: OpsRuntime,
  input: { feedbackId: string; actor: string },
): Promise<OpsProposal> {
  const item = runtime.db.getFeedbackItem(input.feedbackId)
  if (!item) throw new Error(`未找到反馈：${input.feedbackId}`)

  const registry = await readProductsRegistry(runtime.workspaceDir)
  const product = registry.products.find((p) => p.id === item.productId)
  if (!product) throw new Error(`未找到关联产品：${item.productId}`)
  if (!product.localPath.trim() || !existsSync(product.localPath.trim())) {
    throw new Error(`${product.name} 未配置有效的本地仓库路径 localPath，无法生成 wishlist 提案`)
  }

  const wishlistPath = resolve(product.localPath.trim(), 'docs', 'wishlist.md')
  const createOnly = !existsSync(wishlistPath)
  const before = !createOnly
    ? await readFile(wishlistPath, 'utf8')
    : `# Wishlist — ${product.name}\n\n`
  const day = new Date().toISOString().slice(0, 10)
  const entry = `- [ ] **[${item.category}]** ${item.title}（来源：${item.source}，${day}${item.externalUrl ? `，${item.externalUrl}` : ''}）\n`
  const separator = before.endsWith('\n') ? '' : '\n'
  const after = `${before}${separator}${entry}`

  const proposal = runtime.db.createProposal({
    kind: 'wishlist_append',
    actor: input.actor,
    productId: product.id,
    title: `归档反馈至 ${product.name}/docs/wishlist.md`,
    summary: `追加条目：${item.title}`,
    changes: [
      {
        filePath: wishlistPath,
        label: `${product.id}/docs/wishlist.md`,
        createOnly,
        before,
        after,
        diff: buildCompactDiff(`${product.id}/docs/wishlist.md`, before, after),
      },
    ],
  })

  runtime.db.updateFeedbackItem(item.id, { status: 'routed' })
  return proposal
}
