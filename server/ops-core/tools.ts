import { checkHealth } from './platform-health.js'
import { z } from 'zod'
import {
  ContentStatusSchema,
  FeedbackCategorySchema,
  FeedbackStatusSchema,
  ProductItemSchema,
  type OpsAlert,
  type OpsBriefing,
  type OpsToolDescriptor,
  type ToolAccessLevel,
} from '../../shared/ops-types.js'
import {
  collectGithubProductMetrics,
  collectSiteMetrics,
  evaluateVersionDrift,
  inspectLocalRepoGit,
  type CollectOptions,
} from './collectors.js'
import { generateChannelDrafts, lintAiFlavor } from './content-ops.js'
import { OpsDatabase } from './db.js'
import { proposeWishlistRoute, syncGithubIssues, triageFeedbackWithAi } from './feedback-ops.js'
import { auditWebsiteHealth, decideProposal, proposeSiteVersionSync } from './release-ops.js'
import {
  loadWorkspaceEnv,
  readProductsRegistry,
  readWorkspaceConfig,
  resolveWorkspaceDir,
  upsertProductInRegistry,
} from './workspace.js'

export interface OpsRuntime {
  workspaceDir: string
  isExample: boolean
  db: OpsDatabase
  collectOptions?: CollectOptions
  close(): void
}

export function createOpsRuntime(options?: { workspaceDir?: string; collectOptions?: CollectOptions }): OpsRuntime {
  const { dir, isExample } = resolveWorkspaceDir(options?.workspaceDir)
  loadWorkspaceEnv(dir)
  const db = new OpsDatabase(dir)
  return {
    workspaceDir: dir,
    isExample,
    db,
    collectOptions: options?.collectOptions,
    close() {
      db.close()
    },
  }
}

export interface OpsToolDefinition {
  name: string
  title: string
  description: string
  access: ToolAccessLevel
  inputSchema: Record<string, unknown>
  execute(runtime: OpsRuntime, rawArgs: Record<string, unknown>): Promise<{ summary: string; data: unknown }>
}

