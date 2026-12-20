import { useState } from 'react'
import { Copy, Play } from 'lucide-react'
import { ActionButton, Badge, EmptyState, SurfaceCard, useToast } from 'mrcap-ui'
import type { OpsAuditRecord, OpsToolDescriptor } from '../../shared/ops-types'

interface ToolsAuditTabProps {
  tools: OpsToolDescriptor[]
  mcpConfig: Record<string, unknown> | null
  actions: OpsAuditRecord[]
  onRefresh: () => void
}

function accessTone(access: OpsToolDescriptor['access']): 'success' | 'accent' | 'warning' {
  if (access === 'read') return 'success'
  if (access === 'write_local') return 'accent'
  return 'warning'
}

function accessLabel(access: OpsToolDescriptor['access']): string {
  if (access === 'read') return '只读直跑'
  if (access === 'write_local') return '本地写入'
  return '外部审批'
}

export function ToolsAuditTab({ tools, mcpConfig, actions, onRefresh }: ToolsAuditTabProps) {
  const { toast } = useToast()
  const [runningTool, setRunningTool] = useState<string | null>(null)
  const [lastOutput, setLastOutput] = useState<{ tool: string; text: string } | null>(null)

  async function handleRunTool(tool: OpsToolDescriptor) {
    setRunningTool(tool.name)
    try {
      const res = await fetch(`/api/ops/tools/${encodeURIComponent(tool.name)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      const data = await res.json()
      setLastOutput({ tool: tool.name, text: JSON.stringify(data, null, 2) })
      toast(res.ok ? `已执行 ${tool.name}` : `执行失败：${data.error ?? '未知错误'}`, res.ok ? 'success' : 'error')
      onRefresh()
    } catch {
      toast('无法连接本地服务端', 'error')
    } finally {
      setRunningTool(null)
    }
  }

  async function handleCopyMcp() {
    if (!mcpConfig) return
    try {
      await navigator.clipboard.writeText(JSON.stringify({ mcpServers: { 'mrcap-ops': mcpConfig } }, null, 2))
      toast('已复制 MCP 接入配置', 'success')
    } catch {
      toast('复制失败，请手动复制下方 JSON', 'error')
    }
  }

  return (
    <div className="space-y-5">
      {mcpConfig ? (
        <SurfaceCard className="space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-[length:var(--type-title)] font-semibold" style={{ color: 'var(--text-primary)' }}>
                外部 AI 接入（MCP Server）
              </h2>
              <p className="text-[length:var(--type-caption)]" style={{ color: 'var(--text-muted)' }}>
                将下方配置加入 Antigravity / Claude Code / Codex / OpenMigo，即可直接读写全部运营状态与工具。
              </p>
            </div>
            <ActionButton variant="default" size="sm" onClick={handleCopyMcp}>
              <Copy size={13} />
              <span>复制 MCP 配置</span>
            </ActionButton>
          </div>
          <pre
            className="overflow-x-auto rounded-[var(--radius-md)] border p-3 text-[length:var(--type-caption)] leading-relaxed"
            style={{
              borderColor: 'var(--border-subtle)',
              background: 'var(--bg-primary)',
              color: 'var(--text-secondary)',
              fontFamily: 'var(--font-mono)',
            }}
          >
            {JSON.stringify({ mcpServers: { 'mrcap-ops': mcpConfig } }, null, 2)}
          </pre>
        </SurfaceCard>
      ) : null}

      <SurfaceCard className="space-y-3 p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[length:var(--type-title)] font-semibold" style={{ color: 'var(--text-primary)' }}>
            开放工具目录（{tools.length} 项 · Web / MCP / CLI 同源）
          </h2>
        </div>

        <div className="divide-y divide-[var(--border-subtle)]">
          {tools.map((tool) => {
            const required = Array.isArray((tool.inputSchema as { required?: unknown }).required)
              ? ((tool.inputSchema as { required: string[] }).required)
              : []
            const canDirectRun = required.length === 0
            return (
              <div
                key={tool.name}
                className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-1 last:pb-1"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className="text-[length:var(--type-body)] font-medium"
                      style={{ color: 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}
                    >
                      {tool.name}
                    </span>
                    <Badge tone={accessTone(tool.access)}>{accessLabel(tool.access)}</Badge>
                    <span className="text-[length:var(--type-caption)]" style={{ color: 'var(--text-secondary)' }}>
                      {tool.title}
                    </span>
                  </div>
                  <p className="text-[length:var(--type-caption)]" style={{ color: 'var(--text-muted)' }}>
                    {tool.description}
                  </p>
                </div>
                {canDirectRun ? (
                  <ActionButton
                    variant="default"
                    size="sm"
                    busy={runningTool === tool.name}
                    busyLabel="运行中…"
                    onClick={() => handleRunTool(tool)}
                  >
                    <Play size={12} />
                    <span>试跑</span>
                  </ActionButton>
                ) : (
                  <span className="text-[length:var(--type-meta)]" style={{ color: 'var(--text-muted)' }}>
                    需参数：{required.join(', ')}
                  </span>
                )}
              </div>
            )
          })}
        </div>

        {lastOutput ? (
          <div className="space-y-1.5 pt-2">
            <div className="text-[length:var(--type-caption)] font-medium" style={{ color: 'var(--text-secondary)' }}>
              最近试跑结果：{lastOutput.tool}
            </div>
            <pre
              className="max-h-64 overflow-auto rounded-[var(--radius-md)] border p-3 text-[length:var(--type-meta)] leading-relaxed"
              style={{
                borderColor: 'var(--border-subtle)',
                background: 'var(--bg-primary)',
                color: 'var(--text-secondary)',
                fontFamily: 'var(--font-mono)',
              }}
            >
              {lastOutput.text}
            </pre>
          </div>
        ) : null}
      </SurfaceCard>

      <SurfaceCard className="space-y-3 p-4">
        <h2 className="text-[length:var(--type-title)] font-semibold" style={{ color: 'var(--text-primary)' }}>
          近期操作审计日志
        </h2>
        {actions.length === 0 ? (
          <EmptyState title="暂无操作记录" description="任何通过网页、MCP 或 CLI 触发的运营动作都会记录在这里。" />
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]">
            {actions.map((act) => (
              <div
                key={act.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-[length:var(--type-caption)]"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <Badge tone={act.status === 'executed' ? 'success' : act.status === 'failed' ? 'danger' : 'warning'}>
                    {act.actor}
                  </Badge>
                  <span style={{ color: 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}>{act.toolName}</span>
                  <span className="truncate" style={{ color: 'var(--text-secondary)' }}>
                    {act.error || act.summary}
                  </span>
                </div>
                <span className="shrink-0 tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  {new Date(act.createdAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                </span>
              </div>
            ))}
          </div>
        )}
      </SurfaceCard>
    </div>
  )
}
