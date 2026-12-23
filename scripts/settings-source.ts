import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  SETTINGS_SOURCE_FILES,
  checkSettingsSource,
  renderSettingsSource,
  type CheckSettingsSourceResult,
  type RenderedSettingsSourceFile,
  type SettingsSourcePath,
} from 'mrcap-kit/settings-source'

export const OPS_APP_NAME = 'mrcap-ops'

const ALLOWED_SOURCE_PATHS = new Set<string>(SETTINGS_SOURCE_FILES)
const DEFAULT_REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export type SyncBlockReason =
  | 'read-only'
  | 'invalid-source-list'
  | 'symlink-not-allowed'
  | 'not-a-regular-file'
  | 'parent-not-a-directory'
  | 'path-escapes-target-dir'
  | 'git-required'
  | 'git-dirty'
  | 'untracked-local-file'

export interface SyncBlockedItem {
  path?: string
  reason: SyncBlockReason
  message: string
}

export interface CheckOpsSettingsOptions {
  targetDir?: string
  appName?: string
}

export interface SyncOpsSettingsOptions {
  targetDir?: string
  appName?: string
  /** 显式写入开关；默认 false（只读，拒绝写入） */
  write?: boolean
}

export interface SyncOpsSettingsResult {
  ok: boolean
  mode: 'sync'
  appName: string
  template: 'web-fullstack'
  kitVersion: string
  wrote: boolean
  written: SettingsSourcePath[]
  skipped: SettingsSourcePath[]
  blocked: SyncBlockedItem[]
  check: CheckSettingsSourceResult
}

function normalizePathForCompare(p: string): string {
  const normalized = resolve(p)
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

function isInsideRoot(realRoot: string, candidateRealPath: string): boolean {
  const rel = relative(realRoot, candidateRealPath)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

function resolveRealTargetDir(targetDir: string): string {
  if (typeof targetDir !== 'string' || !targetDir.trim()) {
    throw new Error('请提供有效的 targetDir 目录路径')
  }
  const resolved = resolve(targetDir)
  let st
  try {
    st = statSync(resolved)
  } catch {
    throw new Error('目标目录不存在或无法访问')
  }
  if (!st.isDirectory()) {
    throw new Error('目标路径不是目录')
  }
  try {
    return realpathSync(resolved)
  } catch {
    throw new Error('目标目录不存在或无法访问')
  }
}

function assertFixedRenderedFiles(files: RenderedSettingsSourceFile[]): SyncBlockedItem | null {
  if (files.length !== SETTINGS_SOURCE_FILES.length) {
    return {
      reason: 'invalid-source-list',
      message: '受管文件数量与固定三文件清单不一致，拒绝同步',
    }
  }
  const seen = new Set<string>()
  for (const item of files) {
    if (!ALLOWED_SOURCE_PATHS.has(item.path) || seen.has(item.path)) {
      return {
        path: item.path,
        reason: 'invalid-source-list',
        message: '发现不在固定三文件白名单中的路径，拒绝同步',
      }
    }
    seen.add(item.path)
  }
  return null
}

/**
 * 在写入前逐段核验路径，确保中间目录和目标文件均不含软链/连接点、非普通文件或路径越界。
 */
function inspectPathSegmentsForWrite(
  realTargetRoot: string,
  relPath: SettingsSourcePath,
): SyncBlockedItem | null {
  if (!ALLOWED_SOURCE_PATHS.has(relPath)) {
    return {
      path: relPath,
      reason: 'invalid-source-list',
      message: `不在允许的三文件白名单内：${relPath}`,
    }
  }

  const segments = relPath.split('/')
  let cur = realTargetRoot

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]
    if (!seg || seg === '.' || seg === '..') {
      return {
        path: relPath,
        reason: 'path-escapes-target-dir',
        message: `受管路径非法：${relPath}`,
      }
    }

    cur = join(cur, seg)
    let lst
    try {
      lst = lstatSync(cur)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code === 'ENOENT') {
        // 当前段不存在，后续子段也尚未创建；只要已存在的祖先均合法即可。
        return null
      }
      if (code === 'ENOTDIR') {
        return {
          path: relPath,
          reason: 'parent-not-a-directory',
          message: `父路径不是目录，拒绝写入：${relPath}`,
        }
      }
      return {
        path: relPath,
        reason: 'not-a-regular-file',
        message: `无法读取目标路径状态，拒绝写入：${relPath}`,
      }
    }

    if (lst.isSymbolicLink()) {
      return {
        path: relPath,
        reason: 'symlink-not-allowed',
        message: `拒绝写入软链接或目录连接点：${relPath}`,
      }
    }

    let realCur: string
    try {
      realCur = realpathSync(cur)
    } catch {
      return {
        path: relPath,
        reason: 'path-escapes-target-dir',
        message: `无法解析目标真实路径，拒绝写入：${relPath}`,
      }
    }
    if (!isInsideRoot(realTargetRoot, realCur)) {
      return {
        path: relPath,
        reason: 'path-escapes-target-dir',
        message: `目标路径越界，拒绝写入：${relPath}`,
      }
    }

    const isLast = i === segments.length - 1
    if (isLast) {
      if (!lst.isFile()) {
        return {
          path: relPath,
          reason: 'not-a-regular-file',
          message: `目标路径不是普通文件，拒绝写入：${relPath}`,
        }
      }
    } else if (!lst.isDirectory()) {
      return {
        path: relPath,
        reason: 'parent-not-a-directory',
        message: `父路径不是目录，拒绝写入：${relPath}`,
      }
    }
  }

  return null
}

