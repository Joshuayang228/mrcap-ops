import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, relative, resolve, sep } from 'node:path'
import type {
  OpsProposal,
  ProductItem,
  ProposalFileChange,
  SiteAuditIssue,
  SiteAuditReport,
  WorkspaceConfig,
} from '../../shared/ops-types.js'
import type { OpsRuntime } from './tools.js'
import { readProductsRegistry, readWorkspaceConfig, resolveWorkspacePath } from './workspace.js'

/**
 * 为两次文本变更生成紧凑可读的上下文 Diff（用于 Dry-run 人工审批面板）。
 */
export function buildCompactDiff(label: string, before: string, after: string): string {
  const prevLines = before.split(/\r?\n/)
  const nextLines = after.split(/\r?\n/)
  const out: string[] = [`--- a/${label}`, `+++ b/${label}`]
  const maxLen = Math.max(prevLines.length, nextLines.length)
  let hunks = 0
  for (let i = 0; i < maxLen; i += 1) {
    const a = prevLines[i]
    const b = nextLines[i]
    if (a !== b) {
      hunks += 1
      out.push(`@@ line ${i + 1} @@`)
      if (a !== undefined) out.push(`- ${a}`)
      if (b !== undefined) out.push(`+ ${b}`)
      if (hunks >= 40) {
        out.push('... (其余变更已省略)')
        break
      }
    }
  }
  return out.join('\n')
}

function isPathInside(root: string, target: string): boolean {
  const r = resolve(root)
  const t = resolve(target)
  return t === r || t.startsWith(`${r}${sep}`)
}

async function writeTextAtomic(filePath: string, content: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
  try {
    await writeFile(tmpPath, content, 'utf8')
    await rename(tmpPath, filePath)
  } finally {
    await rm(tmpPath, { force: true }).catch(() => {})
  }
}

/**
 * 扫描官网目录（index.html 及全部已登记产品页）的本地静态资源与链接完整性，彻底杜绝发版忘传图片导致的 404。
 */