async function buildBriefing(runtime: OpsRuntime): Promise<OpsBriefing> {
  const [workspace, registry] = await Promise.all([
    readWorkspaceConfig(runtime.workspaceDir),
    readProductsRegistry(runtime.workspaceDir),
  ])
  const latestMap = runtime.db.getLatestProductSnapshots()
  const latestSite = runtime.db.getLatestSiteSnapshot()
  const siteTrend = runtime.db.getSiteTrend(14)

  const products = await Promise.all(
    registry.products.map(async (product) => {
      const metrics = latestMap.get(product.id) ?? null
      const localGit = await inspectLocalRepoGit(product.localPath)
      const drift = evaluateVersionDrift(product, metrics, localGit)
      return { product, metrics, drift, localGit }
    }),
  )

  const health = await checkHealth(runtime.workspaceDir, products.map(({ product, metrics, localGit }) => ({
    product, tag: localGit.latestTag, release: metrics?.latestReleaseTag ?? '',
    head: localGit.head ?? '', dirty: localGit.dirtyCount > 0,
  })))
  let totalStars = 0
  let totalDownloads = 0
  let openIssues = 0
  let driftCount = 0
  let lastSyncAt = latestSite?.capturedAt ?? ''
  const alerts: OpsAlert[] = []

  let rateLimitedCount = 0
  for (const entry of products) {
    if (entry.metrics) {
      totalStars += entry.metrics.stars
      totalDownloads += entry.metrics.totalDownloads
      openIssues += entry.metrics.openIssues
      if (!lastSyncAt || entry.metrics.capturedAt > lastSyncAt) {
        lastSyncAt = entry.metrics.capturedAt
      }
      if (entry.metrics.fetchError) {
        if (entry.metrics.fetchError.includes('速率上限')) {
          rateLimitedCount += 1
        } else {
          alerts.push({
            level: 'warning',
            code: 'COLLECT_ERROR',
            productId: entry.product.id,
            message: `${entry.product.name}：${entry.metrics.fetchError}`,
          })
        }
      }
    }
    if (entry.drift.state === 'site_outdated') {
      driftCount += 1
      alerts.push({
        level: 'warning',
        code: 'SITE_VERSION_DRIFT',
        productId: entry.product.id,
        message: `${entry.product.name}：${entry.drift.note}`,
      })
    } else if (entry.drift.state === 'unreleased_commits' && entry.drift.unreleasedCount >= 5) {
      alerts.push({
        level: 'info',
        code: 'UNRELEASED_COMMITS',
        productId: entry.product.id,
        message: `${entry.product.name}：${entry.drift.note}`,
      })
    }
  }

  if (health.unreadable.length) alerts.unshift({ level: 'warning', code: 'MANIFEST_UNREADABLE',
    message: '未读取到项目清单 · ' + health.unreadable.join('、') })
  if (health.behind || health.failed || health.gaps || health.invalidPolicy) {
    alerts.unshift({ level: 'warning', code: 'PLATFORM_HEALTH',
      message: `中台依赖落后 ${health.behind} 项，接入缺口 ${health.gaps} 项，回归失败 ${health.failed} 项。${health.invalidPolicy ? '请检查健康规则文件。' : ''}` })
  }
  if (rateLimitedCount > 0) {
    alerts.unshift({
      level: 'warning',
      code: 'GITHUB_RATE_LIMIT',
      message: `${rateLimitedCount} 个仓库触发 GitHub 匿名速率上限，在工作区 .env 配置只读 GITHUB_TOKEN 后点「同步数据」即可拉取完整 Stars 与下载量。`,
    })
  }

  if (!lastSyncAt) {
    alerts.push({
      level: 'info',
      code: 'NEVER_SYNCED',
      message: '尚未执行过指标同步，点击「同步数据」或调用 ops_sync_metrics 拉取全线最新数据。',
    })
  }

  return {
    generatedAt: new Date().toISOString(),
    workspace: {
      name: workspace.name,
      owner: workspace.owner,
      dir: runtime.workspaceDir,
      isExample: runtime.isExample,
      websiteName: workspace.website.name,
      websiteUrl: workspace.website.baseUrl,
    },
    summary: {
      productCount: registry.products.filter((p) => p.category === 'product').length,
      platformCount: registry.products.filter((p) => p.category === 'platform').length,
      totalStars,
      totalDownloads,
      openIssues,
      driftCount,
      pendingProposalCount: runtime.db.countPendingProposals(),
      draftCount: runtime.db.countOpenContentDrafts(),
      openFeedbackCount: runtime.db.countOpenFeedback(),
      siteTodayUv: latestSite?.todayUv ?? 0,
      siteTodayPv: latestSite?.todayPv ?? 0,
      siteTotalUv: latestSite?.totalUv ?? 0,
      siteTotalPv: latestSite?.totalPv ?? 0,
      lastSyncAt,
    },
    siteTrend,
    health,
    products: products.map(({ product, metrics, drift }) => ({ product, metrics, drift })),
    alerts,
    recentActions: runtime.db.listActions(15),
  }
}

/**
 * 运营中台单一工具注册表（Web API / MCP Server / CLI / 内置 AI 副驾四端完全同源）。
 *
 * 背景：若各入口分别写业务逻辑，极易造成「网页能做 AI 做不了」或状态漂移。
 * 设计意图：所有运营读写原语统一在此声明 Schema、权限等级与执行器，并经 `invokeOpsTool` 自动写入审计日志。
 * 关键约束：对外暴露的工具输入必须经 Zod 校验；错误不得向上泄露敏感凭据。
 */