function parsePorcelainZPaths(output: string): string[] {
  const parts = output.split('\0').filter((part) => part.length > 0)
  const paths: string[] = []
  for (let i = 0; i < parts.length; i += 1) {
    const entry = parts[i]
    if (entry.length < 4) continue
    const xy = entry.slice(0, 2)
    const relPath = entry.slice(3)
    if (relPath) paths.push(relPath)
    // 重命名或复制记录在 -z 模式下后跟旧路径，跳过下一项避免重复计数
    if (xy.includes('R') || xy.includes('C')) {
      i += 1
    }
  }
  return paths
}

function verifyCleanGitRepo(
  realTargetRoot: string,
  modifiedExistingPaths: SettingsSourcePath[],
): SyncBlockedItem[] {
  const blocked: SyncBlockedItem[] = []

  let topLevelRaw: string
  try {
    topLevelRaw = execFileSync('git', ['-C', realTargetRoot, 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  } catch {
    blocked.push({
      reason: 'git-required',
      message: '写入同步要求目标目录位于可用的 Git 仓库根目录，请先确认 Git 环境',
    })
    return blocked
  }

  let realTopLevel: string
  try {
    realTopLevel = realpathSync(resolve(topLevelRaw))
  } catch {
    blocked.push({
      reason: 'git-required',
      message: '无法确认 Git 仓库根目录，拒绝写入',
    })
    return blocked
  }

  if (normalizePathForCompare(realTopLevel) !== normalizePathForCompare(realTargetRoot)) {
    blocked.push({
      reason: 'git-required',
      message: '目标目录不是独立的 Git 仓库根目录，拒绝写入',
    })
    return blocked
  }

  let porcelain: string
  try {
    porcelain = execFileSync(
      'git',
      ['-C', realTargetRoot, 'status', '--porcelain=v1', '-z', '--untracked-files=all'],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
  } catch {
    blocked.push({
      reason: 'git-required',
      message: '读取 Git 工作区状态失败，拒绝写入',
    })
    return blocked
  }

  if (porcelain.length > 0) {
    const dirtyPaths = parsePorcelainZPaths(porcelain)
    const preview = dirtyPaths.slice(0, 5).join(', ')
    const suffix = dirtyPaths.length > 5 ? ` 等 ${dirtyPaths.length} 项` : ''
    blocked.push({
      reason: 'git-dirty',
      message: preview
        ? `Git 工作区存在未提交改动（${preview}${suffix}），拒绝覆盖本地改动`
        : 'Git 工作区存在未提交改动，拒绝覆盖本地改动',
    })
    return blocked
  }

  // 对即将更新的已存在文件，进一步确认其已纳入 Git HEAD（拦截被 .gitignore 隐藏的本地未跟踪文件）。
  for (const relPath of modifiedExistingPaths) {
    try {
      // Git status 会跳过 assume-unchanged 和 skip-worktree 文件，不能据此覆盖本地草稿。
      const tracked = execFileSync('git', ['-C', realTargetRoot, 'ls-files', '-v', '--', relPath], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      })
      if (tracked && !tracked.startsWith('H ')) {
        blocked.push({ path: relPath, reason: 'git-dirty', message: `Git 未正常检查此文件，拒绝覆盖：${relPath}` })
        continue
      }
      execFileSync('git', ['-C', realTargetRoot, 'cat-file', '-e', `HEAD:${relPath}`], {
        stdio: ['ignore', 'ignore', 'ignore'],
      })
    } catch {
      blocked.push({
        path: relPath,
        reason: 'untracked-local-file',
        message: `目标文件未纳入 Git HEAD，拒绝覆盖本地内容：${relPath}`,
      })
    }
  }

  return blocked
}

function writeManagedFileAtomically(
  realTargetRoot: string,
  file: RenderedSettingsSourceFile,
): void {
  if (!ALLOWED_SOURCE_PATHS.has(file.path)) {
    throw new Error(`拒绝写入非白名单文件：${file.path}`)
  }

  const preCheck = inspectPathSegmentsForWrite(realTargetRoot, file.path)
  if (preCheck) {
    throw new Error(preCheck.message)
  }

  const absPath = join(realTargetRoot, ...file.path.split('/'))
  const parentDir = dirname(absPath)
  mkdirSync(parentDir, { recursive: true })

  const realParent = realpathSync(parentDir)
  if (!isInsideRoot(realTargetRoot, realParent)) {
    throw new Error(`父目录真实路径越界，拒绝写入：${file.path}`)
  }

  try {
    const existing = lstatSync(absPath)
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new Error(`目标路径在写入前变为非法类型：${file.path}`)
    }
    const realExisting = realpathSync(absPath)
    if (!isInsideRoot(realTargetRoot, realExisting)) {
      throw new Error(`目标文件真实路径越界，拒绝写入：${file.path}`)
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    if (code !== 'ENOENT') throw err
  }

  const tmpPath = join(
    realParent,
    `.${basename(absPath)}.kit-sync-${process.pid}-${randomBytes(6).toString('hex')}.tmp`,
  )
  try {
    writeFileSync(tmpPath, file.content, { encoding: 'utf8', flag: 'wx' })
    renameSync(tmpPath, absPath)
  } catch (err) {
    rmSync(tmpPath, { force: true })
    throw new Error(`安全写入受管文件失败：${file.path}`, { cause: err })
  }
}

/**
 * 纯只读核对三份受管设置与用量源文件是否与当前 mrcap-kit 一致。
 * 无 Git 依赖，不写入任何文件。
 */
export function checkOpsSettingsSource(
  options: CheckOpsSettingsOptions = {},
): CheckSettingsSourceResult {
  const targetDir = options.targetDir ?? DEFAULT_REPO_ROOT
  const appName = options.appName ?? OPS_APP_NAME
  return checkSettingsSource({ targetDir, appName })
}

/**
 * 安全同步固定三份受管文件：
 * - 默认只读（必须显式传 write: true）；
 * - 仅允许 SETTINGS_SOURCE_FILES 固定三文件；
 * - 拒绝软链接、目录连接点、非普通文件与路径越界；
 * - 要求 Git 工作区干净，且已存在待更新文件已纳入 HEAD，拒绝覆盖本地改动；
 * - 先核验全部三份文件与 Git 状态，全部通过后再执行原子写入。
 */
export function syncOpsSettingsSource(
  options: SyncOpsSettingsOptions = {},
): SyncOpsSettingsResult {
  const targetDir = options.targetDir ?? DEFAULT_REPO_ROOT
  const appName = options.appName ?? OPS_APP_NAME
  const realTargetRoot = resolveRealTargetDir(targetDir)

  const rendered = renderSettingsSource({ appName })
  const initialCheck = checkSettingsSource({ targetDir: realTargetRoot, appName })

  const blocked: SyncBlockedItem[] = []

  if (options.write !== true) {
    blocked.push({
      reason: 'read-only',
      message: '默认只读模式不执行写入，请显式启用同步模式',
    })
  }

  const listError = assertFixedRenderedFiles(rendered.files)
  if (listError) {
    blocked.push(listError)
  }

  // Phase 1：先逐一核验全部三份目标路径，不提前写入任何文件。
  for (const entry of initialCheck.files) {
    if (
      entry.reason === 'symlink-not-allowed' ||
      entry.reason === 'not-a-regular-file' ||
      entry.reason === 'path-escapes-target-dir'
    ) {
      blocked.push({
        path: entry.path,
        reason: entry.reason,
        message: `受管路径安全核验失败（${entry.reason}）：${entry.path}`,
      })
      continue
    }
    const segIssue = inspectPathSegmentsForWrite(realTargetRoot, entry.path)
    if (segIssue) {
      blocked.push(segIssue)
    }
  }

  // Phase 2：核验 Git 工作区干净且待更新文件已纳入 HEAD（防止覆盖本地改动）。
  const modifiedExistingPaths = initialCheck.files
    .filter((entry) => entry.status === 'modified' && entry.reason === 'content-mismatch')
    .map((entry) => entry.path)

  blocked.push(...verifyCleanGitRepo(realTargetRoot, modifiedExistingPaths))

  if (blocked.length > 0) {
    return {
      ok: false,
      mode: 'sync',
      appName: rendered.appName,
      template: rendered.template,
      kitVersion: rendered.kitVersion,
      wrote: false,
      written: [],
      skipped: initialCheck.files.filter((f) => f.status === 'ok').map((f) => f.path),
      blocked,
      check: initialCheck,
    }
  }

  const fileByPath = new Map<SettingsSourcePath, RenderedSettingsSourceFile>(
    rendered.files.map((item) => [item.path, item]),
  )
  const toWrite: RenderedSettingsSourceFile[] = []
  const skipped: SettingsSourcePath[] = []

  for (const entry of initialCheck.files) {
    if (entry.status === 'ok') {
      skipped.push(entry.path)
      continue
    }
    const renderedFile = fileByPath.get(entry.path)
    if (!renderedFile) {
      return {
        ok: false,
        mode: 'sync',
        appName: rendered.appName,
        template: rendered.template,
        kitVersion: rendered.kitVersion,
        wrote: false,
        written: [],
        skipped,
        blocked: [
          {
            path: entry.path,
            reason: 'invalid-source-list',
            message: `缺少受管渲染源：${entry.path}`,
          },
        ],
        check: initialCheck,
      }
    }
    toWrite.push(renderedFile)
  }

  // Phase 3：全部核验通过后，仅原子写入需要更新的固定受管文件。
  const written: SettingsSourcePath[] = []
  for (const item of toWrite) {
    writeManagedFileAtomically(realTargetRoot, item)
    written.push(item.path)
  }

  const finalCheck =
    written.length > 0 ? checkSettingsSource({ targetDir: realTargetRoot, appName }) : initialCheck

  return {
    ok: finalCheck.ok,
    mode: 'sync',
    appName: rendered.appName,
    template: rendered.template,
    kitVersion: rendered.kitVersion,
    wrote: written.length > 0,
    written,
    skipped,
    blocked: [],
    check: finalCheck,
  }
}

export function formatCheckReport(result: CheckSettingsSourceResult): string {
  const lines = [
    `[settings-source] check ${result.ok ? 'PASS' : 'FAIL'} (app=${result.appName}, kit=v${result.kitVersion}, ok=${result.summary.ok}/${result.summary.total})`,
  ]
  for (const file of result.files) {
    const detail = file.reason ? ` (${file.reason})` : ''
    lines.push(`  - ${file.status.toUpperCase()} ${file.path}${detail}`)
  }
  return lines.join('\n')
}

export function formatSyncReport(result: SyncOpsSettingsResult): string {
  const lines = [
    `[settings-source] sync ${result.ok ? 'OK' : 'BLOCKED'} (app=${result.appName}, kit=v${result.kitVersion}, written=${result.written.length}, skipped=${result.skipped.length})`,
  ]
  for (const p of result.written) {
    lines.push(`  - WROTE ${p}`)
  }
  for (const p of result.skipped) {
    lines.push(`  - SKIP  ${p} (already up to date)`)
  }
  for (const b of result.blocked) {
    lines.push(`  - BLOCK [${b.reason}] ${b.message}`)
  }
  return lines.join('\n')
}

export interface CliIo {
  targetDir?: string
  appName?: string
  stdout?: (line: string) => void
  stderr?: (line: string) => void
}

export function runSettingsSourceCli(argv: string[], io: CliIo = {}): number {
  const out = io.stdout ?? ((line: string) => console.log(line))
  const errOut = io.stderr ?? ((line: string) => console.error(line))

  let mode: 'check' | 'sync' = 'check'
  let modeExplicit = false
  let json = false

  for (const arg of argv) {
    if (arg === '--json') {
      json = true
      continue
    }
    if ((arg === 'check' || arg === '--check') && !modeExplicit) {
      mode = 'check'
      modeExplicit = true
      continue
    }
    if (arg === 'sync' && !modeExplicit) {
      mode = 'sync'
      modeExplicit = true
      continue
    }
    errOut(`未知或重复参数：${arg}。用法：settings-source [check|sync] [--json]`)
    return 1
  }

  try {
    if (mode === 'check') {
      const result = checkOpsSettingsSource({
        targetDir: io.targetDir,
        appName: io.appName,
      })
      out(json ? JSON.stringify(result, null, 2) : formatCheckReport(result))
      return result.ok ? 0 : 1
    }

    const result = syncOpsSettingsSource({
      targetDir: io.targetDir,
      appName: io.appName,
      write: true,
    })
    out(json ? JSON.stringify(result, null, 2) : formatSyncReport(result))
    return result.ok ? 0 : 1
  } catch (err) {
    const message = err instanceof Error ? err.message : '执行设置源校验失败'
    errOut(message)
    return 1
  }
}

function isDirectCliExecution(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return (
      normalizePathForCompare(realpathSync(resolve(entry))) ===
      normalizePathForCompare(realpathSync(fileURLToPath(import.meta.url)))
    )
  } catch {
    return false
  }
}

if (isDirectCliExecution()) {
  process.exitCode = runSettingsSourceCli(process.argv.slice(2))
}