export async function auditWebsiteHealth(
  workspace: WorkspaceConfig,
  products: readonly ProductItem[],
): Promise<SiteAuditReport> {
  const checkedAt = new Date().toISOString()
  const siteRoot = workspace.website.siteRoot.trim()
  const issues: SiteAuditIssue[] = []

  if (!siteRoot || !existsSync(siteRoot)) {
    return {
      checkedAt,
      siteRoot,
      pagesChecked: 0,
      assetsChecked: 0,
      errorCount: 1,
      warningCount: 0,
      issues: [{ level: 'error', page: '(workspace)', code: 'NO_SITE_ROOT', message: '未配置有效的 website.siteRoot 路径，无法执行本地资源巡检' }],
    }
  }

  const pageSet = new Set<string>(['index.html'])
  for (const p of products) {
    if (p.sitePage?.trim()) pageSet.add(p.sitePage.trim())
  }

  let pagesChecked = 0
  let assetsChecked = 0
  const attrRe = /(?:src|href)=["']([^"']+)["']/gi

  for (const relPage of pageSet) {
    const absPage = resolve(siteRoot, relPage)
    if (!isPathInside(siteRoot, absPage)) {
      issues.push({ level: 'error', page: relPage, code: 'PATH_ESCAPE', message: `页面路径越界：${relPage}` })
      continue
    }
    if (!existsSync(absPage)) {
      issues.push({ level: 'error', page: relPage, code: 'MISSING_PAGE', message: `产品页文件不存在：${relPage}` })
      continue
    }

    pagesChecked += 1
    const html = await readFile(absPage, 'utf8')
    const pageDir = dirname(absPage)
    let match: RegExpExecArray | null
    attrRe.lastIndex = 0

    while ((match = attrRe.exec(html)) !== null) {
      const raw = match[1].trim()
      if (!raw || raw.startsWith('#') || /^(?:https?:|mailto:|tel:|data:|javascript:)/i.test(raw)) {
        continue
      }
      const clean = raw.split(/[?#]/)[0]
      if (!clean) continue
      // 跳过大安装包或在线子站构建产物目录
      if (clean.endsWith('.apk') || clean.endsWith('.mp4')) continue
      assetsChecked += 1

      const resolvedTarget = clean.startsWith('/')
        ? resolve(siteRoot, clean.slice(1))
        : resolve(pageDir, clean)
      const existsFile = existsSync(resolvedTarget) || existsSync(resolve(resolvedTarget, 'index.html'))
      if (!existsFile) {
        issues.push({
          level: 'error',
          page: relPage,
          code: 'BROKEN_ASSET',
          message: `引用的本地资源/链接不存在：${raw}`,
        })
      }
    }

    // 检查是否存在空的 <img src=""> 导致页面自身发坏图请求
    if (/<img\b[^>]*\bsrc\s*=\s*["']\s*["']/i.test(html)) {
      issues.push({
        level: 'warning',
        page: relPage,
        code: 'EMPTY_IMG_SRC',
        message: '检测到空的 <img src="">，浏览器会触发无效图片请求',
      })
    }
  }

  return {
    checkedAt,
    siteRoot,
    pagesChecked,
    assetsChecked,
    errorCount: issues.filter((i) => i.level === 'error').length,
    warningCount: issues.filter((i) => i.level === 'warning').length,
    issues,
  }
}

/**
 * 为指定产品生成「同步官网版本号」Dry-run 变更提案（绝不直接修改外部文件，须人工批准后才执行）。
 */
export async function proposeSiteVersionSync(
  runtime: OpsRuntime,
  input: { productId: string; targetVersion: string; actor: string },
): Promise<OpsProposal> {
  const [workspace, registry] = await Promise.all([
    readWorkspaceConfig(runtime.workspaceDir),
    readProductsRegistry(runtime.workspaceDir),
  ])
  const product = registry.products.find((p) => p.id === input.productId)
  if (!product) throw new Error(`未找到产品：${input.productId}`)

  const currentVersion = product.siteVersion.trim()
  const targetVersion = input.targetVersion.trim()
  if (!targetVersion) throw new Error('目标版本号不能为空')
  if (currentVersion === targetVersion) {
    throw new Error(`${product.name} 当前官网版本已是 ${targetVersion}，无需同步`)
  }

  const changes: ProposalFileChange[] = []

  // 1. 工作区 products.json 更新
  const productsPath = resolveWorkspacePath(runtime.workspaceDir, 'products.json')
  const productsBefore = await readFile(productsPath, 'utf8')
  const updatedRegistry = {
    ...registry,
    products: registry.products.map((p) => (p.id === product.id ? { ...p, siteVersion: targetVersion } : p)),
  }
  const productsAfter = `${JSON.stringify(updatedRegistry, null, 2)}\n`
  changes.push({
    filePath: productsPath,
    label: 'ops-workspace/products.json',
    before: productsBefore,
    after: productsAfter,
    diff: buildCompactDiff('ops-workspace/products.json', productsBefore, productsAfter),
  })

  // 2. 官网项目页与首页版本号精准替换（仅当存在旧版本号且能安全命中时）
  const siteRoot = workspace.website.siteRoot.trim()
  if (siteRoot && existsSync(siteRoot) && currentVersion) {
    const candidatePages: string[] = []
    if (product.sitePage?.trim()) candidatePages.push(product.sitePage.trim())
    candidatePages.push('index.html')

    const escaped = currentVersion.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const verRe = new RegExp(escaped, 'g')

    for (const relPage of new Set(candidatePages)) {
      const absPage = resolve(siteRoot, relPage)
      if (!isPathInside(siteRoot, absPage) || !existsSync(absPage)) continue
      const before = await readFile(absPage, 'utf8')
      if (!before.includes(currentVersion)) continue

      // 对首页只替换对应产品名邻近区段，避免误伤其他恰好同版本号的产品
      let after = before
      if (relPage === 'index.html') {
        const nameIdx = before.indexOf(product.name)
        if (nameIdx >= 0) {
          const winStart = Math.max(0, nameIdx - 320)
          const winEnd = Math.min(before.length, nameIdx + 600)
          const chunk = before.slice(winStart, winEnd)
          if (chunk.includes(currentVersion)) {
            after = before.slice(0, winStart) + chunk.replace(verRe, targetVersion) + before.slice(winEnd)
          }
        }
      } else {
        after = before.replace(verRe, targetVersion)
      }

      if (after !== before) {
        const relLabel = `site/${relative(siteRoot, absPage).replaceAll('\\', '/')}`
        changes.push({
          filePath: absPage,
          label: relLabel,
          before,
          after,
          diff: buildCompactDiff(relLabel, before, after),
        })
      }
    }
  }

  return runtime.db.createProposal({
    kind: 'site_version_sync',
    actor: input.actor,
    productId: product.id,
    title: `同步 ${product.name} 版本：${currentVersion || '无'} → ${targetVersion}`,
    summary: `拟变更 ${changes.length} 个文件（${changes.map((c) => c.label).join(', ')}）`,
    changes,
  })
}

/**
 * 审批通过并执行待确认变更提案（严格校验每个写入目标落在授权根目录内，原子落盘）。
 */
export async function decideProposal(
  runtime: OpsRuntime,
  input: { proposalId: string; decision: 'approve' | 'reject'; actor: string },
): Promise<OpsProposal> {
  const proposal = runtime.db.getProposal(input.proposalId)
  if (!proposal) throw new Error(`未找到提案：${input.proposalId}`)
  if (proposal.status !== 'pending') {
    throw new Error(`该提案已处于 ${proposal.status} 状态，不可重复操作`)
  }

  if (input.decision === 'reject') {
    const rejected = runtime.db.updateProposalStatus(proposal.id, 'rejected')
    if (!rejected) throw new Error('更新提案状态失败')
    return rejected
  }

  // 安全边界：仅允许写入 workspaceDir、website.siteRoot 或已登记产品的 localPath 内部
  const [workspace, registry] = await Promise.all([
    readWorkspaceConfig(runtime.workspaceDir),
    readProductsRegistry(runtime.workspaceDir),
  ])
  const allowedRoots = [
    runtime.workspaceDir,
    workspace.website.siteRoot.trim(),
    ...registry.products.map((p) => p.localPath.trim()),
  ].filter(Boolean)

  // CLI 与工作台可同时打开同一提案，先以数据库条件更新抢占，避免重复执行。
  if (!runtime.db.updateProposalStatus(proposal.id, 'applying')) throw new Error('提案已处理')
  type Change = typeof proposal.changes[number]
  const written: Change[] = []
  async function check(change: Change) {
    const actual = await readFile(change.filePath, 'utf8').catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return null
      throw err
    })
    if (actual !== (change.createOnly ? null : change.before)) throw new Error('提案已过期，请重新生成 ' + change.label)
  }
  try {
    for (const change of proposal.changes) {
      const target = resolve(change.filePath)
      const permitted = allowedRoots.some((root) => isPathInside(root, target))
      if (!permitted) {
        throw new Error(`拒绝越界写入：${change.label} 不在已授权工作区或项目根目录内`)
      }
      await check(change)
    }
    for (const change of proposal.changes) {
      await check(change)
      if (change.createOnly) {
        await mkdir(dirname(change.filePath), { recursive: true })
        await writeFile(change.filePath, change.after, { flag: 'wx' })
      } else {
        await writeTextAtomic(change.filePath, change.after)
      }
      written.push(change)
    }
    const executed = runtime.db.updateProposalStatus(proposal.id, 'executed')
    if (!executed) throw new Error('更新提案状态失败')
    return executed
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    // 文件系统无法跨文件原子提交。仅恢复仍是本次写入的内容，避免覆盖第三方更新。
    const unresolved: string[] = []
    for (const change of written.reverse()) {
      try {
        if (await readFile(change.filePath, 'utf8') !== change.after) throw new Error('修改冲突')
        if (change.createOnly) await rm(change.filePath)
        else await writeTextAtomic(change.filePath, change.before)
      } catch { unresolved.push(change.label) }
    }
    const detail = unresolved.length ? msg + '，需人工恢复 ' + unresolved.join('、') : msg
    runtime.db.updateProposalStatus(proposal.id, 'failed', detail)
    throw new Error(detail)
  }
}
