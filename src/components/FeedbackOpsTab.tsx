import { useCallback, useEffect, useState, type ChangeEvent } from 'react'
import { Download, FilePlus2, Plus, Sparkles } from 'lucide-react'
import {
  ActionButton,
  Badge,
  EmptyState,
  SelectField,
  SurfaceCard,
  TextField,
  useToast,
} from 'mrcap-ui'
import type { FeedbackCategory, FeedbackItem, OpsBriefing } from '../../shared/ops-types'

interface FeedbackOpsTabProps {
  briefing: OpsBriefing
  onChanged: () => void
  onOpenProposals: () => void
}

const CATEGORY_META: Record<FeedbackCategory, { label: string; tone: 'danger' | 'accent' | 'success' | 'neutral' }> = {
  bug: { label: 'Bug', tone: 'danger' },
  idea: { label: '需求想法', tone: 'accent' },
  praise: { label: '正向反馈', tone: 'success' },
  question: { label: '使用疑问', tone: 'neutral' },
}

export function FeedbackOpsTab({ briefing, onChanged, onOpenProposals }: FeedbackOpsTabProps) {
  const { toast } = useToast()
  const [items, setItems] = useState<FeedbackItem[]>([])
  const [productId, setProductId] = useState(briefing.products[0]?.product.id ?? '')
  const [source, setSource] = useState('wechat')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [syncingIssues, setSyncingIssues] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [replies, setReplies] = useState<Record<string, string>>({})

  const loadItems = useCallback(async () => {
    try {
      const res = await fetch('/api/ops/feedback')
      if (!res.ok) return
      const data = (await res.json()) as { items?: FeedbackItem[] }
      setItems(data.items ?? [])
    } catch {
      // ignore transient network errors
    }
  }, [])

  useEffect(() => {
    void loadItems()
  }, [loadItems])

  async function handleAdd() {
    if (!productId || !title.trim() || !body.trim()) return
    setSubmitting(true)
    try {
      const res = await fetch('/api/ops/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productId,
          source,
          title: title.trim(),
          body: body.trim(),
        }),
      })
      if (!res.ok) {
        toast('录入反馈失败', 'error')
        return
      }
      setTitle('')
      setBody('')
      toast('已录入反馈归口箱', 'success')
      await loadItems()
      onChanged()
    } finally {
      setSubmitting(false)
    }
  }

  async function handleSyncIssues() {
    setSyncingIssues(true)
    try {
      const res = await fetch('/api/ops/feedback/sync-github', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      const data = (await res.json()) as { summary?: string; error?: string }
      if (!res.ok) {
        toast(data.error || '拉取 GitHub Issues 失败', 'error')
        return
      }
      toast(data.summary || 'GitHub Issues 已同步', 'success')
      await loadItems()
      onChanged()
    } finally {
      setSyncingIssues(false)
    }
  }

  async function handleTriage(id: string) {
    setBusyId(id)
    try {
      const res = await fetch(`/api/ops/feedback/${encodeURIComponent(id)}/triage`, { method: 'POST' })
      const data = (await res.json()) as {
        summary?: string
        error?: string
        data?: { suggestedReply?: string }
      }
      if (!res.ok) {
        toast(data.error || 'AI 归类失败，请检查模型配置', 'error')
        return
      }
      if (data.data?.suggestedReply) {
        setReplies((prev) => ({ ...prev, [id]: data.data?.suggestedReply ?? '' }))
      }
      toast(data.summary || 'AI 归类完成', 'success')
      await loadItems()
      onChanged()
    } finally {
      setBusyId(null)
    }
  }

  async function handleRouteWishlist(id: string) {
    setBusyId(id)
    try {
      const res = await fetch(`/api/ops/feedback/${encodeURIComponent(id)}/propose-wishlist`, { method: 'POST' })
      const data = (await res.json()) as { summary?: string; error?: string }
      if (!res.ok) {
        toast(data.error || '生成 wishlist 提案失败', 'error')
        return
      }
      toast(data.summary || '已生成待审批 wishlist 提案', 'success')
      await loadItems()
      onChanged()
      onOpenProposals()
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="space-y-5">
      <SurfaceCard className="space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[length:var(--type-title)] font-semibold" style={{ color: 'var(--text-primary)' }}>
              快速收录反馈（微信 / 邮件 / 社区碎片）
            </h2>
            <p className="text-[length:var(--type-caption)]" style={{ color: 'var(--text-muted)' }}>
              随手粘贴进来，支持 AI 自动归类与一键生成写入目标仓库 docs/wishlist.md 的审批提案。
            </p>
          </div>
          <ActionButton
            variant="default"
            size="sm"
            busy={syncingIssues}
            busyLabel="拉取中…"
            onClick={() => void handleSyncIssues()}
          >
            <Download size={13} />
            <span>拉取 GitHub Issues</span>
          </ActionButton>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <SelectField
            aria-label="选择反馈关联产品"
            value={productId}
            onChange={(e: ChangeEvent<HTMLSelectElement>) => setProductId(e.target.value)}
          >
            {briefing.products.map(({ product }) => (
              <option key={product.id} value={product.id}>
                {product.name}
              </option>
            ))}
          </SelectField>
          <SelectField
            aria-label="选择反馈来源"
            value={source}
            onChange={(e: ChangeEvent<HTMLSelectElement>) => setSource(e.target.value)}
          >
            <option value="wechat">微信好友 / 群聊</option>
            <option value="email">邮件</option>
            <option value="community">即刻 / 小红书 / V2EX</option>
            <option value="manual">自用发现</option>
          </SelectField>
          <TextField
            value={title}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setTitle(e.target.value)}
            placeholder="一句话标题"
          />
        </div>

        <TextField
          multiline
          rows={2}
          value={body}
          onChange={(e: ChangeEvent<HTMLTextAreaElement>) => setBody(e.target.value)}
          placeholder="粘贴原始反馈内容或复现步骤…"
        />

        <div className="flex justify-end">
          <ActionButton
            variant="solid"
            tone="accent"
            busy={submitting}
            disabled={!title.trim() || !body.trim()}
            onClick={() => void handleAdd()}
          >
            <Plus size={14} />
            <span>录入反馈箱</span>
          </ActionButton>
        </div>
      </SurfaceCard>

      <SurfaceCard className="space-y-3 p-4">
        <h2 className="text-[length:var(--type-title)] font-semibold" style={{ color: 'var(--text-primary)' }}>
          统一反馈归口箱（{items.length}）
        </h2>

        {items.length === 0 ? (
          <EmptyState title="反馈箱为空" description="录入碎片反馈或点击上方「拉取 GitHub Issues」。" />
        ) : (
          <div className="space-y-3">
            {items.map((item) => {
              const cat = CATEGORY_META[item.category] ?? CATEGORY_META.idea
              return (
                <div
                  key={item.id}
                  className="space-y-2 rounded-[var(--radius-md)] border p-3.5"
                  style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-primary)' }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={cat.tone}>{cat.label}</Badge>
                      <Badge tone="neutral">{item.productId}</Badge>
                      <Badge tone="neutral">{item.source}</Badge>
                      <Badge tone={item.status === 'routed' ? 'success' : item.status === 'triaged' ? 'accent' : 'warning'}>
                        {item.status === 'routed' ? '已建提案' : item.status === 'triaged' ? '已归类' : '新反馈'}
                      </Badge>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <ActionButton
                        variant="plain"
                        size="sm"
                        busy={busyId === item.id}
                        onClick={() => void handleTriage(item.id)}
                      >
                        <Sparkles size={13} />
                        <span>AI 归类</span>
                      </ActionButton>
                      <ActionButton
                        variant="default"
                        size="sm"
                        disabled={busyId === item.id}
                        onClick={() => void handleRouteWishlist(item.id)}
                      >
                        <FilePlus2 size={13} />
                        <span>入 wishlist 提案</span>
                      </ActionButton>
                    </div>
                  </div>
                  <div className="text-[length:var(--type-body)] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {item.title}
                  </div>
                  <p className="whitespace-pre-wrap text-[length:var(--type-caption)] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                    {item.body}
                  </p>
                  {replies[item.id] ? (
                    <div
                      className="rounded-[var(--radius-sm)] border p-2.5 text-[length:var(--type-caption)]"
                      style={{ borderColor: 'var(--border-subtle)', background: 'var(--card-bg)', color: 'var(--text-primary)' }}
                    >
                      建议回复：{replies[item.id]}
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