export const OPS_TOOLS: readonly OpsToolDefinition[] = [
  {
    name: 'ops_get_briefing',
    title: '获取全盘运营简报',
    description: '返回整个产品矩阵的实时运营全景：官网 UV/PV 与趋势、全仓库 Stars/下载量/Issues、版本漂移状态、告警与近期操作日志。',
    access: 'read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async execute(runtime) {
      const briefing = await buildBriefing(runtime)
      return {
        summary: `已生成运营简报（${briefing.products.length} 个项目，Stars ${briefing.summary.totalStars}，下载 ${briefing.summary.totalDownloads}）`,
        data: briefing,
      }
    },
  },
  {
    name: 'ops_list_products',
    title: '列出全部产品与中台包',
    description: '读取工作区 products.json 清单，并附带各项目最新一次采集指标。',
    access: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', enum: ['product', 'platform', 'site'], description: '可选：按类型筛选' },
      },
      additionalProperties: false,
    },
    async execute(runtime, rawArgs) {
      const { category } = z.object({ category: z.enum(['product', 'platform', 'site']).optional() }).parse(rawArgs)
      const registry = await readProductsRegistry(runtime.workspaceDir)
      const latestMap = runtime.db.getLatestProductSnapshots()
      const list = registry.products
        .filter((p) => (!category ? true : p.category === category))
        .map((product) => ({ product, metrics: latestMap.get(product.id) ?? null }))
      return {
        summary: `返回 ${list.length} 个已登记项目`,
        data: { count: list.length, items: list },
      }
    },
  },
  {
    name: 'ops_sync_metrics',
    title: '同步 GitHub 与官网指标',
    description: '实时采集已登记仓库的 GitHub Stars / Forks / Issues / Releases 下载量，以及官网 UV/PV，落盘到 ops.db。',
    access: 'write_local',
    inputSchema: {
      type: 'object',
      properties: {
        productId: { type: 'string', description: '可选：仅同步指定 productId；留空则同步全部项目与官网' },
      },
      additionalProperties: false,
    },
    async execute(runtime, rawArgs) {
      const { productId } = z.object({ productId: z.string().optional() }).parse(rawArgs)
      const [workspace, registry] = await Promise.all([
        readWorkspaceConfig(runtime.workspaceDir),
        readProductsRegistry(runtime.workspaceDir),
      ])
      const targets = productId
        ? registry.products.filter((p) => p.id === productId)
        : registry.products
      if (productId && targets.length === 0) {
        throw new Error(`未找到产品：${productId}`)
      }

      const productSnapshots = []
      for (const product of targets) {
        const collected = await collectGithubProductMetrics(product, runtime.collectOptions)
        productSnapshots.push(runtime.db.recordProductSnapshot(collected))
      }

      const siteSnapshot = !productId && workspace.website.statsApiUrl
        ? runtime.db.recordSiteSnapshot(await collectSiteMetrics(workspace, runtime.collectOptions))
        : null

      const okCount = productSnapshots.filter((s) => !s.fetchError).length
      return {
        summary: `同步完成：${okCount}/${productSnapshots.length} 个仓库成功${siteSnapshot && !siteSnapshot.fetchError ? `，官网今日 UV ${siteSnapshot.todayUv}` : ''}`,
        data: { productSnapshots, siteSnapshot },
      }
    },
  },
  {
    name: 'ops_platform_health',
    title: '检查中台接入健康度',
    description: '核对已登记项目的中台依赖版本、接入缺口与当前提交的回归证据。仅读取本地文件和已有快照。',
    access: 'read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async execute(runtime) {
      const { health } = await buildBriefing(runtime)
      return { summary: `中台依赖 ${health.rows.length} 项，落后 ${health.behind} 项，缺口 ${health.gaps} 项，回归失败 ${health.failed} 项，待验证 ${health.unverified} 项`, data: health }
    },
  },
  {
    name: 'ops_check_drift',
    title: '检查全线版本漂移',
    description: '比对每个产品的官网展示版本、GitHub 最新 Release/Tag 与本地未发版 Git 提交，识别需要更新官网或发版的项目。',
    access: 'read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async execute(runtime) {
      const registry = await readProductsRegistry(runtime.workspaceDir)
      const latestMap = runtime.db.getLatestProductSnapshots()
      const items = await Promise.all(
        registry.products.map(async (product) => {
          const localGit = await inspectLocalRepoGit(product.localPath)
          return evaluateVersionDrift(product, latestMap.get(product.id) ?? null, localGit)
        }),
      )
      const driftCount = items.filter((i) => i.state === 'site_outdated').length
      return {
        summary: `检查 ${items.length} 个项目：${driftCount} 个官网版本落后`,
        data: { driftCount, items },
      }
    },
  },
  {
    name: 'ops_inspect_product',
    title: '深度查看单个产品详情',
    description: '返回指定产品的清单配置、历史指标快照、本地 Git 未发版提交列表、关联内容草稿与用户反馈。',
    access: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        productId: { type: 'string', description: '产品 ID（如 openmigo / quota-board）' },
      },
      required: ['productId'],
      additionalProperties: false,
    },
    async execute(runtime, rawArgs) {
      const { productId } = z.object({ productId: z.string().min(1) }).parse(rawArgs)
      const registry = await readProductsRegistry(runtime.workspaceDir)
      const product = registry.products.find((p) => p.id === productId)
      if (!product) throw new Error(`未找到产品：${productId}`)

      const history = runtime.db.getProductSnapshotHistory(productId, 14)
      const localGit = await inspectLocalRepoGit(product.localPath)
      const drift = evaluateVersionDrift(product, history[0] ?? null, localGit)
      const drafts = runtime.db.listContentItems({ productId, limit: 20 })
      const feedback = runtime.db.listFeedbackItems({ productId, limit: 20 })

      return {
        summary: `已加载 ${product.name} 详情（${history.length} 条快照，${localGit.unreleasedCount} 条未发版提交）`,
        data: { product, drift, localGit, history, drafts, feedback },
      }
    },
  },
  {
    name: 'ops_upsert_product',
    title: '新增或更新产品清单项',
    description: '向工作区 products.json 登记新产品或更新现有产品的版本号、仓库、本地路径等信息。',
    access: 'write_local',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '唯一 slug（小写字母/数字/连字符）' },
        name: { type: 'string', description: '展示名称' },
        category: { type: 'string', enum: ['product', 'platform', 'site'] },
        status: { type: 'string', enum: ['active', 'incubating', 'archived'] },
        summary: { type: 'string' },
        repo: { type: 'string', description: 'GitHub owner/repo' },
        localPath: { type: 'string' },
        siteVersion: { type: 'string' },
        platforms: { type: 'array', items: { type: 'string' } },
        sitePage: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
      },
      required: ['id', 'name'],
      additionalProperties: false,
    },
    async execute(runtime, rawArgs) {
      const parsed = ProductItemSchema.parse(rawArgs)
      const next = await upsertProductInRegistry(runtime.workspaceDir, parsed)
      return {
        summary: `已登记/更新产品 ${parsed.name}（${parsed.id}）`,
        data: { product: parsed, totalProducts: next.products.length },
      }
    },
  },
  {
    name: 'ops_save_content_draft',
    title: '保存多渠道内容草稿',
    description: '将 AI 或人工编写的渠道宣发草稿（朋友圈/小红书/公众号/即刻/V2EX/X/GitHub Release）保存到运营中台数据库。',
    access: 'write_local',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '可选：更新已有草稿时传入 ID' },
        productId: { type: 'string', description: '关联产品 ID' },
        channel: { type: 'string', description: '渠道名，如 wechat-moments / xiaohongshu / jike / github-release' },
        title: { type: 'string', description: '标题或主题' },
        body: { type: 'string', description: '正文内容' },
        status: { type: 'string', enum: ['draft', 'approved', 'published'] },
        publishUrl: { type: 'string', description: '可选：已发布后的回链 URL' },
      },
      required: ['productId', 'channel', 'title', 'body'],
      additionalProperties: false,
    },
    async execute(runtime, rawArgs) {
      const input = z.object({
        id: z.string().optional(),
        productId: z.string().min(1),
        channel: z.string().min(1),
        title: z.string().min(1),
        body: z.string().min(1),
        status: ContentStatusSchema.optional(),
        publishUrl: z.string().optional(),
      }).parse(rawArgs)
      const saved = runtime.db.upsertContentItem(input)
      return {
        summary: `已保存 [${saved.channel}] 草稿：${saved.title}`,
        data: saved,
      }
    },
  },
  {
    name: 'ops_list_content_drafts',
    title: '查询内容草稿列表',
    description: '按产品、渠道或状态筛选已保存的内容草稿与发布记录。',
    access: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        productId: { type: 'string' },
        channel: { type: 'string' },
        status: { type: 'string', enum: ['draft', 'approved', 'published'] },
        limit: { type: 'number' },
      },
      additionalProperties: false,
    },
    async execute(runtime, rawArgs) {
      const filters = z.object({
        productId: z.string().optional(),
        channel: z.string().optional(),
        status: ContentStatusSchema.optional(),
        limit: z.number().int().min(1).max(200).optional(),
      }).parse(rawArgs)
      const items = runtime.db.listContentItems(filters)
      return {
        summary: `查询到 ${items.length} 条内容草稿`,
        data: { count: items.length, items },
      }
    },
  },
  {
    name: 'ops_add_feedback',
    title: '录入用户反馈',
    description: '将微信、邮件、GitHub Issue/Discussion 等来源的用户反馈录入统一反馈归口箱。',
    access: 'write_local',
    inputSchema: {
      type: 'object',
      properties: {
        productId: { type: 'string', description: '关联产品 ID' },
        source: { type: 'string', description: '来源：wechat / github / email / manual' },
        category: { type: 'string', enum: ['bug', 'idea', 'praise', 'question'] },
        title: { type: 'string' },
        body: { type: 'string' },
        status: { type: 'string', enum: ['new', 'triaged', 'routed', 'archived'] },
        externalUrl: { type: 'string' },
      },
      required: ['productId', 'source', 'title', 'body'],
      additionalProperties: false,
    },
    async execute(runtime, rawArgs) {
      const input = z.object({
        productId: z.string().min(1),
        source: z.string().min(1),
        category: FeedbackCategorySchema.optional(),
        title: z.string().min(1),
        body: z.string().min(1),
        status: FeedbackStatusSchema.optional(),
        externalUrl: z.string().optional(),
      }).parse(rawArgs)
      const saved = runtime.db.addFeedbackItem(input)
      return {
        summary: `已录入 [${saved.productId}/${saved.category}] 反馈：${saved.title}`,
        data: saved,
      }
    },
  },
  {
    name: 'ops_list_feedback',
    title: '查询反馈归口箱',
    description: '按产品、分类或处理状态查询用户反馈列表。',
    access: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        productId: { type: 'string' },
        category: { type: 'string', enum: ['bug', 'idea', 'praise', 'question'] },
        status: { type: 'string', enum: ['new', 'triaged', 'routed', 'archived'] },
        limit: { type: 'number' },
      },
      additionalProperties: false,
    },
    async execute(runtime, rawArgs) {
      const filters = z.object({
        productId: z.string().optional(),
        category: FeedbackCategorySchema.optional(),
        status: FeedbackStatusSchema.optional(),
        limit: z.number().int().min(1).max(200).optional(),
      }).parse(rawArgs)
      const items = runtime.db.listFeedbackItems(filters)
      return {
        summary: `查询到 ${items.length} 条反馈`,
        data: { count: items.length, items },
      }
    },
  },
  {
    name: 'ops_list_actions',
    title: '查看 AI 与人工操作审计日志',
    description: '列出近期通过 Web / MCP / CLI 触发的全部运营工具调用记录与结果。',
    access: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number' },
      },
      additionalProperties: false,
    },
    async execute(runtime, rawArgs) {
      const { limit } = z.object({ limit: z.number().int().min(1).max(200).optional() }).parse(rawArgs)
      const items = runtime.db.listActions(limit ?? 30)
      return {
        summary: `返回近期 ${items.length} 条审计记录`,
        data: { count: items.length, items },
      }
    },
  },
  // ==================== Phase 2：发版联动、官网巡检与审批队列 ====================
  {
    name: 'ops_audit_site',
    title: '巡检官网静态资源与链接',
    description: '扫描官网 index.html 及全部产品页引用的图片、样式和本地链接是否存在、有无空 img src，防止上线 404。',
    access: 'read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async execute(runtime) {
      const [workspace, registry] = await Promise.all([
        readWorkspaceConfig(runtime.workspaceDir),
        readProductsRegistry(runtime.workspaceDir),
      ])
      const report = await auditWebsiteHealth(workspace, registry.products)
      return {
        summary: `巡检 ${report.pagesChecked} 个页面、${report.assetsChecked} 处资源：${report.errorCount} 个错误，${report.warningCount} 个提醒`,
        data: report,
      }
    },
  },
  {
    name: 'ops_propose_site_sync',
    title: '生成官网版本同步提案（Dry-run）',
    description: '计算将某产品同步到目标版本所需的 products.json 与官网 HTML 变更 Diff，生成待审批提案（不直接改文件）。',
    access: 'write_external',
    inputSchema: {
      type: 'object',
      properties: {
        productId: { type: 'string', description: '产品 ID' },
        targetVersion: { type: 'string', description: '目标版本号（如 v0.1.7）' },
      },
      required: ['productId', 'targetVersion'],
      additionalProperties: false,
    },
    async execute(runtime, rawArgs) {
      const { productId, targetVersion } = z.object({
        productId: z.string().min(1),
        targetVersion: z.string().min(1),
      }).parse(rawArgs)
      const proposal = await proposeSiteVersionSync(runtime, { productId, targetVersion, actor: 'ops-tool' })
      return {
        summary: `已生成待审批提案 ${proposal.id}：${proposal.title}`,
        data: proposal,
      }
    },
  },
  {
    name: 'ops_list_proposals',
    title: '查看待审批与历史变更提案',
    description: '列出由发版同步或反馈归档生成的 Dry-run Diff 变更提案。',
    access: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['pending', 'executed', 'rejected', 'failed'] },
        limit: { type: 'number' },
      },
      additionalProperties: false,
    },
    async execute(runtime, rawArgs) {
      const filters = z.object({
        status: z.enum(['pending', 'executed', 'rejected', 'failed']).optional(),
        limit: z.number().int().min(1).max(100).optional(),
      }).parse(rawArgs)
      const items = runtime.db.listProposals(filters)
      return {
        summary: `查询到 ${items.length} 条变更提案`,
        data: { count: items.length, items },
      }
    },
  },
  {
    name: 'ops_decide_proposal',
    title: '审批执行或拒绝变更提案',
    description: '对 pending 状态的变更提案执行 approve（原子写入目标文件）或 reject（放弃变更）。',
    access: 'write_external',
    inputSchema: {
      type: 'object',
      properties: {
        proposalId: { type: 'string' },
        decision: { type: 'string', enum: ['approve', 'reject'] },
      },
      required: ['proposalId', 'decision'],
      additionalProperties: false,
    },
    async execute(runtime, rawArgs) {
      const { proposalId, decision } = z.object({
        proposalId: z.string().min(1),
        decision: z.enum(['approve', 'reject']),
      }).parse(rawArgs)
      const result = await decideProposal(runtime, { proposalId, decision, actor: 'human-approval' })
      return {
        summary: decision === 'approve' ? `已批准并执行提案：${result.title}` : `已拒绝提案：${result.title}`,
        data: result,
      }
    },
  },
  // ==================== Phase 3：AI 内容分发工厂 ====================
  {
    name: 'ops_generate_content',
    title: 'AI 批量生成多渠道宣发草稿',
    description: '读取产品信息、近期 Git 提交与工作区写作/去 AI 味规范，经 mrcap-llm 批量生成多平台差异化草稿并入库。',
    access: 'write_local',
    inputSchema: {
      type: 'object',
      properties: {
        productId: { type: 'string', description: '产品 ID' },
        channels: { type: 'array', items: { type: 'string' }, description: '目标渠道列表，如 ["wechat-moments","jike","v2ex"]' },
        topic: { type: 'string', description: '可选：本次宣发重点主题' },
        releaseNotes: { type: 'string', description: '可选：补充更新说明' },
      },
      required: ['productId'],
      additionalProperties: false,
    },
    async execute(runtime, rawArgs) {
      const input = z.object({
        productId: z.string().min(1),
        channels: z.array(z.string().min(1)).optional().default(['wechat-moments', 'jike', 'github-release']),
        topic: z.string().optional(),
        releaseNotes: z.string().optional(),
      }).parse(rawArgs)
      const res = await generateChannelDrafts(runtime, input)
      return {
        summary: `已为 ${input.productId} 生成 ${res.items.length} 份渠道草稿`,
        data: res,
      }
    },
  },
  {
    name: 'ops_lint_content',
    title: '检测文案 AI 味（零模型消耗）',
    description: '使用确定性规则扫描文本中的对称套话与大厂黑话，返回分数和具体命中项。',
    access: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '待检测文案' },
      },
      required: ['text'],
      additionalProperties: false,
    },
    async execute(_runtime, rawArgs) {
      const { text } = z.object({ text: z.string().min(1) }).parse(rawArgs)
      const result = lintAiFlavor(text)
      return {
        summary: result.passed ? `文案体检通过（${result.score} 分，零 AI 腔命中）` : `命中 ${result.hits.length} 处 AI 腔（${result.score} 分）`,
        data: result,
      }
    },
  },
  {
    name: 'ops_update_content_status',
    title: '更新内容草稿状态与发布链接',
    description: '将草稿标记为 approved 或 published，并可回填发布后的文章/动态链接。',
    access: 'write_local',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        status: { type: 'string', enum: ['draft', 'approved', 'published'] },
        publishUrl: { type: 'string' },
      },
      required: ['id', 'status'],
      additionalProperties: false,
    },
    async execute(runtime, rawArgs) {
      const { id, status, publishUrl } = z.object({
        id: z.string().min(1),
        status: ContentStatusSchema,
        publishUrl: z.string().optional(),
      }).parse(rawArgs)
      const updated = runtime.db.updateContentStatus(id, status, publishUrl)
      if (!updated) throw new Error(`未找到草稿：${id}`)
      return {
        summary: `草稿 ${updated.title} 已更新为 ${updated.status}`,
        data: updated,
      }
    },
  },
  // ==================== Phase 4：反馈归口箱与每日简报 ====================
  {
    name: 'ops_sync_github_issues',
    title: '拉取各仓库 GitHub Issues 进反馈箱',
    description: '从已登记产品仓库拉取最新 Open Issues（过滤 PR 并按编号去重）写入统一反馈箱。',
    access: 'write_local',
    inputSchema: {
      type: 'object',
      properties: {
        productId: { type: 'string', description: '可选：仅拉取指定产品' },
      },
      additionalProperties: false,
    },
    async execute(runtime, rawArgs) {
      const { productId } = z.object({ productId: z.string().optional() }).parse(rawArgs)
      const res = await syncGithubIssues(runtime, productId)
      return {
        summary: `已同步 ${res.syncedCount} 条 GitHub Issues${res.errors.length ? `（${res.errors.length} 个仓库异常）` : ''}`,
        data: res,
      }
    },
  },
  {
    name: 'ops_triage_feedback',
    title: 'AI 自动归类单条反馈并给回复建议',
    description: '使用 mrcap-llm 对反馈做分类（bug/idea/praise/question）、提炼清晰标题与回复草稿。',
    access: 'write_local',
    inputSchema: {
      type: 'object',
      properties: {
        feedbackId: { type: 'string' },
      },
      required: ['feedbackId'],
      additionalProperties: false,
    },
    async execute(runtime, rawArgs) {
      const { feedbackId } = z.object({ feedbackId: z.string().min(1) }).parse(rawArgs)
      const res = await triageFeedbackWithAi(runtime, feedbackId)
      return {
        summary: `已归类反馈为 [${res.item.category}]：${res.item.title}`,
        data: res,
      }
    },
  },
  {
    name: 'ops_propose_wishlist_route',
    title: '生成反馈归档至目标仓库 wishlist 提案',
    description: '生成向目标产品本地仓库 docs/wishlist.md 追加条目的 Dry-run 变更提案，须人工审批后才写入。',
    access: 'write_external',
    inputSchema: {
      type: 'object',
      properties: {
        feedbackId: { type: 'string' },
      },
      required: ['feedbackId'],
      additionalProperties: false,
    },
    async execute(runtime, rawArgs) {
      const { feedbackId } = z.object({ feedbackId: z.string().min(1) }).parse(rawArgs)
      const proposal = await proposeWishlistRoute(runtime, { feedbackId, actor: 'ops-tool' })
      return {
        summary: `已生成 wishlist 归档提案 ${proposal.id}：${proposal.title}`,
        data: proposal,
      }
    },
  },
  {
    name: 'ops_daily_digest',
    title: '生成每日运营 Markdown 简报',
    description: '汇总当日官网 UV/PV、全线产品 Stars/下载量、版本漂移、待审批提案、内容草稿与未处理反馈，输出结构化 Markdown 日报。',
    access: 'read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async execute(runtime) {
      const b = await buildBriefing(runtime)
      const day = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)
      const lines = [
        `# 运营日报（${day}）— ${b.workspace.name}`,
        '',
        `- 官网流量：今日 **${b.summary.siteTodayUv} UV / ${b.summary.siteTodayPv} PV**（累计 ${b.summary.siteTotalUv} 人 · ${b.summary.siteTotalPv} 次）`,
        `- 全线仓库：Stars **${b.summary.totalStars}** · 安装包总下载 **${b.summary.totalDownloads}** · 开放 Issues **${b.summary.openIssues}**`,
        `- 待处理事项：版本漂移 **${b.summary.driftCount}** · 待审批提案 **${b.summary.pendingProposalCount}** · 内容草稿 **${b.summary.draftCount}** · 未处理反馈 **${b.summary.openFeedbackCount}**`,
        '',
        '## 中台健康检查',
        ...b.health.outsideNode.map(r => `- ${r.project} · ${r.scope} · 不计入 Node 检查`),
        `- 依赖 ${b.health.rows.length} 项 · 落后 ${b.health.behind} · 接入缺口 ${b.health.gaps} · 回归失败 ${b.health.failed} · 待验证 ${b.health.unverified} · 清单不可读 ${b.health.unreadable.length}`,
        ...b.health.rows.filter(r => r.state !== '对齐' || r.regression !== '通过' || r.missing.length)
          .map(r => `- ${r.project} / ${r.dependency} · ${r.current || '—'} → ${r.target || '—'} · ${r.state} · 回归${r.regression}${r.missing.length ? ' · 缺少 ' + r.missing.join('、') : ''}`),
        '',
        '## 产品状态一览',
        ...b.products.map((p) => `- **${p.product.name}**：官网 ${p.product.siteVersion || '—'} / 最新 ${p.drift.latestReleaseTag || '—'}（${p.drift.note}）`),
      ]
      if (b.alerts.length > 0) {
        lines.push('', '## 重点提醒', ...b.alerts.map((a) => `- [${a.level}] ${a.message}`))
      }
      const markdown = lines.join('\n')
      return {
        summary: `已生成 ${day} 运营日报`,
        data: { day, markdown, summary: b.summary },
      }
    },
  },
]

