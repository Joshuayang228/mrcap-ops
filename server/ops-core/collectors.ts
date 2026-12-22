import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { promisify } from 'node:util'
import type {
  LocalGitStatus,
  ProductItem,
  ProductMetricSnapshot,
  SiteMetricSnapshot,
  VersionDriftItem,
  WorkspaceConfig,
} from '../../shared/ops-types.js'

const execFileAsync = promisify(execFile)

export type FetchLike = typeof fetch

export interface CollectOptions {
  fetchImpl?: FetchLike
  githubToken?: string
  timeoutMs?: number
}

interface GithubRepoResponse {
  stargazers_count?: number
  forks_count?: number
  open_issues_count?: number
}

interface GithubReleaseResponse {
  tag_name?: string
  published_at?: string
  draft?: boolean
  prerelease?: boolean
  assets?: Array<{ download_count?: number }>
}

function normalizeTag(tag: string): string {
  return tag.trim().replace(/^v/i, '')
}

async function fetchJsonWithTimeout<T>(
  url: string,
  headers: Record<string, string>,
  fetchImpl: FetchLike,
  timeoutMs: number,
): Promise<{ ok: true; data: T } | { ok: false; status: number; error: string }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchImpl(url, { headers, signal: controller.signal })
    if (!res.ok) {
      return { ok: false, status: res.status, error: `HTTP ${res.status}` }
    }
    const data = (await res.json()) as T
    return { ok: true, data }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { ok: false, status: 0, error: msg.includes('abort') ? '请求超时' : msg }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 采集单个产品在 GitHub 上的公开运营指标（Stars / Forks / Open Issues / Releases / 安装包下载总量）。
 *
 * 背景：个人矩阵散落在多个 GitHub 仓库，手动逐个翻看下载数和最新 Tag 耗时且容易遗漏。
 * 设计意图：支持通过环境变量注入 `GITHUB_TOKEN` 提升限额，无 Token 时仍可对公开仓库只读采集；
 * 单仓库失败不阻断整体同步，而是将错误脱敏记录到 `fetchError` 供前端与 AI 诊断。
 * 关键约束：仅做只读 GET，不写入任何远端状态；单请求受 `timeoutMs` 保护。
 */
