import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { SETTINGS_SOURCE_FILES, renderSettingsSource } from 'mrcap-kit/settings-source'
import {
  OPS_APP_NAME,
  checkOpsSettingsSource,
  runSettingsSourceCli,
  syncOpsSettingsSource,
} from '../scripts/settings-source.js'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function withTempDir(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'mrcap-ops-settings-'))
  try {
    fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function writeRenderedFiles(dir: string, appName = OPS_APP_NAME, crlf = false): void {
  const rendered = renderSettingsSource({ appName })
  for (const file of rendered.files) {
    const abs = join(dir, ...file.path.split('/'))
    mkdirSync(dirname(abs), { recursive: true })
    const content = crlf ? file.content.replace(/\r?\n/g, '\r\n') : file.content
    writeFileSync(abs, content, 'utf8')
  }
}

function git(dir: string, args: string[]): string {
  return execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function initGitRepo(dir: string): void {
  git(dir, ['init'])
  git(dir, ['config', 'user.name', 'Test Maintainer'])
  git(dir, ['config', 'user.email', 'test@example.com'])
  git(dir, ['config', 'core.autocrlf', 'false'])
}

function commitAll(dir: string, message: string): void {
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-m', message])
}

function createDirSymlinkOrJunction(target: string, linkPath: string): void {
  const type = process.platform === 'win32' ? 'junction' : 'dir'
  symlinkSync(target, linkPath, type)
}

describe('mrcap-kit 设置与用量唯一维护源接入', () => {
  it('当前仓库的三份受管文件与 mrcap-kit 唯一维护源一致', () => {
    const result = checkOpsSettingsSource({ targetDir: REPO_ROOT, appName: OPS_APP_NAME })
    expect(result.ok).toBe(true)
    expect(result.appName).toBe(OPS_APP_NAME)
    expect(result.summary).toEqual({
      total: SETTINGS_SOURCE_FILES.length,
      ok: SETTINGS_SOURCE_FILES.length,
      missing: 0,
      modified: 0,
    })
    expect(result.files.map((f) => f.path)).toEqual([...SETTINGS_SOURCE_FILES])
    expect(result.files.every((f) => f.status === 'ok')).toBe(true)
  })

  it('正常检查不依赖 Git，可检出缺失、漂移并兼容 CRLF', () => {
    withTempDir((dir) => {
      // 空非 Git 目录：全部缺失
      const missing = checkOpsSettingsSource({ targetDir: dir, appName: OPS_APP_NAME })
      expect(missing.ok).toBe(false)
      expect(missing.summary).toEqual({ total: 3, ok: 0, missing: 3, modified: 0 })

      // 写入 CRLF 版本仍判定一致（无 Git 依赖）
      writeRenderedFiles(dir, OPS_APP_NAME, true)
      const okCrlf = checkOpsSettingsSource({ targetDir: dir, appName: OPS_APP_NAME })
      expect(okCrlf.ok).toBe(true)
      expect(okCrlf.summary).toEqual({ total: 3, ok: 3, missing: 0, modified: 0 })

      // 篡改其中一份文件即可检出 content-mismatch
      const targetFile = join(dir, ...SETTINGS_SOURCE_FILES[0].split('/'))
      writeFileSync(targetFile, '// local edit\n', 'utf8')
      const drifted = checkOpsSettingsSource({ targetDir: dir, appName: OPS_APP_NAME })
      expect(drifted.ok).toBe(false)
      expect(drifted.summary).toEqual({ total: 3, ok: 2, missing: 0, modified: 1 })
      expect(drifted.files[0]).toMatchObject({
        path: SETTINGS_SOURCE_FILES[0],
        status: 'modified',
        reason: 'content-mismatch',
      })
    })
  })

  it('默认只读：不传 write 或 CLI 无参数时绝不写入，非法参数直接拒绝', () => {
    withTempDir((dir) => {
      initGitRepo(dir)
      writeFileSync(join(dir, 'README.md'), '# temp\n', 'utf8')
      commitAll(dir, 'init')

      const readOnlyRes = syncOpsSettingsSource({ targetDir: dir, appName: OPS_APP_NAME })
      expect(readOnlyRes.ok).toBe(false)
      expect(readOnlyRes.wrote).toBe(false)
      expect(readOnlyRes.blocked.some((b) => b.reason === 'read-only')).toBe(true)
      for (const rel of SETTINGS_SOURCE_FILES) {
        expect(existsSync(join(dir, ...rel.split('/')))).toBe(false)
      }

      const out: string[] = []
      const err: string[] = []
      const defaultExit = runSettingsSourceCli([], {
        targetDir: dir,
        appName: OPS_APP_NAME,
        stdout: (line) => out.push(line),
        stderr: (line) => err.push(line),
      })
      expect(defaultExit).toBe(1)
      expect(out.join('\n')).not.toContain(dir)
      for (const rel of SETTINGS_SOURCE_FILES) {
        expect(existsSync(join(dir, ...rel.split('/')))).toBe(false)
      }

      const badExit = runSettingsSourceCli(['--unknown-flag'], {
        targetDir: dir,
        appName: OPS_APP_NAME,
        stdout: (line) => out.push(line),
        stderr: (line) => err.push(line),
      })
      expect(badExit).toBe(1)
      expect(err.join('\n')).toContain('未知或重复参数')
    })
  })

  it('安全同步在干净 Git 仓仅更新缺失或已提交的旧版三文件，已一致时零写入', () => {
    withTempDir((dir) => {
      initGitRepo(dir)
      writeRenderedFiles(dir)
      // 模拟升级场景：已提交的一份旧版受管文件 + 一份缺失文件 + 一份额外无关文件
      const outdatedRel = SETTINGS_SOURCE_FILES[0]
      const missingRel = SETTINGS_SOURCE_FILES[2]
      const unrelatedPath = join(dir, 'README.md')
      writeFileSync(join(dir, ...outdatedRel.split('/')), '// older kit version\n', 'utf8')
      rmSync(join(dir, ...missingRel.split('/')))
      writeFileSync(unrelatedPath, '# keep untouched\n', 'utf8')
      commitAll(dir, 'simulate previous kit baseline')

      const synced = syncOpsSettingsSource({ targetDir: dir, appName: OPS_APP_NAME, write: true })
      expect(synced.ok).toBe(true)
      expect(synced.wrote).toBe(true)
      expect(synced.written).toEqual([outdatedRel, missingRel])
      expect(synced.skipped).toEqual([SETTINGS_SOURCE_FILES[1]])
      expect(synced.blocked).toEqual([])
      expect(synced.check.ok).toBe(true)
      expect(readFileSync(unrelatedPath, 'utf8')).toBe('# keep untouched\n')

      // 提交后再次同步应跳过全部三文件、零写入
      commitAll(dir, 'apply kit sync')
      const noop = syncOpsSettingsSource({ targetDir: dir, appName: OPS_APP_NAME, write: true })
      expect(noop.ok).toBe(true)
      expect(noop.wrote).toBe(false)
      expect(noop.written).toEqual([])
      expect(noop.skipped).toEqual([...SETTINGS_SOURCE_FILES])
    })
  })

  it('拒绝覆盖本地改动：非 Git 目录、未提交/已暂存/未跟踪改动与被忽略本地文件全部拦截', () => {
    // 1) 非 Git 目录与非仓库根目录子目录均拒绝写入
    withTempDir((dir) => {
      const res = syncOpsSettingsSource({ targetDir: dir, appName: OPS_APP_NAME, write: true })
      expect(res.ok).toBe(false)
      expect(res.wrote).toBe(false)
      expect(res.blocked.some((b) => b.reason === 'git-required')).toBe(true)
      expect(existsSync(join(dir, ...SETTINGS_SOURCE_FILES[0].split('/')))).toBe(false)

      initGitRepo(dir)
      const subDir = join(dir, 'nested')
      mkdirSync(subDir, { recursive: true })
      writeFileSync(join(subDir, '.keep'), '', 'utf8')
      commitAll(dir, 'init nested')

      const nestedRes = syncOpsSettingsSource({
        targetDir: subDir,
        appName: OPS_APP_NAME,
        write: true,
      })
      expect(nestedRes.ok).toBe(false)
      expect(nestedRes.wrote).toBe(false)
      expect(nestedRes.blocked.some((b) => b.reason === 'git-required')).toBe(true)
      expect(existsSync(join(subDir, ...SETTINGS_SOURCE_FILES[0].split('/')))).toBe(false)
    })

    // 2) 未提交、已暂存与无关改动均拒绝覆盖
    withTempDir((dir) => {
      initGitRepo(dir)
      writeRenderedFiles(dir)
      writeFileSync(join(dir, 'README.md'), '# init\n', 'utf8')
      commitAll(dir, 'baseline')

      const managedFile = join(dir, ...SETTINGS_SOURCE_FILES[0].split('/'))
      const localDraft = '// my uncommitted local edit\n'
      writeFileSync(managedFile, localDraft, 'utf8')

      // 未暂存本地改动
      const unstaged = syncOpsSettingsSource({ targetDir: dir, appName: OPS_APP_NAME, write: true })
      expect(unstaged.ok).toBe(false)
      expect(unstaged.wrote).toBe(false)
      expect(unstaged.blocked.some((b) => b.reason === 'git-dirty')).toBe(true)
      expect(readFileSync(managedFile, 'utf8')).toBe(localDraft)

      git(dir, ['update-index', '--assume-unchanged', SETTINGS_SOURCE_FILES[0]])
      expect(git(dir, ['status', '--porcelain'])).toBe('')
      const hidden = syncOpsSettingsSource({ targetDir: dir, write: true })
      expect(hidden.blocked.some(b => b.reason === 'git-dirty')).toBe(true)
      expect(readFileSync(managedFile, 'utf8')).toBe(localDraft)
      git(dir, ['update-index', '--no-assume-unchanged', SETTINGS_SOURCE_FILES[0]])

      // 已暂存本地改动
      git(dir, ['add', SETTINGS_SOURCE_FILES[0]])
      const staged = syncOpsSettingsSource({ targetDir: dir, appName: OPS_APP_NAME, write: true })
      expect(staged.ok).toBe(false)
      expect(staged.wrote).toBe(false)
      expect(staged.blocked.some((b) => b.reason === 'git-dirty')).toBe(true)
      expect(readFileSync(managedFile, 'utf8')).toBe(localDraft)

      // 恢复受管文件，仅修改无关文件 -> 同样要求 Git 干净
      git(dir, ['restore', '--source=HEAD', '--staged', '--worktree', '--', SETTINGS_SOURCE_FILES[0]])
      writeFileSync(join(dir, 'README.md'), '# dirty unrelated\n', 'utf8')
      const unrelatedDirty = syncOpsSettingsSource({
        targetDir: dir,
        appName: OPS_APP_NAME,
        write: true,
      })
      expect(unrelatedDirty.ok).toBe(false)
      expect(unrelatedDirty.blocked.some((b) => b.reason === 'git-dirty')).toBe(true)
    })

    // 3) 被 .gitignore 隐藏的本地受管文件（未纳入 HEAD）同样拒绝覆盖
    withTempDir((dir) => {
      initGitRepo(dir)
      writeFileSync(join(dir, '.gitignore'), `${SETTINGS_SOURCE_FILES[0]}\n`, 'utf8')
      commitAll(dir, 'ignore one managed file')

      const ignoredFile = join(dir, ...SETTINGS_SOURCE_FILES[0].split('/'))
      mkdirSync(dirname(ignoredFile), { recursive: true })
      const localContent = '// gitignored local file\n'
      writeFileSync(ignoredFile, localContent, 'utf8')

      const res = syncOpsSettingsSource({ targetDir: dir, appName: OPS_APP_NAME, write: true })
      expect(res.ok).toBe(false)
      expect(res.wrote).toBe(false)
      expect(res.blocked.some((b) => b.reason === 'untracked-local-file')).toBe(true)
      expect(readFileSync(ignoredFile, 'utf8')).toBe(localContent)
      // 先核验全部后写：其他两份缺失文件也不得被创建
      expect(existsSync(join(dir, ...SETTINGS_SOURCE_FILES[1].split('/')))).toBe(false)
      expect(existsSync(join(dir, ...SETTINGS_SOURCE_FILES[2].split('/')))).toBe(false)
    })
  })

  it('拒绝软链接/目录连接点、非普通文件，且先核验全部后写（任一失败则零写入）', () => {
    // 1) 目标文件路径被目录顶替（非普通文件）-> 其余两份缺失文件不得被写入
    withTempDir((dir) => {
      initGitRepo(dir)
      writeFileSync(join(dir, 'README.md'), '# init\n', 'utf8')
      commitAll(dir, 'init')

      const dirAsFile = join(dir, ...SETTINGS_SOURCE_FILES[1].split('/'))
      mkdirSync(dirAsFile, { recursive: true })

      const res = syncOpsSettingsSource({ targetDir: dir, appName: OPS_APP_NAME, write: true })
      expect(res.ok).toBe(false)
      expect(res.wrote).toBe(false)
      expect(res.blocked.some((b) => b.reason === 'not-a-regular-file')).toBe(true)
      expect(res.blocked.every((b) => b.reason !== 'git-dirty')).toBe(true)
      expect(existsSync(join(dir, ...SETTINGS_SOURCE_FILES[0].split('/')))).toBe(false)
      expect(existsSync(join(dir, ...SETTINGS_SOURCE_FILES[2].split('/')))).toBe(false)
    })

    // 2) 父目录路径被普通文件顶替（server 为普通文件）-> 其余文件不得被写入
    withTempDir((dir) => {
      initGitRepo(dir)
      writeFileSync(join(dir, 'server'), 'not a directory\n', 'utf8')
      commitAll(dir, 'server is a file')

      const res = syncOpsSettingsSource({ targetDir: dir, appName: OPS_APP_NAME, write: true })
      expect(res.ok).toBe(false)
      expect(res.wrote).toBe(false)
      expect(res.blocked.some((b) => b.reason === 'parent-not-a-directory')).toBe(true)
      expect(res.blocked.every((b) => b.reason !== 'git-dirty')).toBe(true)
      expect(existsSync(join(dir, ...SETTINGS_SOURCE_FILES[0].split('/')))).toBe(false)
      expect(existsSync(join(dir, ...SETTINGS_SOURCE_FILES[1].split('/')))).toBe(false)
    })

    // 3) 父目录或目标文件路径为软链接/目录连接点 -> 检出 symlink-not-allowed 且零写入
    withTempDir((dir) => {
      withTempDir((outsideDir) => {
        initGitRepo(dir)
        writeFileSync(join(dir, 'README.md'), '# init\n', 'utf8')
        commitAll(dir, 'init')

        mkdirSync(join(dir, 'src'), { recursive: true })
        createDirSymlinkOrJunction(outsideDir, join(dir, 'src', 'components'))

        const check = checkOpsSettingsSource({ targetDir: dir, appName: OPS_APP_NAME })
        expect(check.ok).toBe(false)
        expect(check.files[0].reason).toBe('symlink-not-allowed')

        const sync = syncOpsSettingsSource({ targetDir: dir, appName: OPS_APP_NAME, write: true })
        expect(sync.ok).toBe(false)
        expect(sync.wrote).toBe(false)
        expect(sync.blocked.some((b) => b.reason === 'symlink-not-allowed')).toBe(true)
        // 外部目录及第三份文件均不得写入
        expect(existsSync(join(outsideDir, 'SettingsModal.tsx'))).toBe(false)
        expect(existsSync(join(dir, ...SETTINGS_SOURCE_FILES[2].split('/')))).toBe(false)
      })
    })

    withTempDir((dir) => {
      withTempDir((outsideDir) => {
        initGitRepo(dir)
        writeFileSync(join(dir, 'README.md'), '# init\n', 'utf8')
        commitAll(dir, 'init')

        mkdirSync(join(dir, 'src', 'components'), { recursive: true })
        createDirSymlinkOrJunction(outsideDir, join(dir, ...SETTINGS_SOURCE_FILES[0].split('/')))

        const sync = syncOpsSettingsSource({ targetDir: dir, appName: OPS_APP_NAME, write: true })
        expect(sync.ok).toBe(false)
        expect(sync.wrote).toBe(false)
        expect(sync.blocked.some((b) => b.reason === 'symlink-not-allowed')).toBe(true)
        expect(existsSync(join(dir, ...SETTINGS_SOURCE_FILES[1].split('/')))).toBe(false)
        expect(existsSync(join(dir, ...SETTINGS_SOURCE_FILES[2].split('/')))).toBe(false)
      })
    })
  })

  it('CLI 正常输出与 JSON 输出脱敏，不泄露本地绝对路径与源码内容', () => {
    const out: string[] = []
    const err: string[] = []
    const code = runSettingsSourceCli(['check', '--json'], {
      targetDir: REPO_ROOT,
      appName: OPS_APP_NAME,
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
    })
    expect(code).toBe(0)
    expect(err).toEqual([])
    const raw = out.join('\n')
    expect(raw).not.toContain(REPO_ROOT)
    expect(raw).not.toContain('export function')
    const parsed = JSON.parse(raw)
    expect(parsed.ok).toBe(true)
    expect(parsed.summary).toEqual({ total: 3, ok: 3, missing: 0, modified: 0 })
  })
})