export function listToolDescriptors(): OpsToolDescriptor[] {
  return OPS_TOOLS.map(({ name, title, description, access, inputSchema }) => ({
    name,
    title,
    description,
    access,
    inputSchema,
  }))
}

export async function invokeOpsTool(
  runtime: OpsRuntime,
  toolName: string,
  args: Record<string, unknown> = {},
  actor = 'system',
): Promise<{ ok: true; summary: string; data: unknown } | { ok: false; error: string }> {
  const tool = OPS_TOOLS.find((t) => t.name === toolName)
  if (!tool) {
    return { ok: false, error: `未知运营工具：${toolName}` }
  }
  const safeArgsJson = JSON.stringify(args ?? {}).slice(0, 2000)
  try {
    if (toolName === 'ops_decide_proposal' && actor !== 'web-approval') {
      throw new Error('请在工作台确认提案')
    }
    const result = await tool.execute(runtime, args ?? {})
    // 纯高频读接口 ops_list_actions 不写自循环日志，其余操作全部留痕
    if (tool.name !== 'ops_list_actions') {
      runtime.db.recordAction({
        actor,
        toolName: tool.name,
        access: tool.access,
        status: 'executed',
        summary: result.summary,
        argsJson: safeArgsJson,
      })
    }
    return { ok: true, summary: result.summary, data: result.data }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    runtime.db.recordAction({
      actor,
      toolName: tool.name,
      access: tool.access,
      status: 'failed',
      summary: `调用失败：${tool.name}`,
      argsJson: safeArgsJson,
      error: message.slice(0, 500),
    })
    return { ok: false, error: message }
  }
}