export async function collectGithubProductMetrics(
  product: ProductItem,
  options: CollectOptions = {},
): Promise<Omit<ProductMetricSnapshot, 'id' | 'day'> & { rawJson: string }> {
  const capturedAt = new Date().toISOString()
  const repo = product.repo.trim()
  if (!repo || !repo.includes('/')) {
    return {
      capturedAt,
      productId: product.id,
      repo,
      stars: 0,
      forks: 0,
      openIssues: 0,
      latestReleaseTag: '',
      latestReleaseAt: '',
      totalDownloads: 0,
      releaseCount: 0,
      fetchError: '未配置 GitHub 仓库',
      rawJson: '{}',
    }
  }

  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? 12000
  const token = (options.githubToken ?? process.env.GITHUB_TOKEN ?? '').trim()
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'mrcap-ops/0.1',
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`
  }

  const repoRes = await fetchJsonWithTimeout<GithubRepoResponse>(
    `https://api.github.com/repos/${repo}`,
    headers,
    fetchImpl,
    timeoutMs,
  )
  if (!repoRes.ok) {
    return {
      capturedAt,
      productId: product.id,
      repo,
      stars: 0,
      forks: 0,
      openIssues: 0,
      latestReleaseTag: '',
      latestReleaseAt: '',
      totalDownloads: 0,
      releaseCount: 0,
      fetchError: repoRes.status === 403 ? 'GitHub API 达到速率上限，可在工作区 .env 配置 GITHUB_TOKEN' : `GitHub 采集失败（${repoRes.error}）`,
      rawJson: '{}',
    }
  }

  const relRes = await fetchJsonWithTimeout<GithubReleaseResponse[]>(
    `https://api.github.com/repos/${repo}/releases?per_page=20`,
    headers,
    fetchImpl,
    timeoutMs,
  )

  let latestReleaseTag = ''
  let latestReleaseAt = ''
  let totalDownloads = 0
  let releaseCount = 0
  let releaseErr = ''

  if (relRes.ok && Array.isArray(relRes.data)) {
    const published = relRes.data.filter((r) => r && !r.draft && !r.prerelease)
    releaseCount = published.length
    if (published[0]) {
      latestReleaseTag = String(published[0].tag_name ?? '')
      latestReleaseAt = String(published[0].published_at ?? '')
    }
    for (const rel of published) {
      for (const asset of rel.assets ?? []) {
        totalDownloads += Number(asset.download_count ?? 0)
      }
    }
  } else if (!relRes.ok) {
    releaseErr = `Releases 拉取失败（${relRes.error}）`
  }

  // 如果没有 GitHub Release，回退查询最新 Git Tag（适合纯 npm/GitHub Tag 消费的中台包）
  if (!latestReleaseTag) {
    const tagsRes = await fetchJsonWithTimeout<Array<{ name?: string }>>(
      `https://api.github.com/repos/${repo}/tags?per_page=5`,
      headers,
      fetchImpl,
      timeoutMs,
    )
    if (tagsRes.ok && Array.isArray(tagsRes.data) && tagsRes.data[0]?.name) {
      latestReleaseTag = String(tagsRes.data[0].name)
    }
  }

  return {
    capturedAt,
    productId: product.id,
    repo,
    stars: Number(repoRes.data.stargazers_count ?? 0),
    forks: Number(repoRes.data.forks_count ?? 0),
    openIssues: Number(repoRes.data.open_issues_count ?? 0),
    latestReleaseTag,
    latestReleaseAt,
    totalDownloads,
    releaseCount,
    fetchError: releaseErr,
    rawJson: JSON.stringify({
      stars: repoRes.data.stargazers_count ?? 0,
      forks: repoRes.data.forks_count ?? 0,
      openIssues: repoRes.data.open_issues_count ?? 0,
      latestReleaseTag,
      totalDownloads,
    }),
  }
}

/**
 * 采集官网实时访问统计（优先读公开 `/api/stats`，零凭据即可运行）。
 */
export async function collectSiteMetrics(
  workspace: WorkspaceConfig,
  options: CollectOptions = {},
): Promise<Omit<SiteMetricSnapshot, 'id' | 'day'> & { rawJson: string }> {
  const capturedAt = new Date().toISOString()
  const statsUrl = workspace.website.statsApiUrl.trim()
  if (!statsUrl) {
    return {
      capturedAt,
      todayUv: 0,
      todayPv: 0,
      totalUv: 0,
      totalPv: 0,
      fetchError: '未配置官网统计接口',
      rawJson: '{}',
    }
  }

  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? 10000
  const res = await fetchJsonWithTimeout<{
    today_uv?: number
    today_pv?: number
    total_uv?: number
    total_pv?: number
  }>(statsUrl, { Accept: 'application/json', 'User-Agent': 'mrcap-ops/0.1' }, fetchImpl, timeoutMs)

  if (!res.ok) {
    return {
      capturedAt,
      todayUv: 0,
      todayPv: 0,
      totalUv: 0,
      totalPv: 0,
      fetchError: `官网统计采集失败（${res.error}）`,
      rawJson: '{}',
    }
  }

  return {
    capturedAt,
    todayUv: Number(res.data.today_uv ?? 0),
    todayPv: Number(res.data.today_pv ?? 0),
    totalUv: Number(res.data.total_uv ?? 0),
    totalPv: Number(res.data.total_pv ?? 0),
    fetchError: '',
    rawJson: JSON.stringify(res.data),
  }
}

async function runGitReadonly(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    timeout: 4000,
    windowsHide: true,
  })
  return stdout.trim()
}

/**
 * 只读检查产品本地 Git 仓库状态（当前分支、最新本地 Tag、距最新 Tag 未发版提交数、工作区脏文件数）。
 */
