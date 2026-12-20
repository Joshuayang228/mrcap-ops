import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { auditMrcapLlm, formatMrcapLlmGateViolations } from 'mrcap-llm/gate'
import { auditMrcapUi, formatMrcapGateViolations } from 'mrcap-ui/gate'
import { readAppData, resolveSafeDataPath, writeAppData } from '../server/json-store.js'

describe('中台双 AST 门禁与原子存储不变量', () => {
  it('前端源码通过 mrcap-ui/gate 全部 18 条 AST 门禁', () => {
    const violations = auditMrcapUi({ srcDir: 'src', cssPath: 'src/index.css' })
    expect(formatMrcapGateViolations(violations)).toBe('')
  })

  it('服务端源码通过 mrcap-llm/gate 全部安全门禁', () => {
    const violations = auditMrcapLlm({ srcDir: 'server' })
    expect(formatMrcapLlmGateViolations(violations)).toBe('')
  })

  it('原子存储拦截路径穿越并支持读写往返', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mrcap-kit-store-'))
    try {
      expect(() => resolveSafeDataPath(dir, '..', 'evil.json')).toThrow()
      const saved = await writeAppData(
        {
          version: 1,
          updatedAt: new Date().toISOString(),
          notes: [{ id: 'n1', title: '首条记录', content: '测试内容', createdAt: new Date().toISOString() }],
        },
        dir,
      )
      const loaded = await readAppData(dir)
      expect(loaded.notes).toEqual(saved.notes)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
