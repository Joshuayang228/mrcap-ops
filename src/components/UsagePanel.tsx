import { useEffect, useState } from 'react'
import { ActionButton, InlineNotice, SelectField, TextField } from 'mrcap-ui'
import type { UsageRecord } from '../../server/usage-ledger'

const fields = ['输入', '输出', '缓存读取', '缓存写入']
const keyOf = (r: UsageRecord) => r.provider + ' / ' + r.model
const dateOf = (d: Date) => d.toLocaleDateString('sv-SE')
const format = (n: number) => n.toLocaleString()
const storage = 'usage-rates-v1:'

function loadRates(key: string): string[] {
  try {
    const rates = JSON.parse(localStorage.getItem(storage + key) ?? 'null')
    if (Array.isArray(rates) && rates.length === 4 && rates.every(x => typeof x === 'string')) return rates
  } catch { /* 存储受限时仍可浏览记录 */ }
  return ['', '', '', '']
}

// 输入总量已经包含缓存。按当前浏览器的单价重算，缺失用量或价格时跳过并注明覆盖率。
export function estimate(row: UsageRecord, rates: string[]) {
  if (!row.usage) return null
  const { promptTokens, completionTokens, cacheReadTokens = 0, cacheCreationTokens = 0 } = row.usage
  const counts = [promptTokens - cacheReadTokens - cacheCreationTokens, completionTokens, cacheReadTokens, cacheCreationTokens]
  let sum = 0
  for (const [i, count] of counts.entries()) {
    if (!count) continue
    const rate = Number(rates[i])
    if (count < 0 || !rates[i]?.trim() || !Number.isFinite(rate) || rate < 0) return null
    sum += count * rate
  }
  return sum / 1_000_000
}

export function UsagePanel() {
  const [records, setRecords] = useState<UsageRecord[]>([])
  const [status, setStatus] = useState('loading')
  const [refresh, reload] = useState(0)
  const [date, setDate] = useState(dateOf(new Date()))
  const [caller, setCaller] = useState('')
  const [model, setModel] = useState('')
  const [rates, setRates] = useState<string[]>([])
  const [note, setNote] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    setStatus('loading')
    fetch('/api/usage/records', { signal: controller.signal }).then(async res => {
      const data = await res.json()
      if (!res.ok || !Array.isArray(data)) throw new Error()
      if (!controller.signal.aborted) {
        setRecords(data)
        setStatus('ready')
      }
    }).catch(() => { if (!controller.signal.aborted) setStatus('error') })
    return () => controller.abort()
  }, [refresh])

  const rows = records.filter(r => (!date || dateOf(new Date(r.timestamp)) === date)
    && (!caller || r.caller === caller) && (!model || keyOf(r) === model)).reverse()
  const known = rows.filter(r => r.usage)
  const input = known.reduce((n, r) => n + r.usage!.promptTokens, 0)
  const output = known.reduce((n, r) => n + r.usage!.completionTokens, 0)
  const cache = known.reduce((n, r) => n + (r.usage!.cacheReadTokens ?? 0) + (r.usage!.cacheCreationTokens ?? 0), 0)
  const prices = new Map([...new Set(rows.map(keyOf))].map(k => [k, loadRates(k)]))
  const costs = known.map(r => estimate(r, prices.get(keyOf(r))!)).filter(v => v !== null)
  const models = [...new Set(records.map(keyOf))]
  const muted = { color: 'var(--text-muted)' }

  return <section className="min-w-0 space-y-3 text-[length:var(--type-caption)]">
    <div className="flex items-center justify-between">
      <h3 className="font-semibold text-[length:var(--type-body)]">模型用量</h3>
      <ActionButton onClick={() => reload(n => n + 1)}>刷新</ActionButton>
    </div>
    {status === 'error' ? <InlineNotice tone="danger">读取失败，请检查本地服务及账本文件。</InlineNotice>
      : status === 'loading' ? <p>读取中…</p> : !records.length ? <p>暂无模型调用记录</p> : <>
      <div className="grid grid-cols-2 gap-2">
        <SelectField aria-label="统计日期" value={date} onChange={e => setDate(e.target.value)}>
          <option value="">全部日期</option>
          {[...new Set([dateOf(new Date()), ...records.map(r => dateOf(new Date(r.timestamp)))])].sort().reverse()
            .map(d => <option key={d} value={d}>{d === dateOf(new Date()) ? '今日' : d}</option>)}
        </SelectField>
        <SelectField aria-label="调用来源" value={caller} onChange={e => setCaller(e.target.value)}>
          <option value="">全部功能</option>
          {[...new Set(records.map(r => r.caller))].map(c => <option key={c}>{c}</option>)}
        </SelectField>
      </div>
      <SelectField aria-label="统计模型" value={model} onChange={e => {
        setModel(e.target.value)
        setRates(loadRates(e.target.value))
        setNote('')
      }}>
        <option value="">全部模型</option>
        {models.map(m => <option key={m}>{m}</option>)}
      </SelectField>
      <div className="grid grid-cols-3 gap-2 text-center tabular-nums">
        {[['调用', rows.length], ['已报 Token', known.length ? format(input + output) : '—'], ['失败', rows.filter(r => !r.ok).length]].map(([label, value]) =>
          <div key={label} className="min-w-0"><div className="break-all text-lg font-semibold">{value}</div><span style={muted}>{label}</span></div>)}
      </div>
      {known.length > 0 && <p>输入 {format(input)}（含缓存 {format(cache)}） · 输出 {format(output)}</p>}
      {known.length < rows.length && <p style={muted}>{rows.length - known.length} 次未返回用量，已从 Token 统计中排除</p>}
      {costs.length > 0 && <p>预估 ¥{costs.reduce((a,b) => a+b, 0).toFixed(6)} · 覆盖 {costs.length}/{rows.length} 次</p>}
      <details>
        <summary className="cursor-pointer">估算单价 · 元 / 百万 Token</summary>
        {model ? <div className="mt-2 space-y-2">
          <div className="grid grid-cols-2 gap-2">{fields.map((label, i) => <label key={label}>{label}
            <TextField type="number" min="0" step="any" value={rates[i] ?? ''} onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
              const v = e.target.value
              setRates(prev => prev.map((x,j) => i === j ? v : x))
              setNote('')
            }} />
          </label>)}</div>
          <ActionButton onClick={() => {
            try {
              if (rates.some(r => Number(r) < 0 || !Number.isFinite(Number(r)))) return setNote('单价需为非负数')
              localStorage.setItem(storage + model, JSON.stringify(rates))
              setNote('单价已保存到此浏览器')
              reload(n => n + 1)
            } catch { setNote('保存失败，请检查浏览器权限') }
          }}>单独保存单价</ActionButton> {note}
          <p style={muted}>留空表示未知。历史费用按当前单价重算，仅供参考。</p>
        </div> : <p className="mt-2">请先选择一个模型。</p>}
      </details>
      <details>
        <summary className="cursor-pointer">最近调用（最多 8 条）</summary>
        {rows.slice(0,8).map((r,i) => <div key={i} className="mt-2 break-words">
          {new Date(r.timestamp).toLocaleString()} · {r.caller} · {r.ok ? '成功' : r.errorCode ?? '失败'}
          <div style={muted}>{keyOf(r)} · {r.durationMs} ms · {r.usage ? format(r.usage.promptTokens + r.usage.completionTokens) + ' Token' : '未上报'}{r.failoverUsed && ' · 已切备用'}</div>
        </div>)}
      </details>
    </>}
    <p style={muted}>本机保留最近 2,000 条生成调用。按本地日期统计，不含连接测试和语音服务。</p>
  </section>
}