export async function inspectLocalRepoGit(localPath: string): Promise<LocalGitStatus> {
  const trimmed = localPath.trim()
  if (!trimmed || !existsSync(trimmed)) {
    return { available: false, branch: '', latestTag: '', unreleasedCount: 0, unreleasedCommits: [], dirtyCount: 0 }
  }
  try {
    const branch = await runGitReadonly(trimmed, ['rev-parse', '--abbrev-ref', 'HEAD'])
    const statusOut = await runGitReadonly(trimmed, ['status', '--short'])
    const dirtyCount = statusOut ? statusOut.split(/\r?\n/).filter(Boolean).length : 0

    let latestTag = ''
    try {
      latestTag = await runGitReadonly(trimmed, ['describe', '--tags', '--abbrev=0'])
    } catch {
      latestTag = ''
    }

    let unreleasedCommits: string[] = []
    if (latestTag) {
      try {
        const logOut = await runGitReadonly(trimmed, ['log', `${latestTag}..HEAD`, '--oneline', '-n', '20'])
        unreleasedCommits = logOut ? logOut.split(/\r?\n/).filter(Boolean) : []
      } catch {
        unreleasedCommits = []
      }
    }

    return {
      available: true,
      branch,
      head: await runGitReadonly(trimmed, ['rev-parse', 'HEAD']),
      latestTag,
      unreleasedCount: unreleasedCommits.length,
      unreleasedCommits,
      dirtyCount,
    }
  } catch {
    return { available: false, branch: '', latestTag: '', unreleasedCount: 0, unreleasedCommits: [], dirtyCount: 0 }
  }
}

/**
 * 综合比对官网展示版本、GitHub 最新 Release/Tag 与本地未发版提交，识别版本漂移。
 */
export function evaluateVersionDrift(
  product: ProductItem,
  snapshot: ProductMetricSnapshot | null,
  localGit: LocalGitStatus,
): VersionDriftItem {
  const siteVersion = product.siteVersion.trim()
  const latestReleaseTag = (snapshot?.latestReleaseTag || localGit.latestTag || '').trim()
  const latestReleaseAt = snapshot?.latestReleaseAt || ''

  if (!latestReleaseTag) {
    return {
      productId: product.id,
      productName: product.name,
      repo: product.repo,
      siteVersion,
      latestReleaseTag,
      latestReleaseAt,
      unreleasedCount: localGit.unreleasedCount,
      dirtyCount: localGit.dirtyCount,
      state: 'no_release',
      note: siteVersion
        ? `官网标注 ${siteVersion}，暂未获取到最新 Release/Tag`
        : localGit.dirtyCount > 0
          ? `本地有 ${localGit.dirtyCount} 处未提交改动`
          : '尚无版本标签',
    }
  }

  if (siteVersion && latestReleaseTag && normalizeTag(siteVersion) !== normalizeTag(latestReleaseTag)) {
    return {
      productId: product.id,
      productName: product.name,
      repo: product.repo,
      siteVersion,
      latestReleaseTag,
      latestReleaseAt,
      unreleasedCount: localGit.unreleasedCount,
      dirtyCount: localGit.dirtyCount,
      state: 'site_outdated',
      note: `官网标注 ${siteVersion}，最新已发布 ${latestReleaseTag}`,
    }
  }

  if (localGit.unreleasedCount > 0) {
    return {
      productId: product.id,
      productName: product.name,
      repo: product.repo,
      siteVersion,
      latestReleaseTag,
      latestReleaseAt,
      unreleasedCount: localGit.unreleasedCount,
      dirtyCount: localGit.dirtyCount,
      state: 'unreleased_commits',
      note: `距 ${latestReleaseTag} 已有 ${localGit.unreleasedCount} 个未发版提交`,
    }
  }

  return {
    productId: product.id,
    productName: product.name,
    repo: product.repo,
    siteVersion,
    latestReleaseTag,
    latestReleaseAt,
    unreleasedCount: 0,
    dirtyCount: localGit.dirtyCount,
    state: 'synced',
    note: localGit.dirtyCount > 0 ? `版本一致，本地有 ${localGit.dirtyCount} 处未提交改动` : '版本已对齐',
  }
}
