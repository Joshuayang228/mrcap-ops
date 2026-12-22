import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { ProductItemSchema } from '../shared/ops-types'
import { checkHealth } from '../server/ops-core/platform-health'

it('依赖按数字排序，回归证据只适用于匹配的干净提交', async () => {
  const root = await mkdtemp(join(tmpdir(), 'health-'))
  try {
    const app = { product: ProductItemSchema.parse({ id: 'app', name: 'App', localPath: root }),
      head: 'a'.repeat(40), dirty: false, release: '', tag: '' }
    const platform = { ...app, tag: 'v0.10.1', release: 'v0.9.2',
      product: ProductItemSchema.parse({ id: 'mrcap-ui', category: 'platform', name: 'UI' }) }
    await writeFile(join(root, 'package.json'), JSON.stringify({
      devDependencies: { 'mrcap-eval': '^1.0.0' },
      dependencies: { 'mrcap-ui': 'github:example/mrcap-ui#v0.9.2', 'mrcap-data': 'file:private' },
    }))
    await writeFile(join(root, 'platform-health.json'), JSON.stringify([
      { project: 'app', dependency: 'mrcap-ui', required: ['gate', 'touch'],
        evidence: { commit: app.head, passed: false, capabilities: ['gate'] } },
      { project: 'app', dependency: 'mrcap-llm' },
    ]))
    const health = await checkHealth(root, [app, platform])
    expect(health).toMatchObject({ behind: 1, gaps: 2, failed: 1, invalidPolicy: false, unreadable: ['mrcap-ui'] })
    expect(health.rows[0]).toMatchObject({ target: '0.10.1', missing: ['touch'], regression: '失败' })
    expect(health.rows[1].state).toBe('未接入')
    expect(health.rows[2].state).toBe('版本不确定')
    expect(JSON.stringify(health)).not.toContain('private')
    for (const update of [{ dirty: true }, { head: 'b'.repeat(40) }]) {
      const stale = await checkHealth(root, [{ ...app, ...update }, platform])
      expect(stale.rows[0]).toMatchObject({ regression: '待复验', missing: [] })
      expect(stale.failed).toBe(0)
    }
    await writeFile(join(root, 'platform-health.json'), '{')
    expect((await checkHealth(root, [app])).invalidPolicy).toBe(true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
