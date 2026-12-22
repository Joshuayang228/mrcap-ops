import { z } from 'zod'

export const ProductCategorySchema = z.enum(['product', 'platform', 'site'])
export type ProductCategory = z.infer<typeof ProductCategorySchema>

export const ProductStatusSchema = z.enum(['active', 'incubating', 'archived'])
export type ProductStatus = z.infer<typeof ProductStatusSchema>

export const ProductItemSchema = z.object({
  id: z.string().min(1).regex(/^[a-z0-9-]+$/),
  name: z.string().min(1),
  category: ProductCategorySchema.default('product'),
  status: ProductStatusSchema.default('active'),
  summary: z.string().default(''),
  repo: z.string().default(''),
  localPath: z.string().optional().default(''),
  siteVersion: z.string().optional().default(''),
  platforms: z.array(z.string()).default([]),
  sitePage: z.string().optional().default(''),
  tags: z.array(z.string()).default([]),
})
export type ProductItem = z.infer<typeof ProductItemSchema>

export const ProductsRegistrySchema = z.object({
  version: z.literal(1).default(1),
  products: z.array(ProductItemSchema).default([]),
})
export type ProductsRegistry = z.infer<typeof ProductsRegistrySchema>

export const WorkspaceConfigSchema = z.object({
  version: z.literal(1).default(1),
  name: z.string().min(1).default('mrcap-ops 工作区'),
  owner: z.string().default(''),
  website: z.object({
    name: z.string().default(''),
    baseUrl: z.string().default(''),
    statsApiUrl: z.string().default(''),
    siteRoot: z.string().default(''),
  }).default({ name: '', baseUrl: '', statsApiUrl: '', siteRoot: '' }),
  channels: z.array(z.string()).default([
    'github-release',
    'wechat-moments',
    'xiaohongshu',
    'wechat-mp',
    'jike',
    'v2ex',
    'x',
  ]),
  styleGuidePaths: z.array(z.string()).default([]),
})
export type WorkspaceConfig = z.infer<typeof WorkspaceConfigSchema>

export interface ProductMetricSnapshot {
  id: number
  capturedAt: string
  day: string
  productId: string
  repo: string
  stars: number
  forks: number
  openIssues: number
  latestReleaseTag: string
  latestReleaseAt: string
  totalDownloads: number
  releaseCount: number
  fetchError: string
}

export interface SiteMetricSnapshot {
  id: number
  capturedAt: string
  day: string
  todayUv: number
  todayPv: number
  totalUv: number
  totalPv: number
  fetchError: string
}

export interface LocalGitStatus {
  available: boolean
  branch: string
  head?: string
  latestTag: string
  unreleasedCount: number
  unreleasedCommits: string[]
  dirtyCount: number
}

export type DriftState = 'synced' | 'site_outdated' | 'unreleased_commits' | 'no_release'

export interface VersionDriftItem {
  productId: string
  productName: string
  repo: string
  siteVersion: string
  latestReleaseTag: string
  latestReleaseAt: string
  unreleasedCount: number
  dirtyCount: number
  state: DriftState
  note: string
}

export type ToolAccessLevel = 'read' | 'write_local' | 'write_external'

export interface OpsToolDescriptor {
  name: string
  title: string
  description: string
  access: ToolAccessLevel
  inputSchema: Record<string, unknown>
}

export interface OpsAuditRecord {
  id: number
  createdAt: string
  actor: string
  toolName: string
  access: ToolAccessLevel
  status: 'executed' | 'pending_approval' | 'rejected' | 'failed'
  summary: string
  argsJson: string
  error: string
}

export const ContentStatusSchema = z.enum(['draft', 'approved', 'published'])
export type ContentStatus = z.infer<typeof ContentStatusSchema>

export interface ContentItem {
  id: string
  createdAt: string
  updatedAt: string
  productId: string
  channel: string
  title: string
  body: string
  status: ContentStatus
  publishUrl: string
}

export const FeedbackCategorySchema = z.enum(['bug', 'idea', 'praise', 'question'])
export type FeedbackCategory = z.infer<typeof FeedbackCategorySchema>

export const FeedbackStatusSchema = z.enum(['new', 'triaged', 'routed', 'archived'])
export type FeedbackStatus = z.infer<typeof FeedbackStatusSchema>

export interface FeedbackItem {
  id: string
  createdAt: string
  updatedAt: string
  productId: string
  source: string
  category: FeedbackCategory
  title: string
  body: string
  status: FeedbackStatus
  externalUrl: string
}

export interface OpsAlert {
  level: 'warning' | 'info'
  code: string
  productId?: string
  message: string
}

export type ProposalStatus = 'applying' | 'pending' | 'executed' | 'rejected' | 'failed'
export type ProposalKind = 'site_version_sync' | 'wishlist_append'

export interface ProposalFileChange {
  filePath: string
  label: string
  createOnly?: boolean
  before: string
  after: string
  diff: string
}

export interface OpsProposal {
  id: string
  createdAt: string
  updatedAt: string
  kind: ProposalKind
  actor: string
  productId: string
  title: string
  summary: string
  changes: ProposalFileChange[]
  status: ProposalStatus
  executedAt: string
  error: string
}

export interface SiteAuditIssue {
  level: 'error' | 'warning'
  page: string
  code: string
  message: string
}

export interface SiteAuditReport {
  checkedAt: string
  siteRoot: string
  pagesChecked: number
  assetsChecked: number
  errorCount: number
  warningCount: number
  issues: SiteAuditIssue[]
}

export interface AiFlavorHit {
  phrase: string
  reason: string
}

export interface ContentLintResult {
  score: number
  passed: boolean
  hits: AiFlavorHit[]
}

export interface CopilotToolTrace {
  toolName: string
  ok: boolean
  summary: string
}

export interface CopilotAskResponse {
  reply: string
  traces: CopilotToolTrace[]
  createdProposalIds: string[]
}

export interface PlatformHealth {
  rows: Array<{ project: string; dependency: string; current: string; target: string; state: string; regression: string; missing: string[] }>
  unreadable: string[]
  outsideNode: Array<{ project: string; scope: string }>
  invalidPolicy: boolean
  behind: number
  gaps: number
  failed: number
  unverified: number
}

export interface OpsBriefing {
  health: PlatformHealth
  generatedAt: string
  workspace: {
    name: string
    owner: string
    dir: string
    isExample: boolean
    websiteName: string
    websiteUrl: string
  }
  summary: {
    productCount: number
    platformCount: number
    totalStars: number
    totalDownloads: number
    openIssues: number
    driftCount: number
    pendingProposalCount: number
    draftCount: number
    openFeedbackCount: number
    siteTodayUv: number
    siteTodayPv: number
    siteTotalUv: number
    siteTotalPv: number
    lastSyncAt: string
  }
  siteTrend: SiteMetricSnapshot[]
  products: Array<{
    product: ProductItem
    metrics: ProductMetricSnapshot | null
    drift: VersionDriftItem
  }>
  alerts: OpsAlert[]
  recentActions: OpsAuditRecord[]
}
