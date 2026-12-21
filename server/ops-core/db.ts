import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type {
  ContentItem,
  ContentStatus,
  FeedbackCategory,
  FeedbackItem,
  FeedbackStatus,
  OpsAuditRecord,
  OpsProposal,
  ProductMetricSnapshot,
  ProposalFileChange,
  ProposalKind,
  ProposalStatus,
  SiteMetricSnapshot,
  ToolAccessLevel,
} from '../../shared/ops-types.js'
import { resolveWorkspacePath } from './workspace.js'

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS product_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  captured_at TEXT NOT NULL,
  day TEXT NOT NULL,
  product_id TEXT NOT NULL,
  repo TEXT NOT NULL,
  stars INTEGER NOT NULL DEFAULT 0,
  forks INTEGER NOT NULL DEFAULT 0,
  open_issues INTEGER NOT NULL DEFAULT 0,
  latest_release_tag TEXT NOT NULL DEFAULT '',
  latest_release_at TEXT NOT NULL DEFAULT '',
  total_downloads INTEGER NOT NULL DEFAULT 0,
  release_count INTEGER NOT NULL DEFAULT 0,
  fetch_error TEXT NOT NULL DEFAULT '',
  raw_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_prod_snap_pid_time ON product_snapshots(product_id, captured_at DESC);
CREATE INDEX IF NOT EXISTS idx_prod_snap_day ON product_snapshots(day);

CREATE TABLE IF NOT EXISTS site_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  captured_at TEXT NOT NULL,
  day TEXT NOT NULL,
  today_uv INTEGER NOT NULL DEFAULT 0,
  today_pv INTEGER NOT NULL DEFAULT 0,
  total_uv INTEGER NOT NULL DEFAULT 0,
  total_pv INTEGER NOT NULL DEFAULT 0,
  fetch_error TEXT NOT NULL DEFAULT '',
  raw_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_site_snap_day ON site_snapshots(day DESC, captured_at DESC);

CREATE TABLE IF NOT EXISTS ops_actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  actor TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  access TEXT NOT NULL,
  status TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  args_json TEXT NOT NULL DEFAULT '{}',
  error TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_ops_actions_time ON ops_actions(id DESC);

