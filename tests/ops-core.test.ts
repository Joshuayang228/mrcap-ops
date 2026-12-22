import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runCli } from '../server/cli.js'
import { handleMcpMessage } from '../server/mcp.js'
import {
  createOpsRuntime,
  evaluateVersionDrift,
  invokeOpsTool,
  lintAiFlavor,
  resolveWorkspacePath,
} from '../server/ops-core/index.js'

const tempDirs: string[] = []

function makeTempWorkspace(): { dir: string; siteRoot: string; repoDir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'mrcap-ops-test-'))
  const siteRoot = join(dir, 'site')
  const repoDir = join(dir, 'alpha-repo')
  tempDirs.push(dir)

  mkdirSync(join(siteRoot, 'projects'), { recursive: true })
  mkdirSync(join(siteRoot, 'assets'), { recursive: true })
  mkdirSync(join(repoDir, 'docs'), { recursive: true })

  writeFileSync(join(siteRoot, 'assets', 'ok.png'), 'png')
  writeFileSync(
    join(siteRoot, 'index.html'),
    '<html><body><h3>Alpha App</h3><span>v0.1.0</span><img src="./assets/ok.png"></body></html>\n',
  )
  writeFileSync(
    join(siteRoot, 'projects', 'alpha.html'),
    '<html><body><h1>Alpha App</h1><p>当前版本 v0.1.0</p><img src="../assets/missing.png"></body></html>\n',
  )
  writeFileSync(join(repoDir, 'docs', 'wishlist.md'), '# Wishlist\n')

  writeFileSync(
    join(dir, 'workspace.json'),
    JSON.stringify({
      version: 1,
      name: '测试运营工作区',
      owner: 'tester',
      website: {
        name: 'TestSite',
        baseUrl: 'https://example.com',
        statsApiUrl: 'https://example.com/api/stats',
        siteRoot,
      },
    }),
  )
  writeFileSync(
    join(dir, 'products.json'),
    JSON.stringify({
      version: 1,
      products: [
        {
          id: 'alpha',
          name: 'Alpha App',
          category: 'product',
          status: 'active',
          summary: '测试产品',
          repo: 'tester/alpha',
          localPath: repoDir,
          siteVersion: 'v0.1.0',
          sitePage: 'projects/alpha.html',
          platforms: ['Windows'],
          tags: ['desktop'],
        },
      ],
    }),
  )
  return { dir, siteRoot, repoDir }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('mrcap-ops 全四阶段核心能力、安全审批与 MCP 协议', () => {
  it('拦截工作区路径穿越', () => {
    const { dir } = makeTempWorkspace()
    expect(() => resolveWorkspacePath(dir, '..', 'escape.json')).toThrow()
  })

  it('Phase 1：完成指标同步、版本漂移识别、内容草稿与反馈闭环', async () => {
    const { dir } = makeTempWorkspace()
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url.endsWith('/repos/tester/alpha')) {
        return new Response(JSON.stringify({ stargazers_count: 42, forks_count: 5, open_issues_count: 2 }), { status: 200 })
      }
      if (url.includes('/repos/tester/alpha/releases')) {
        return new Response(
          JSON.stringify([
            {
              tag_name: 'v0.2.0',
              published_at: '2026-12-20T10:00:00Z',
              draft: false,
              prerelease: false,
              assets: [{ download_count: 120 }, { download_count: 35 }],
            },
          ]),
          { status: 200 },
        )
      }
      if (url === 'https://example.com/api/stats') {
        return new Response(
          JSON.stringify({ today_uv: 18, today_pv: 56, total_uv: 900, total_pv: 2400 }),
          { status: 200 },
        )
      }
      return new Response('not found', { status: 404 })
    }

    const runtime = createOpsRuntime({ workspaceDir: dir, collectOptions: { fetchImpl: mockFetch } })
    try {
      const syncRes = await invokeOpsTool(runtime, 'ops_sync_metrics', {}, 'test')
      expect(syncRes.ok).toBe(true)

      const draftRes = await invokeOpsTool(
        runtime,
        'ops_save_content_draft',
        { productId: 'alpha', channel: 'jike', title: 'Alpha v0.2.0 上线', body: '实测内容' },
        'test',
      )
      expect(draftRes.ok).toBe(true)

      const fbRes = await invokeOpsTool(
        runtime,
        'ops_add_feedback',
        { productId: 'alpha', source: 'wechat', category: 'idea', title: '支持深色主题', body: '希望有深色' },
        'test',
      )
      expect(fbRes.ok).toBe(true)

      const briefRes = await invokeOpsTool(runtime, 'ops_get_briefing', {}, 'test')
      expect(briefRes.ok).toBe(true)
      if (!briefRes.ok) return
      const data = briefRes.data as {
        summary: {
          totalStars: number
          totalDownloads: number
          driftCount: number
          draftCount: number
          openFeedbackCount: number
          siteTodayUv: number
        }
      }
      expect(data.summary.totalStars).toBe(42)
      expect(data.summary.totalDownloads).toBe(155)
      expect(data.summary.driftCount).toBe(1)
      expect(data.summary.draftCount).toBe(1)
      expect(data.summary.openFeedbackCount).toBe(1)
      expect(data.summary.siteTodayUv).toBe(18)
    } finally {
      runtime.close()
    }
  })

  it('Phase 2：巡检官网断图并走 Dry-run 提案审批同步版本号', async () => {
    const { dir, siteRoot } = makeTempWorkspace()
    const runtime = createOpsRuntime({ workspaceDir: dir })
    try {
      const auditRes = await invokeOpsTool(runtime, 'ops_audit_site', {}, 'test')
      expect(auditRes.ok).toBe(true)
      if (!auditRes.ok) return
      const report = auditRes.data as { errorCount: number; issues: Array<{ code: string }> }
      expect(report.errorCount).toBe(1)
      expect(report.issues[0]?.code).toBe('BROKEN_ASSET')

      const propRes = await invokeOpsTool(
        runtime,
        'ops_propose_site_sync',
        { productId: 'alpha', targetVersion: 'v0.2.0' },
        'test',
      )
      expect(propRes.ok).toBe(true)
      if (!propRes.ok) return
      const prop = propRes.data as { id: string; changes: unknown[] }
      expect(prop.changes.length).toBe(3)
      // 审批前原文件未被修改
      expect(readFileSync(join(siteRoot, 'projects', 'alpha.html'), 'utf8')).toContain('v0.1.0')

      const stale = await invokeOpsTool(runtime, 'ops_propose_site_sync', { productId: 'alpha', targetVersion: 'v0.3.0' }, 'test')
      if (!stale.ok) throw Error(stale.error)
      const denied = await invokeOpsTool(runtime, 'ops_decide_proposal', { proposalId: prop.id, decision: 'approve' }, 'mcp')
      expect(denied.ok).toBe(false)
      const approveRes = await invokeOpsTool(
        runtime,
        'ops_decide_proposal',
        { proposalId: prop.id, decision: 'approve' },
        'web-approval',
      )
      expect(approveRes.ok).toBe(true)
      const conflict = await invokeOpsTool(runtime, 'ops_decide_proposal', {
        proposalId: (stale.data as { id: string }).id, decision: 'approve',
      }, 'web-approval')
      expect(conflict).toMatchObject({ ok: false, error: expect.stringContaining('过期') })

      const retry = await invokeOpsTool(runtime, 'ops_propose_site_sync', { productId: 'alpha', targetVersion: 'v0.3.0' }, 'test')
      if (!retry.ok) throw Error(retry.error)
      const update = runtime.db.updateProposalStatus.bind(runtime.db)
      const spy = vi.spyOn(runtime.db, 'updateProposalStatus').mockImplementation((id, status, error) => {
        if (status === 'executed') throw Error('fixture commit failed')
        return update(id, status, error)
      })
      const failed = await invokeOpsTool(runtime, 'ops_decide_proposal', {
        proposalId: (retry.data as { id: string }).id, decision: 'approve',
      }, 'web-approval')
      spy.mockRestore()
      expect(failed).toMatchObject({ ok: false, error: 'fixture commit failed' })
      expect(readFileSync(join(siteRoot, 'projects', 'alpha.html'), 'utf8')).toContain('v0.2.0')
      expect(readFileSync(join(siteRoot, 'index.html'), 'utf8')).toContain('v0.2.0')
    } finally {
      runtime.close()
    }
  })

  it('Phase 3：确定性去 AI 味文案体检与状态流转', async () => {
    const dirty = lintAiFlavor('这不仅是一个工具，更是深度赋能个人开发的生态闭环，值得关注的是体验非常丝滑。')
    expect(dirty.passed).toBe(false)
    expect(dirty.hits.length).toBeGreaterThanOrEqual(3)

    const clean = lintAiFlavor('挂在托盘里看 Antigravity 和 Codex 剩余额度，Codex 支持一键切号。')
    expect(clean.passed).toBe(true)
    expect(clean.score).toBe(100)

    const { dir } = makeTempWorkspace()
    const runtime = createOpsRuntime({ workspaceDir: dir })
    try {
      const saved = await invokeOpsTool(
        runtime,
        'ops_save_content_draft',
        { productId: 'alpha', channel: 'v2ex', title: '开源了个小工具', body: '源码在 GitHub。' },
        'test',
      )
      expect(saved.ok).toBe(true)
      if (!saved.ok) return
      const id = (saved.data as { id: string }).id
      const upd = await invokeOpsTool(
        runtime,
        'ops_update_content_status',
        { id, status: 'published', publishUrl: 'https://v2ex.com/t/1' },
        'test',
      )
      expect(upd.ok).toBe(true)
    } finally {
      runtime.close()
    }
  })

  it('Phase 4：拉取 GitHub Issues、生成 wishlist 审批提案并产出每日简报', async () => {
    const { dir, repoDir } = makeTempWorkspace()
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url.includes('/repos/tester/alpha/issues')) {
        return new Response(
          JSON.stringify([
            { number: 7, title: '希望支持快捷键', body: '全局呼出更顺手', html_url: 'https://github.com/tester/alpha/issues/7', labels: [{ name: 'enhancement' }] },
            { number: 8, title: 'PR 应被过滤', body: '', pull_request: {} },
          ]),
          { status: 200 },
        )
      }
      return new Response('not found', { status: 404 })
    }
    const runtime = createOpsRuntime({ workspaceDir: dir, collectOptions: { fetchImpl: mockFetch } })
    try {
      const syncIssues = await invokeOpsTool(runtime, 'ops_sync_github_issues', {}, 'test')
      expect(syncIssues.ok).toBe(true)
      if (!syncIssues.ok) return
      expect((syncIssues.data as { syncedCount: number }).syncedCount).toBe(1)

      const propRes = await invokeOpsTool(
        runtime,
        'ops_propose_wishlist_route',
        { feedbackId: 'gh_issue_alpha_7' },
        'test',
      )
      expect(propRes.ok).toBe(true)
      if (!propRes.ok) return
      const propId = (propRes.data as { id: string }).id

      const approve = await invokeOpsTool(
        runtime,
        'ops_decide_proposal',
        { proposalId: propId, decision: 'approve' },
        'web-approval',
      )
      expect(approve.ok).toBe(true)
      expect(readFileSync(join(repoDir, 'docs', 'wishlist.md'), 'utf8')).toContain('#7 希望支持快捷键')

      const digest = await invokeOpsTool(runtime, 'ops_daily_digest', {}, 'test')
      expect(digest.ok).toBe(true)
      if (!digest.ok) return
      expect((digest.data as { markdown: string }).markdown).toContain('# 运营日报')
    } finally {
      runtime.close()
    }
  })

  it('正确分类四种版本漂移状态', () => {
    const baseProduct = {
      id: 'p1',
      name: 'P1',
      category: 'product' as const,
      status: 'active' as const,
      summary: '',
      repo: 'u/p1',
      localPath: '',
      siteVersion: 'v1.0.0',
      platforms: [],
      sitePage: '',
      tags: [],
    }
    const emptyGit = { available: false, branch: '', latestTag: '', unreleasedCount: 0, unreleasedCommits: [], dirtyCount: 0 }
    const snap = {
      id: 1,
      capturedAt: '',
      day: '2026-12-21',
      productId: 'p1',
      repo: 'u/p1',
      stars: 0,
      forks: 0,
      openIssues: 0,
      latestReleaseTag: 'v1.1.0',
      latestReleaseAt: '',
      totalDownloads: 0,
      releaseCount: 1,
      fetchError: '',
    }
    expect(evaluateVersionDrift(baseProduct, snap, emptyGit).state).toBe('site_outdated')
    expect(evaluateVersionDrift({ ...baseProduct, siteVersion: 'v1.1.0' }, snap, { ...emptyGit, available: true, unreleasedCount: 3 }).state).toBe('unreleased_commits')
    expect(evaluateVersionDrift({ ...baseProduct, siteVersion: 'v1.1.0' }, snap, emptyGit).state).toBe('synced')
    expect(evaluateVersionDrift({ ...baseProduct, siteVersion: '' }, null, emptyGit).state).toBe('no_release')
  })

  it('MCP Server 暴露全部 23 项统一工具并支持 CLI 零 UI 调用', async () => {
    const { dir } = makeTempWorkspace()
    const runtime = createOpsRuntime({ workspaceDir: dir })
    try {
      const listed = await handleMcpMessage(runtime, { jsonrpc: '2.0', id: 2, method: 'tools/list' })
      const tools = (listed?.result as { tools: Array<{ name: string }> }).tools
      expect(tools.length).toBe(23)
      expect(tools.some(t => t.name === 'ops_platform_health')).toBe(true)
      const health = await invokeOpsTool(runtime, 'ops_platform_health', {}, 'cli')
      expect(health).toMatchObject({ ok: true, data: { rows: [], invalidPolicy: false } })
      expect(tools.some((t) => t.name === 'ops_propose_site_sync')).toBe(true)
      expect(tools.some((t) => t.name === 'ops_generate_content')).toBe(true)
      expect(tools.some((t) => t.name === 'ops_propose_wishlist_route')).toBe(true)

      const readRes = await handleMcpMessage(runtime, {
        jsonrpc: '2.0',
        id: 4,
        method: 'resources/read',
        params: { uri: 'ops://briefing' },
      })
      const contents = (readRes?.result as { contents: Array<{ text: string }> }).contents
      expect(contents[0]?.text).toContain('测试运营工作区')
    } finally {
      runtime.close()
    }

    const code = await runCli(['digest', '--workspace', dir, '--json'])
    expect(code).toBe(0)
  })
})
