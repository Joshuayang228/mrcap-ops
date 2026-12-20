import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { appendUsage, readUsage, summarizeUsage } from '../server/usage-ledger'
import { estimate } from '../src/components/UsagePanel'

it('并发写入、隔离目录、缺失用量与损坏保护', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ledger-'))
  const file = join(dir, 'usage.json')
  try {
    const report = {
      provider: 'openai' as const, model: 'test', ok: true, durationMs: 100,
      failoverUsed: false, prompt: 'private-content',
      usage: { promptTokens: 10, completionTokens: 2, cacheReadTokens: 4 },
    }
    await Promise.all(Array.from({ length: 12 }, (_, i) => appendUsage({ ...report, caller: String(i) }, dir)))
    await appendUsage({ ...report, usage: null, ok: false }, dir)
    expect(await summarizeUsage(dir)).toMatchObject({ requests: 13, failures: 1, promptTokens: 120, completionTokens: 24 })
    expect(await readFile(file, 'utf8')).not.toContain('private-content')
    const rows = await readUsage(dir)
    expect(estimate(rows[0], ['1','2','0.5',''])).toBeCloseTo(0.000012, 9)
    expect(estimate(rows[0], ['1','2','',''])).toBeNull()
    expect(estimate(rows[12], ['1','2','3','4'])).toBeNull()
    await writeFile(file, '{}')
    await expect(appendUsage(report, dir)).rejects.toThrow()
    expect(await readFile(file, 'utf8')).toBe('{}')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