CREATE TABLE IF NOT EXISTS content_items (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  product_id TEXT NOT NULL,
  channel TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  publish_url TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_content_updated ON content_items(updated_at DESC);

CREATE TABLE IF NOT EXISTS feedback_items (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  product_id TEXT NOT NULL,
  source TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'idea',
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new',
  external_url TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_feedback_updated ON feedback_items(updated_at DESC);

CREATE TABLE IF NOT EXISTS ops_proposals (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  kind TEXT NOT NULL,
  actor TEXT NOT NULL,
  product_id TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  changes_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  executed_at TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_proposals_status_time ON ops_proposals(status, updated_at DESC);
`

function toCstDay(iso: string): string {
  const date = new Date(iso)
  const shifted = new Date(date.getTime() + 8 * 60 * 60 * 1000)
  return shifted.toISOString().slice(0, 10)
}

/**
 * 运营中台本地 SQLite WAL 存储。
 *
 * 背景：指标趋势、内容草稿、用户反馈与 AI 工具审计日志需要结构化检索与并发安全读写，纯 JSON 难以支撑按日聚合。
 * 设计意图：采用 Node 22 原生 `node:sqlite` + WAL 模式，零 C++ 编译依赖且天然支持多入口（Web 服务 / MCP / CLI）安全并发访问。
 * 关键约束：所有 SQL 均采用参数化绑定；数据库文件必须位于工作区沙箱内（`ops.db`）。
 */
export class OpsDatabase {
  private readonly db: DatabaseSync
  readonly dbPath: string

  constructor(workspaceDir: string) {
    this.dbPath = resolveWorkspacePath(workspaceDir, 'ops.db')
    mkdirSync(dirname(this.dbPath), { recursive: true })
    this.db = new DatabaseSync(this.dbPath)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;')
    this.db.exec(SCHEMA_SQL)
  }

  close(): void {
    this.db.close()
  }

  recordProductSnapshot(input: Omit<ProductMetricSnapshot, 'id' | 'day'> & { rawJson?: string }): ProductMetricSnapshot {
    const day = toCstDay(input.capturedAt)
    const stmt = this.db.prepare(`
      INSERT INTO product_snapshots (
        captured_at, day, product_id, repo, stars, forks, open_issues,
        latest_release_tag, latest_release_at, total_downloads, release_count, fetch_error, raw_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    const res = stmt.run(
      input.capturedAt,
      day,
      input.productId,
      input.repo,
      input.stars,
      input.forks,
      input.openIssues,
      input.latestReleaseTag,
      input.latestReleaseAt,
      input.totalDownloads,
      input.releaseCount,
      input.fetchError,
      input.rawJson ?? '{}',
    )
    return {
      id: Number(res.lastInsertRowid),
      day,
      capturedAt: input.capturedAt,
      productId: input.productId,
      repo: input.repo,
      stars: input.stars,
      forks: input.forks,
      openIssues: input.openIssues,
      latestReleaseTag: input.latestReleaseTag,
      latestReleaseAt: input.latestReleaseAt,
      totalDownloads: input.totalDownloads,
      releaseCount: input.releaseCount,
      fetchError: input.fetchError,
    }
  }

  getLatestProductSnapshots(): Map<string, ProductMetricSnapshot> {
    const rows = this.db.prepare(`
      SELECT ps.*
      FROM product_snapshots ps
      INNER JOIN (
        SELECT product_id, MAX(id) AS max_id
        FROM product_snapshots
        GROUP BY product_id
      ) latest ON ps.id = latest.max_id
    `).all() as Record<string, unknown>[]

    const map = new Map<string, ProductMetricSnapshot>()
    for (const row of rows) {
      const snap = mapProductSnapshot(row)
      map.set(snap.productId, snap)
    }
    return map
  }

  getProductSnapshotHistory(productId: string, limit = 14): ProductMetricSnapshot[] {
    const rows = this.db.prepare(`
      SELECT * FROM product_snapshots
      WHERE product_id = ?
      ORDER BY id DESC
      LIMIT ?
    `).all(productId, limit) as Record<string, unknown>[]
    return rows.map(mapProductSnapshot)
  }

  recordSiteSnapshot(input: Omit<SiteMetricSnapshot, 'id' | 'day'> & { rawJson?: string }): SiteMetricSnapshot {
    const day = toCstDay(input.capturedAt)
    const stmt = this.db.prepare(`
      INSERT INTO site_snapshots (
        captured_at, day, today_uv, today_pv, total_uv, total_pv, fetch_error, raw_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `)
    const res = stmt.run(
      input.capturedAt,
      day,
      input.todayUv,
      input.todayPv,
      input.totalUv,
      input.totalPv,
      input.fetchError,
      input.rawJson ?? '{}',
    )
    return {
      id: Number(res.lastInsertRowid),
      day,
      capturedAt: input.capturedAt,
      todayUv: input.todayUv,
      todayPv: input.todayPv,
      totalUv: input.totalUv,
      totalPv: input.totalPv,
      fetchError: input.fetchError,
    }
  }

  getLatestSiteSnapshot(): SiteMetricSnapshot | null {
    const row = this.db.prepare(`
      SELECT * FROM site_snapshots ORDER BY id DESC LIMIT 1
    `).get() as Record<string, unknown> | undefined
    return row ? mapSiteSnapshot(row) : null
  }

  getSiteTrend(days = 14): SiteMetricSnapshot[] {
    const rows = this.db.prepare(`
      SELECT ss.*
      FROM site_snapshots ss
      INNER JOIN (
        SELECT day, MAX(id) AS max_id
        FROM site_snapshots
        GROUP BY day
      ) latest ON ss.id = latest.max_id
      ORDER BY ss.day DESC
      LIMIT ?
    `).all(days) as Record<string, unknown>[]
    return rows.map(mapSiteSnapshot).reverse()
  }

  recordAction(input: {
    actor: string
    toolName: string
    access: ToolAccessLevel
    status: OpsAuditRecord['status']
    summary: string
    argsJson?: string
    error?: string
  }): OpsAuditRecord {
    const createdAt = new Date().toISOString()
    const res = this.db.prepare(`
      INSERT INTO ops_actions (created_at, actor, tool_name, access, status, summary, args_json, error)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      createdAt,
      input.actor,
      input.toolName,
      input.access,
      input.status,
      input.summary,
      input.argsJson ?? '{}',
      input.error ?? '',
    )
    return {
      id: Number(res.lastInsertRowid),
      createdAt,
      actor: input.actor,
      toolName: input.toolName,
      access: input.access,
      status: input.status,
      summary: input.summary,
      argsJson: input.argsJson ?? '{}',
      error: input.error ?? '',
    }
  }

  listActions(limit = 30): OpsAuditRecord[] {
    const rows = this.db.prepare(`
      SELECT * FROM ops_actions ORDER BY id DESC LIMIT ?
    `).all(limit) as Record<string, unknown>[]
    return rows.map((r) => ({
      id: Number(r.id),
      createdAt: String(r.created_at),
      actor: String(r.actor),
      toolName: String(r.tool_name),
      access: String(r.access) as ToolAccessLevel,
      status: String(r.status) as OpsAuditRecord['status'],
      summary: String(r.summary),
      argsJson: String(r.args_json),
      error: String(r.error),
    }))
  }

  upsertContentItem(input: {
    id?: string
    productId: string
    channel: string
    title: string
    body: string
    status?: ContentStatus
    publishUrl?: string
  }): ContentItem {
    const now = new Date().toISOString()
    const id = input.id?.trim() || `cnt_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`
    const existing = this.db.prepare('SELECT created_at FROM content_items WHERE id = ?').get(id) as { created_at: string } | undefined
    const createdAt = existing?.created_at ?? now
    const status: ContentStatus = input.status ?? 'draft'
    const publishUrl = input.publishUrl ?? ''
    this.db.prepare(`
      INSERT INTO content_items (id, created_at, updated_at, product_id, channel, title, body, status, publish_url)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        updated_at = excluded.updated_at,
        product_id = excluded.product_id,
        channel = excluded.channel,
        title = excluded.title,
        body = excluded.body,
        status = excluded.status,
        publish_url = excluded.publish_url
    `).run(id, createdAt, now, input.productId, input.channel, input.title, input.body, status, publishUrl)
    return {
      id,
      createdAt,
      updatedAt: now,
      productId: input.productId,
      channel: input.channel,
      title: input.title,
      body: input.body,
      status,
      publishUrl,
    }
  }

  listContentItems(filters?: { productId?: string; channel?: string; status?: ContentStatus; limit?: number }): ContentItem[] {
    const clauses: string[] = []
    const params: (string | number)[] = []
    if (filters?.productId) {
      clauses.push('product_id = ?')
      params.push(filters.productId)
    }
    if (filters?.channel) {
      clauses.push('channel = ?')
      params.push(filters.channel)
    }
    if (filters?.status) {
      clauses.push('status = ?')
      params.push(filters.status)
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    params.push(filters?.limit ?? 50)
    const rows = this.db.prepare(`SELECT * FROM content_items ${where} ORDER BY updated_at DESC LIMIT ?`).all(...params) as Record<string, unknown>[]
    return rows.map((r) => ({
      id: String(r.id),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
      productId: String(r.product_id),
      channel: String(r.channel),
      title: String(r.title),
      body: String(r.body),
      status: String(r.status) as ContentStatus,
      publishUrl: String(r.publish_url),
    }))
  }

  addFeedbackItem(input: {
    id?: string
    productId: string
    source: string
    category?: FeedbackCategory
    title: string
    body: string
    status?: FeedbackStatus
    externalUrl?: string
  }): FeedbackItem {
    const now = new Date().toISOString()
    const id = input.id?.trim() || `fb_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`
    const category: FeedbackCategory = input.category ?? 'idea'
    const status: FeedbackStatus = input.status ?? 'new'
    const externalUrl = input.externalUrl ?? ''
    this.db.prepare(`
      INSERT INTO feedback_items (id, created_at, updated_at, product_id, source, category, title, body, status, external_url)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        updated_at = excluded.updated_at,
        product_id = excluded.product_id,
        source = excluded.source,
        category = excluded.category,
        title = excluded.title,
        body = excluded.body,
        status = excluded.status,
        external_url = excluded.external_url
    `).run(id, now, now, input.productId, input.source, category, input.title, input.body, status, externalUrl)
    return {
      id,
      createdAt: now,
      updatedAt: now,
      productId: input.productId,
      source: input.source,
      category,
      title: input.title,
      body: input.body,
      status,
      externalUrl,
    }
  }

  listFeedbackItems(filters?: { productId?: string; status?: FeedbackStatus; category?: FeedbackCategory; limit?: number }): FeedbackItem[] {
    const clauses: string[] = []
    const params: (string | number)[] = []
    if (filters?.productId) {
      clauses.push('product_id = ?')
      params.push(filters.productId)
    }
    if (filters?.status) {
      clauses.push('status = ?')
      params.push(filters.status)
    }
    if (filters?.category) {
      clauses.push('category = ?')
      params.push(filters.category)
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    params.push(filters?.limit ?? 50)
    const rows = this.db.prepare(`SELECT * FROM feedback_items ${where} ORDER BY updated_at DESC LIMIT ?`).all(...params) as Record<string, unknown>[]
    return rows.map((r) => ({
      id: String(r.id),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
      productId: String(r.product_id),
      source: String(r.source),
      category: String(r.category) as FeedbackCategory,
      title: String(r.title),
      body: String(r.body),
      status: String(r.status) as FeedbackStatus,
      externalUrl: String(r.external_url),
    }))
  }

  countOpenContentDrafts(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM content_items WHERE status != 'published'").get() as { n: number }
    return Number(row?.n ?? 0)
  }

  countOpenFeedback(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM feedback_items WHERE status IN ('new', 'triaged')").get() as { n: number }
    return Number(row?.n ?? 0)
  }

  countPendingProposals(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM ops_proposals WHERE status = 'pending'").get() as { n: number }
    return Number(row?.n ?? 0)
  }

  createProposal(input: {
    kind: ProposalKind
    actor: string
    productId: string
    title: string
    summary: string
    changes: ProposalFileChange[]
  }): OpsProposal {
    const now = new Date().toISOString()
    const id = `prop_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`
    this.db.prepare(`
      INSERT INTO ops_proposals (
        id, created_at, updated_at, kind, actor, product_id, title, summary, changes_json, status, executed_at, error
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', '', '')
    `).run(id, now, now, input.kind, input.actor, input.productId, input.title, input.summary, JSON.stringify(input.changes))
    return {
      id,
      createdAt: now,
      updatedAt: now,
      kind: input.kind,
      actor: input.actor,
      productId: input.productId,
      title: input.title,
      summary: input.summary,
      changes: input.changes,
      status: 'pending',
      executedAt: '',
      error: '',
    }
  }

  getProposal(id: string): OpsProposal | null {
    const row = this.db.prepare('SELECT * FROM ops_proposals WHERE id = ?').get(id) as Record<string, unknown> | undefined
    return row ? mapProposal(row) : null
  }

  listProposals(filters?: { status?: ProposalStatus; limit?: number }): OpsProposal[] {
    const clauses: string[] = []
    const params: (string | number)[] = []
    if (filters?.status) {
      clauses.push('status = ?')
      params.push(filters.status)
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    params.push(filters?.limit ?? 40)
    const rows = this.db.prepare(`SELECT * FROM ops_proposals ${where} ORDER BY updated_at DESC LIMIT ?`).all(...params) as Record<string, unknown>[]
    return rows.map(mapProposal)
  }

  updateProposalStatus(id: string, status: ProposalStatus, error = ''): OpsProposal | null {
    const now = new Date().toISOString()
    const executedAt = status === 'executed' ? now : ''
    const expected = status === 'executed' || status === 'failed' ? 'applying' : 'pending'
    const changed = this.db.prepare(`
      UPDATE ops_proposals
      SET status = ?, updated_at = ?, executed_at = CASE WHEN ? != '' THEN ? ELSE executed_at END, error = ?
      WHERE id = ? AND status = ?
    `).run(status, now, executedAt, executedAt, error, id, expected)
    if (!changed.changes) return null
    return this.getProposal(id)
  }

  updateContentStatus(id: string, status: ContentStatus, publishUrl?: string): ContentItem | null {
    const now = new Date().toISOString()
    const existing = this.db.prepare('SELECT * FROM content_items WHERE id = ?').get(id) as Record<string, unknown> | undefined
    if (!existing) return null
    const nextUrl = publishUrl !== undefined ? publishUrl : String(existing.publish_url)
    this.db.prepare('UPDATE content_items SET status = ?, publish_url = ?, updated_at = ? WHERE id = ?').run(status, nextUrl, now, id)
    return {
      id: String(existing.id),
      createdAt: String(existing.created_at),
      updatedAt: now,
      productId: String(existing.product_id),
      channel: String(existing.channel),
      title: String(existing.title),
      body: String(existing.body),
      status,
      publishUrl: nextUrl,
    }
  }

  getFeedbackItem(id: string): FeedbackItem | null {
    const r = this.db.prepare('SELECT * FROM feedback_items WHERE id = ?').get(id) as Record<string, unknown> | undefined
    if (!r) return null
    return {
      id: String(r.id),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
      productId: String(r.product_id),
      source: String(r.source),
      category: String(r.category) as FeedbackCategory,
      title: String(r.title),
      body: String(r.body),
      status: String(r.status) as FeedbackStatus,
      externalUrl: String(r.external_url),
    }
  }

  updateFeedbackItem(
    id: string,
    patch: { productId?: string; category?: FeedbackCategory; status?: FeedbackStatus; title?: string; body?: string },
  ): FeedbackItem | null {
    const current = this.getFeedbackItem(id)
    if (!current) return null
    const now = new Date().toISOString()
    const next: FeedbackItem = {
      ...current,
      productId: patch.productId ?? current.productId,
      category: patch.category ?? current.category,
      status: patch.status ?? current.status,
      title: patch.title ?? current.title,
      body: patch.body ?? current.body,
      updatedAt: now,
    }
    this.db.prepare(`
      UPDATE feedback_items
      SET updated_at = ?, product_id = ?, category = ?, status = ?, title = ?, body = ?
      WHERE id = ?
    `).run(now, next.productId, next.category, next.status, next.title, next.body, id)
    return next
  }
}

function mapProposal(r: Record<string, unknown>): OpsProposal {
  let changes: ProposalFileChange[] = []
  try {
    changes = JSON.parse(String(r.changes_json)) as ProposalFileChange[]
  } catch {
    changes = []
  }
  return {
    id: String(r.id),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    kind: String(r.kind) as ProposalKind,
    actor: String(r.actor),
    productId: String(r.product_id),
    title: String(r.title),
    summary: String(r.summary),
    changes,
    status: String(r.status) as ProposalStatus,
    executedAt: String(r.executed_at),
    error: String(r.error),
  }
}

function mapProductSnapshot(r: Record<string, unknown>): ProductMetricSnapshot {
  return {
    id: Number(r.id),
    capturedAt: String(r.captured_at),
    day: String(r.day),
    productId: String(r.product_id),
    repo: String(r.repo),
    stars: Number(r.stars),
    forks: Number(r.forks),
    openIssues: Number(r.open_issues),
    latestReleaseTag: String(r.latest_release_tag),
    latestReleaseAt: String(r.latest_release_at),
    totalDownloads: Number(r.total_downloads),
    releaseCount: Number(r.release_count),
    fetchError: String(r.fetch_error),
  }
}

function mapSiteSnapshot(r: Record<string, unknown>): SiteMetricSnapshot {
  return {
    id: Number(r.id),
    capturedAt: String(r.captured_at),
    day: String(r.day),
    todayUv: Number(r.today_uv),
    todayPv: Number(r.today_pv),
    totalUv: Number(r.total_uv),
    totalPv: Number(r.total_pv),
    fetchError: String(r.fetch_error),
  }
}
