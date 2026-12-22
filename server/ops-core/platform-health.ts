import { lstat, readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import type { ProductItem } from '../../shared/ops-types.js'
import { resolveWorkspacePath } from './workspace.js'

const packages = ['mrcap-ui', 'mrcap-llm', 'mrcap-kit', 'mrcap-data', 'mrcap-eval', 'mrcap-ops'] as const
const id = z.string().regex(/^[a-z0-9-]+$/)
const policy = z.array(z.object({
  project: id, dependency: z.enum(packages),
  required: z.array(z.string().regex(/^[\w.-]{1,64}$/)).default([]),
  evidence: z.object({
    commit: z.string().regex(/^[a-f0-9]{40}$/),
    passed: z.boolean(),
    capabilities: z.array(z.string()),
  }).optional(),
}))
const manifest = z.object({
  dependencies: z.record(z.string(), z.string()).default({}),
  devDependencies: z.record(z.string(), z.string()).default({}),
  optionalDependencies: z.record(z.string(), z.string()).default({}),
  peerDependencies: z.record(z.string(), z.string()).default({}),
})

// 只读取登记根目录下的固定文件，不运行消费仓脚本，不输出原始依赖地址。
async function readJson(root: string, name: string) {
  if (!root || !isAbsolute(root)) throw Error('unavailable')
  const file = resolveWorkspacePath(root, name)
  const info = await lstat(file)
  if (!info.isFile() || info.size > 1024 * 1024) throw Error('invalid')
  return JSON.parse(await readFile(file, 'utf8')) as unknown
}

function version(value = '') {
  return /^v?(\d{1,8}\.\d{1,8}\.\d{1,8})$/.exec(value)?.[1] ?? ''
}
function compare(a: string, b: string) {
  const right = b.split('.').map(Number)
  return a.split('.').map(Number).reduce((diff, n, i) => diff || n - right[i], 0)
}

interface Source {
  product: ProductItem
  tag: string
  release: string
  head: string
  dirty: boolean
}

export async function checkHealth(workspace: string, sources: Source[]) {
  let rules: z.infer<typeof policy> = []
  let invalidPolicy = false
  try {
    rules = policy.parse(await readJson(workspace, 'platform-health.json'))
    if (new Set(rules.map(r => r.project + '/' + r.dependency)).size !== rules.length ||
        rules.some(r => !sources.some(s => s.product.id === r.project))) invalidPolicy = true
  } catch (err) {
    invalidPolicy = (err as NodeJS.ErrnoException).code !== 'ENOENT'
  }

  const targets = new Map(packages.map(name => {
    const platform = sources.find(s => s.product.category === 'platform' &&
      (s.product.id === name || s.product.repo.split('/').at(-1) === name))
    const versions = [version(platform?.tag), version(platform?.release)].filter(Boolean).sort(compare)
    return [name, versions.at(-1) ?? ''] as const
  }))
  const results = await Promise.all(sources.map(async ({ product, head, dirty }) => {
    let deps: Record<string, string> = {}
    let readable = false
    try {
      const pkg = manifest.parse(await readJson(product.localPath, 'package.json'))
      deps = { ...pkg.peerDependencies, ...pkg.devDependencies, ...pkg.dependencies, ...pkg.optionalDependencies }
      readable = true
    } catch { /* 未登记目录、非 Node 项目和坏文件均不推断缺失 */ }
    const rows = packages.flatMap(dependency => {
      const rule = rules.find(r => r.project === product.id && r.dependency === dependency)
      const spec = deps[dependency]
      if (spec === undefined && !rule) return []
      const target = targets.get(dependency) ?? ''
      const current = version(spec?.split('#').at(-1))
      const state = !readable ? '无法读取' : spec === undefined ? '未接入'
        : !current ? '版本不确定' : !target ? '缺少基线'
        : compare(current, target) < 0 ? '落后' : current === target ? '对齐' : '领先'
      const evidence = rule?.evidence
      const fresh = evidence && !dirty && evidence.commit === head
      const missing = fresh ? rule.required.filter(c => !evidence.capabilities.includes(c)) : []
      const regression = !evidence ? '未验证' : !fresh ? '待复验' : evidence.passed ? '通过' : '失败'
      return [{ project: product.id, dependency, current, target, state, regression, missing }]
    })
    return { project: product.id, readable, rows }
  }))
  const rows = results.flatMap(result => result.rows)
  return {
    rows, invalidPolicy,
    unreadable: results.filter(r => !r.readable).map(r => r.project),
    behind: rows.filter(r => r.state === '落后').length,
    gaps: rows.filter(r => r.state === '未接入' || r.missing.length).length,
    failed: rows.filter(r => r.regression === '失败').length,
    unverified: rows.filter(r => ['未验证', '待复验'].includes(r.regression)).length,
  }
}
