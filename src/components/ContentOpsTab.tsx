import { useCallback, useEffect, useState, type ChangeEvent } from 'react'
import { CheckCircle2, Copy, Sparkles, Wand2 } from 'lucide-react'
import {
  ActionButton,
  Badge,
  CheckboxField,
  EmptyState,
  SelectField,
  SurfaceCard,
  TextField,
  useToast,
} from 'mrcap-ui'
import type { ContentItem, ContentLintResult, OpsBriefing } from '../../shared/ops-types'

interface ContentOpsTabProps {
  briefing: OpsBriefing
  onChanged: () => void
}

const CHANNEL_OPTIONS = [
  { id: 'wechat-moments', label: '微信朋友圈' },
  { id: 'jike', label: '即刻' },
  { id: 'xiaohongshu', label: '小红书' },
  { id: 'wechat-mp', label: '公众号' },
  { id: 'v2ex', label: 'V2EX' },
  { id: 'github-release', label: 'GitHub Release' },
  { id: 'x', label: 'X' },
]

export function ContentOpsTab({ briefing, onChanged }: ContentOpsTabProps) {
  const { toast } = useToast()
  const [productId, setProductId] = useState(briefing.products[0]?.product.id ?? '')
  const [channels, setChannels] = useState<string[]>(['wechat-moments', 'jike', 'github-release'])
  const [topic, setTopic] = useState('')
  const [releaseNotes, setReleaseNotes] = useState('')
  const [generating, setGenerating] = useState(false)

  const [items, setItems] = useState<ContentItem[]>([])
  const [lints, setLints] = useState<Record<string, ContentLintResult>>({})
  const [updatingId, setUpdatingId] = useState<string | null>(null)

  const loadItems = useCallback(async () => {
    try {
      const res = await fetch('/api/ops/content')
      if (!res.ok) return
      const data = (await res.json()) as { items?: ContentItem[] }
      setItems(data.items ?? [])
    } catch {
      // ignore transient network errors
    }
  }, [])

  useEffect(() => {
    void loadItems()
  }, [loadItems])

  function toggleChannel(ch: string) {
    setChannels((prev) => (prev.includes(ch) ? prev.filter((x) => x !== ch) : [...prev, ch]))
  }

  async function handleGenerate() {
    if (!productId || channels.length === 0) return
    setGenerating(true)
    try {
      const res = await fetch('/api/ops/content/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productId,
          channels,
          topic: topic.trim() || undefined,
          releaseNotes: releaseNotes.trim() || undefined,
        }),
      })
      const data = (await res.json()) as {
        summary?: string
        error?: string
        data?: { lints?: Record<string, ContentLintResult> }
      }
      if (!res.ok) {
        toast(data.error || 'AI 生成失败，请确认已在设置中配置模型 API Key', 'error')
        return
      }
      if (data.data?.lints) {
        setLints((prev) => ({ ...prev, ...data.data?.lints }))
      }
      toast(data.summary || '已生成渠道草稿', 'success')
      await loadItems()
      onChanged()
    } catch {
      toast('无法连接本地服务端', 'error')
    } finally {
      setGenerating(false)
    }
  }

  async function handleLint(item: ContentItem) {
    try {
      const res = await fetch('/api/ops/content/lint', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: `${item.title}\n${item.body}` }),
      })
      if (!res.ok) return
      const lint = (await res.json()) as ContentLintResult
      setLints((prev) => ({ ...prev, [item.id]: lint }))
      toast(lint.passed ? `去 AI 味体检通过（${lint.score} 分）` : `命中 ${lint.hits.length} 处 AI 腔`, lint.passed ? 'success' : 'warning')
    } catch {
      toast('体检请求失败', 'error')
    }
  }

  async function handleCopy(item: ContentItem) {
    try {
      await navigator.clipboard.writeText(`${item.title}\n\n${item.body}`)
      toast('已复制草稿正文', 'success')
    } catch {
      toast('复制失败，请手动选中复制', 'error')
    }
  }

  async function handleMarkStatus(item: ContentItem, status: 'approved' | 'published') {
    setUpdatingId(item.id)
    try {
      const res = await fetch(`/api/ops/content/${encodeURIComponent(item.id)}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      })
      if (!res.ok) {
        toast('更新草稿状态失败', 'error')
        return
      }
      toast(status === 'published' ? '已标记为已发布' : '已标记为审阅通过', 'success')
      await loadItems()
      onChanged()
    } finally {
      setUpdatingId(null)
    }
  }

  return (
    <div className="space-y-5">
      <SurfaceCard className="space-y-4 p-4">
        <div>
          <h2 className="text-[length:var(--type-title)] font-semibold" style={{ color: 'var(--text-primary)' }}>
            多渠道宣发工厂（自动读取本地 Git 提交 + 工作区去 AI 味规范）
          </h2>
          <p className="text-[length:var(--type-caption)]" style={{ color: 'var(--text-muted)' }}>
            选定产品与目标平台，一键经 mrcap-llm 产出差异化草稿并执行去 AI 味体检。
          </p>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <span className="text-[length:var(--type-caption)]" style={{ color: 'var(--text-secondary)' }}>
              目标产品
            </span>
            <SelectField
              aria-label="选择目标产品"
              value={productId}
              onChange={(e: ChangeEvent<HTMLSelectElement>) => setProductId(e.target.value)}
            >
              {briefing.products.map(({ product }) => (
                <option key={product.id} value={product.id}>
                  {product.name}（{product.id}）
                </option>
              ))}
            </SelectField>
          </div>
          <div className="space-y-1">
            <span className="text-[length:var(--type-caption)]" style={{ color: 'var(--text-secondary)' }}>
              本次主题（可选）
            </span>
            <TextField
              value={topic}
              onChange={(e: ChangeEvent<HTMLInputElement>) => setTopic(e.target.value)}
              placeholder="例如：v0.1.7 新增离线日程与自定义角色包"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <span className="text-[length:var(--type-caption)]" style={{ color: 'var(--text-secondary)' }}>
            目标渠道
          </span>
          <div className="flex flex-wrap gap-3">
            {CHANNEL_OPTIONS.map((ch) => (
              <CheckboxField
                key={ch.id}
                label={ch.label}
                checked={channels.includes(ch.id)}
                onChange={() => toggleChannel(ch.id)}
              />
            ))}
          </div>
        </div>

        <TextField
          multiline
          rows={2}
          value={releaseNotes}
          onChange={(e: ChangeEvent<HTMLTextAreaElement>) => setReleaseNotes(e.target.value)}
          placeholder="可选：补充关键卖点、踩坑故事或想重点强调的变化…"
        />

        <div className="flex justify-end">
          <ActionButton
            variant="solid"
            tone="accent"
            busy={generating}
            busyLabel="生成中…"
            disabled={!productId || channels.length === 0}
            onClick={() => void handleGenerate()}
          >
            <Sparkles size={14} />
            <span>AI 生成 {channels.length} 份渠道草稿</span>
          </ActionButton>
        </div>
      </SurfaceCard>

      <SurfaceCard className="space-y-3 p-4">
        <h2 className="text-[length:var(--type-title)] font-semibold" style={{ color: 'var(--text-primary)' }}>
          内容草稿箱（{items.length}）
        </h2>

        {items.length === 0 ? (
          <EmptyState
            title="暂无内容草稿"
            description="在上方点击 AI 生成，或让外部 Agent 通过 MCP 工具 ops_save_content_draft 写入草稿。"
          />
        ) : (
          <div className="space-y-3">
            {items.map((item) => {
              const lint = lints[item.id]
              return (
                <div
                  key={item.id}
                  className="space-y-2 rounded-[var(--radius-md)] border p-3.5"
                  style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-primary)' }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone="accent">{item.channel}</Badge>
                      <Badge tone="neutral">{item.productId}</Badge>
                      <Badge tone={item.status === 'published' ? 'success' : item.status === 'approved' ? 'accent' : 'warning'}>
                        {item.status === 'published' ? '已发布' : item.status === 'approved' ? '已审阅' : '草稿'}
                      </Badge>
                      {lint ? (
                        <Badge tone={lint.passed ? 'success' : 'warning'}>
                          {lint.passed ? `去 AI 味 ${lint.score}分` : `命中 ${lint.hits.length} 处 AI 腔`}
                        </Badge>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <ActionButton variant="plain" size="sm" onClick={() => void handleLint(item)}>
                        <Wand2 size={13} />
                        <span>AI 味体检</span>
                      </ActionButton>
                      <ActionButton variant="plain" size="sm" onClick={() => void handleCopy(item)}>
                        <Copy size={13} />
                        <span>复制</span>
                      </ActionButton>
                      {item.status !== 'published' ? (
                        <ActionButton
                          variant="default"
                          size="sm"
                          busy={updatingId === item.id}
                          onClick={() => void handleMarkStatus(item, 'published')}
                        >
                          <CheckCircle2 size={13} />
                          <span>标为已发</span>
                        </ActionButton>
                      ) : null}
                    </div>
                  </div>
                  <div className="text-[length:var(--type-body)] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {item.title}
                  </div>
                  <div
                    className="whitespace-pre-wrap text-[length:var(--type-caption)] leading-relaxed"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    {item.body}
                  </div>
                  {lint && lint.hits.length > 0 ? (
                    <div className="text-[length:var(--type-meta)]" style={{ color: 'var(--warning)' }}>
                      建议替换：{lint.hits.map((h) => `${h.phrase}（${h.reason}）`).join('；')}
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>
        )}
      </SurfaceCard>
    </div>
  )
}
