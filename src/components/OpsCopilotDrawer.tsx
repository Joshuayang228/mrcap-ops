import { useState, type ChangeEvent, type KeyboardEvent } from 'react'
import { ArrowRight, Send } from 'lucide-react'
import { ActionButton, Badge, Drawer, InlineNotice, TextField } from 'mrcap-ui'
import type { CopilotAskResponse } from '../../shared/ops-types'

interface OpsCopilotDrawerProps {
  open: boolean
  onClose: () => void
  onChanged: () => void
  onOpenReleases: () => void
}

const QUICK_PROMPTS = [
  '先巡检一下官网静态资源，再告诉我今天最该处理哪两件事',
  '把所有官网版本落后的项目整理成待办清单',
  '出一份今天的运营日报',
]

export function OpsCopilotDrawer({ open, onClose, onChanged, onOpenReleases }: OpsCopilotDrawerProps) {
  const [prompt, setPrompt] = useState('')
  const [response, setResponse] = useState<CopilotAskResponse | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  async function ask(inputText: string) {
    const trimmed = inputText.trim()
    if (!trimmed) return
    setLoading(true)
    setError('')
    try {
      const res = await fetch('/api/ops/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: trimmed }),
      })
      const data = (await res.json()) as Partial<CopilotAskResponse> & { error?: string }
      if (!res.ok) {
        setError(data.error || '调用失败，请先在右上角「设置」中配置模型 API Key')
        return
      }
      setResponse({
        reply: data.reply ?? '',
        traces: data.traces ?? [],
        createdProposalIds: data.createdProposalIds ?? [],
      })
      onChanged()
    } catch {
      setError('无法连接本地运营中台服务端')
    } finally {
      setLoading(false)
    }
  }

  return (
    <Drawer
      open={open}
      onClose={onClose}
      side="right"
      title="AI 运营副驾"
      description="可自主调用全部运营工具（查数据、巡检官网、起草文案、建待审批提案）。"
      widthClassName="w-full max-w-lg"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2">
          {QUICK_PROMPTS.map((q) => (
            <ActionButton
              key={q}
              variant="default"
              size="sm"
              disabled={loading}
              onClick={() => {
                setPrompt(q)
                void ask(q)
              }}
            >
              {q}
            </ActionButton>
          ))}
        </div>

        <TextField
          multiline
          rows={3}
          value={prompt}
          onChange={(e: ChangeEvent<HTMLTextAreaElement>) => setPrompt(e.target.value)}
          onKeyDown={(e: KeyboardEvent<HTMLTextAreaElement>) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault()
              void ask(prompt)
            }
          }}
          placeholder="直接下发运营指令（Ctrl / ⌘ + Enter 发送）…"
        />

        <div className="flex justify-end">
          <ActionButton
            variant="solid"
            tone="accent"
            busy={loading}
            busyLabel="调度工具中…"
            disabled={!prompt.trim()}
            onClick={() => void ask(prompt)}
          >
            <Send size={14} />
            <span>发送指令</span>
          </ActionButton>
        </div>

        {error ? <InlineNotice tone="danger">{error}</InlineNotice> : null}

        {response?.traces.length ? (
          <div className="space-y-1.5">
            <div className="text-[length:var(--type-caption)] font-medium" style={{ color: 'var(--text-secondary)' }}>
              已调用工具（{response.traces.length}）
            </div>
            <div className="space-y-1">
              {response.traces.map((t, idx) => (
                <div key={`${t.toolName}-${idx}`} className="flex items-center gap-2 text-[length:var(--type-meta)]">
                  <Badge tone={t.ok ? 'success' : 'danger'}>{t.toolName}</Badge>
                  <span className="truncate" style={{ color: 'var(--text-secondary)' }}>
                    {t.summary}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {response?.createdProposalIds.length ? (
          <div className="flex items-center justify-between gap-2 rounded-[var(--radius-md)] border p-3" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-secondary)' }}>
            <span className="text-[length:var(--type-caption)]" style={{ color: 'var(--text-primary)' }}>
              已生成 {response.createdProposalIds.length} 项待审批变更提案
            </span>
            <ActionButton
              variant="solid"
              tone="accent"
              size="sm"
              onClick={() => {
                onClose()
                onOpenReleases()
              }}
            >
              <span>前往审批</span>
              <ArrowRight size={13} />
            </ActionButton>
          </div>
        ) : null}

        {response?.reply ? (
          <div
            className="whitespace-pre-wrap rounded-[var(--radius-md)] border p-3.5 text-[length:var(--type-body)] leading-relaxed"
            style={{
              borderColor: 'var(--border-subtle)',
              background: 'var(--bg-primary)',
              color: 'var(--text-primary)',
            }}
          >
            {response.reply}
          </div>
        ) : null}
      </div>
    </Drawer>
  )
}
