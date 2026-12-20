import { useState, type ChangeEvent, type KeyboardEvent } from 'react'
import { Send } from 'lucide-react'
import { ActionButton, Drawer, InlineNotice, TextField } from 'mrcap-ui'

interface OpsCopilotDrawerProps {
  open: boolean
  onClose: () => void
}

const QUICK_PROMPTS = [
  '总结今天全线产品的数据和需要优先处理的事项',
  '哪些项目存在官网版本漂移或较多未发版提交？',
  '根据当前数据，下一篇宣发内容最值得写哪个项目？',
]

export function OpsCopilotDrawer({ open, onClose }: OpsCopilotDrawerProps) {
  const [prompt, setPrompt] = useState('')
  const [reply, setReply] = useState('')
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
      const data = (await res.json()) as { reply?: string; error?: string }
      if (!res.ok) {
        setError(data.error || '调用失败，请先在右上角「设置」中配置模型 API Key')
        return
      }
      setReply(data.reply ?? '')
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
      description="实时读取全线产品数据、版本漂移与告警，经 mrcap-llm 回答并给建议。"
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
          placeholder="问任何运营问题（Ctrl / ⌘ + Enter 发送）…"
        />

        <div className="flex justify-end">
          <ActionButton
            variant="solid"
            tone="accent"
            busy={loading}
            busyLabel="分析中…"
            disabled={!prompt.trim()}
            onClick={() => void ask(prompt)}
          >
            <Send size={14} />
            <span>提问</span>
          </ActionButton>
        </div>

        {error ? <InlineNotice tone="danger">{error}</InlineNotice> : null}

        {reply ? (
          <div
            className="whitespace-pre-wrap rounded-[var(--radius-md)] border p-3.5 text-[length:var(--type-body)] leading-relaxed"
            style={{
              borderColor: 'var(--border-subtle)',
              background: 'var(--bg-primary)',
              color: 'var(--text-primary)',
            }}
          >
            {reply}
          </div>
        ) : null}
      </div>
    </Drawer>
  )
}
