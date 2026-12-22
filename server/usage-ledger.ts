import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { UsageReport } from 'mrcap-llm'
import { z } from 'zod'
import { DEFAULT_DATA_DIR, writeJsonAtomic } from './json-store.js'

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
const queues = new Map<string, Promise<void>>()

async function load(file: string) {
  try {
    return record.array().parse(JSON.parse(await readFile(file, 'utf8')))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

// 原子替换不能防止两个请求读到同一旧版本。单进程内按文件串行，失败不阻塞后续请求。
export function appendUsage(report: UsageReport, dir = DEFAULT_DATA_DIR) {
  const file = resolve(dir, 'usage.json')
  const timestamp = new Date().toISOString()
  const tail: Promise<void> = (queues.get(file) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const records = await load(file)
    records.push(record.parse({ ...report, timestamp }))
    await writeJsonAtomic(file, records.slice(-2000))
  }).finally(() => {
    if (queues.get(file) === tail) queues.delete(file)
  })
  queues.set(file, tail)
  return tail
}

export function observeUsage(dir: string) {
  return (report: UsageReport) => appendUsage(report, dir).catch(() => {
    console.warn('本地用量写入失败，请检查账本格式和目录权限')
  })
}

export async function readUsage(dir = DEFAULT_DATA_DIR) {
  const file = resolve(dir, 'usage.json')
  await queues.get(file)
  return load(file)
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
