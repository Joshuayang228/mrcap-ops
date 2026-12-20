import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runCli } from '../server/cli.js'
import { handleMcpMessage } from '../server/mcp.js'
import {
  createOpsRuntime,
  evaluateVersionDrift,
  invokeOpsTool,
  resolveWorkspacePath,
} from '../server/ops-core/index.js'

const tempDirs: string[] = []

function makeTempWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mrcap-ops-test-'))
  tempDirs.push(dir)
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
        siteRoot: '',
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
          siteVersion: 'v0.1.0',
          platforms: ['Windows'],
          tags: ['desktop'],
        },
      ],
    }),
  )
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('mrcap-ops 核心内核、采集器与 MCP 协议', () => {
  it('拦截工作区路径穿越', () => {
    const dir = makeTempWorkspace()
    expect(() => resolveWorkspacePath(dir, '..', 'escape.json')).toThrow()
  })

  it('完成指标同步、版本漂移识别、内容草稿与反馈闭环', async () => {
    const dir = makeTempWorkspace()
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

      const actions = runtime.db.listActions(10)
      expect(actions.length).toBeGreaterThanOrEqual(4)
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

  it('MCP Server 完整支持 initialize / tools / resources 协议', async () => {
    const dir = makeTempWorkspace()
    const runtime = createOpsRuntime({ workspaceDir: dir })
    try {
      const init = await handleMcpMessage(runtime, { jsonrpc: '2.0', id: 1, method: 'initialize' })
      expect(init?.result).toBeTruthy()

      const listed = await handleMcpMessage(runtime, { jsonrpc: '2.0', id: 2, method: 'tools/list' })
      const tools = (listed?.result as { tools: Array<{ name: string }> }).tools
      expect(tools.some((t) => t.name === 'ops_get_briefing')).toBe(true)

      const called = await handleMcpMessage(runtime, {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'ops_list_products', arguments: {} },
      })
      expect((called?.result as { isError?: boolean }).isError).toBeUndefined()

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
  })

  it('CLI 支持 --workspace 与 --json 零 UI 输出', async () => {
    const dir = makeTempWorkspace()
    const code = await runCli(['products', '--workspace', dir, '--json'])
    expect(code).toBe(0)
  })
})
