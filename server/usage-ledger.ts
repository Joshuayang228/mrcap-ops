import { createJsonLog } from 'mrcap-data/json'
import { resolve } from 'node:path'
import type { UsageReport } from 'mrcap-llm'
import { z } from 'zod'
import { DEFAULT_DATA_DIR } from './json-store.js'

const count = z.number().int().nonnegative()
// 白名单同时约束写盘和历史文件回读，避免透传调用方额外附带的上下文。
const record = z.object({
  timestamp: z.iso.datetime(),
  provider: z.string(),
  vendor: z.enum(['DeepSeek', 'OpenAI', 'Google', 'Anthropic', '自定义服务'])
    .or(z.literal('custom').transform(() => '自定义服务' as const)).optional(),
  media: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('tts'), characters: count }),
    z.object({ kind: z.literal('stt'), bytes: count }),
  ]).optional(),
  model: z.string(),
  caller: z.string().default('未分类'),
  durationMs: count,
  firstTokenMs: count.optional(),
  ok: z.boolean(),
  errorCode: z.string().optional(),
  failoverUsed: z.boolean(),
  usage: z.object({
    promptTokens: count,
    completionTokens: count,
    cacheReadTokens: count.optional(),
    cacheCreationTokens: count.optional(),
  }).nullable(),
})
export type UsageRecord = z.infer<typeof record>
function ledger(dir: string) {
  return createJsonLog(resolve(dir, 'usage.json'), 2000, value => record.parse(value))
}

export function appendUsage(report: UsageReport, dir = DEFAULT_DATA_DIR) {
  return ledger(dir).append({ ...report, timestamp: new Date().toISOString() })
}

export function observeUsage(dir: string) {
  return (report: UsageReport) => appendUsage(report, dir).catch(() => {
    console.warn('本地用量写入失败，请检查账本格式和目录权限')
  })
}

export async function readUsage(dir = DEFAULT_DATA_DIR) {
  return ledger(dir).read()
}

export async function summarizeUsage(dir = DEFAULT_DATA_DIR) {
  const records = await readUsage(dir)
  const now = new Date()
  const start = new Date(now)
  start.setHours(0, 0, 0, 0)
  const today = records.filter(row => new Date(row.timestamp) >= start && new Date(row.timestamp) <= now)
  const successes = today.filter(r => r.ok).length
  return {
    from: start.toISOString(), to: now.toISOString(),
    requests: today.length, successes, failures: today.length - successes,
    promptTokens: today.reduce((n, r) => n + (r.usage?.promptTokens ?? 0), 0),
    completionTokens: today.reduce((n, r) => n + (r.usage?.completionTokens ?? 0), 0),
    cacheTokens: today.reduce((n, r) => n + (r.usage?.cacheReadTokens ?? 0) + (r.usage?.cacheCreationTokens ?? 0), 0),
    recent: today.slice(-8).reverse(),
  }
}
