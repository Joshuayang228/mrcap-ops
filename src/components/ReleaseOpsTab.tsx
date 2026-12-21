import { useCallback, useEffect, useState } from 'react'
import { Check, FileDiff, ShieldCheck, X } from 'lucide-react'
import { ActionButton, Badge, EmptyState, InlineNotice, SurfaceCard, useToast } from 'mrcap-ui'
import type { OpsBriefing, OpsProposal, SiteAuditReport } from '../../shared/ops-types'

interface ReleaseOpsTabProps {
  briefing: OpsBriefing
  onChanged: () => void
}

export function ReleaseOpsTab({ briefing, onChanged }: ReleaseOpsTabProps) {
  const { toast } = useToast()
  const [proposals, setProposals] = useState<OpsProposal[]>([])
  const [auditReport, setAuditReport] = useState<SiteAuditReport | null>(null)
  const [auditing, setAuditing] = useState(false)
  const [proposingId, setProposingId] = useState<string | null>(null)
  const [decidingId, setDecidingId] = useState<string | null>(null)

  const loadProposals = useCallback(async () => {
    try {
      const res = await fetch('/api/ops/proposals')
      if (!res.ok) return
      const data = (await res.json()) as { items?: OpsProposal[] }
      setProposals(data.items ?? [])
    } catch {
      // ignore transient network errors
    }
  }, [])

  useEffect(() => {
    void loadProposals()
  }, [loadProposals])

  async function handleAuditSite() {
    setAuditing(true)
    try {
      const res = await fetch('/api/ops/audit-site')
      const data = (await res.json()) as SiteAuditReport & { error?: string }
      if (!res.ok) {
        toast(data.error || '官网巡检失败', 'error')
        return
      }
      setAuditReport(data)
      toast(
        data.errorCount === 0
          ? `巡检通过：${data.pagesChecked} 个页面、${data.assetsChecked} 处资源零报错`
          : `发现 ${data.errorCount} 处资源异常`,
        data.errorCount === 0 ? 'success' : 'warning',
      )
      onChanged()
    } catch {
      toast('无法连接本地服务端', 'error')
    } finally {
      setAuditing(false)
    }
  }

  async function handleProposeSync(productId: string, targetVersion: string) {
    setProposingId(productId)
    try {
      const res = await fetch('/api/ops/proposals/site-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productId, targetVersion }),
      })
      const data = (await res.json()) as { summary?: string; error?: string }
      if (!res.ok) {
        toast(data.error || '生成同步提案失败', 'error')
        return
      }
      toast(data.summary || '已生成待审批提案', 'success')
      await loadProposals()
      onChanged()
    } catch {
      toast('无法连接本地服务端', 'error')
    } finally {
      setProposingId(null)
    }
  }

  async function handleDecide(proposalId: string, decision: 'approve' | 'reject') {
    setDecidingId(proposalId)
    try {
      const res = await fetch(`/api/ops/proposals/${encodeURIComponent(proposalId)}/decide`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision }),
      })
      const data = (await res.json()) as { summary?: string; error?: string }
      if (!res.ok) {
        toast(data.error || '审批执行失败', 'error')
        return
      }
      toast(data.summary || (decision === 'approve' ? '已执行写入' : '已拒绝提案'), decision === 'approve' ? 'success' : 'info')
      await loadProposals()
      onChanged()
    } catch {
      toast('无法连接本地服务端', 'error')
    } finally {
      setDecidingId(null)
    }
  }

  const drifted = briefing.products.filter((item) => item.drift.state === 'site_outdated')
  const pendingProposals = proposals.filter((p) => p.status === 'pending')

  return (
    <div className="space-y-5">
      <SurfaceCard className="space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[length:var(--type-title)] font-semibold" style={{ color: 'var(--text-primary)' }}>
              官网静态资源与链接巡检
            </h2>
            <p className="text-[length:var(--type-caption)]" style={{ color: 'var(--text-muted)' }}>
              扫描官网首页与产品页引用的图片、CSS/JS 及本地链接，杜绝上线 404 漏图。
            </p>
          </div>
          <ActionButton variant="default" size="sm" busy={auditing} busyLabel="巡检中…" onClick={() => void handleAuditSite()}>
            <ShieldCheck size={14} />
            <span>立即巡检官网</span>
          </ActionButton>
        </div>

        {auditReport ? (
          <div className="space-y-2">
            <InlineNotice tone={auditReport.errorCount === 0 ? 'success' : 'danger'}>
              已检查 {auditReport.pagesChecked} 个页面、{auditReport.assetsChecked} 处本地引用：{auditReport.errorCount} 个错误，{auditReport.warningCount} 个提醒。
            </InlineNotice>
            {auditReport.issues.length > 0 ? (
              <div className="divide-y divide-[var(--border-subtle)] rounded-[var(--radius-md)] border px-3" style={{ borderColor: 'var(--border-subtle)' }}>
                {auditReport.issues.map((issue, idx) => (
                  <div key={`${issue.page}-${idx}`} className="flex flex-wrap items-center gap-2 py-2 text-[length:var(--type-caption)]">
                    <Badge tone={issue.level === 'error' ? 'danger' : 'warning'}>{issue.code}</Badge>
                    <span style={{ color: 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}>{issue.page}</span>
                    <span style={{ color: 'var(--text-secondary)' }}>{issue.message}</span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </SurfaceCard>

      <SurfaceCard className="space-y-3 p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[length:var(--type-title)] font-semibold" style={{ color: 'var(--text-primary)' }}>
            版本漂移清单（{drifted.length} 项待同步）
          </h2>
        </div>

        {drifted.length === 0 ? (
          <EmptyState title="官网版本已全部对齐" description="所有已登记产品的官网版本均与最新 Release/Tag 一致。" />
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]">
            {drifted.map(({ product, drift }) => (
              <div key={product.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-1 last:pb-1">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[length:var(--type-body)] font-semibold" style={{ color: 'var(--text-primary)' }}>
                      {product.name}
                    </span>
                    <Badge tone="neutral">官网 {drift.siteVersion}</Badge>
                    <Badge tone="accent">最新 {drift.latestReleaseTag}</Badge>
                  </div>
                  <p className="text-[length:var(--type-caption)]" style={{ color: 'var(--text-muted)' }}>
                    {drift.note}
                  </p>
                </div>
                <ActionButton
                  variant="default"
                  size="sm"
                  busy={proposingId === product.id}
                  busyLabel="生成 Diff…"
                  onClick={() => void handleProposeSync(product.id, drift.latestReleaseTag)}
                >
                  <FileDiff size={13} />
                  <span>生成同步提案</span>
                </ActionButton>
              </div>
            ))}
          </div>
        )}
      </SurfaceCard>

      <SurfaceCard className="space-y-3 p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[length:var(--type-title)] font-semibold" style={{ color: 'var(--text-primary)' }}>
            外部写入审批队列（待审批 {pendingProposals.length} / 全部 {proposals.length}）
          </h2>
        </div>

        {proposals.length === 0 ? (
          <EmptyState
            title="暂无变更提案"
            description="任何外部文件写入（同步官网版本、反馈归档入 wishlist）都会先以 Dry-run Diff 形式进入此队列等待确认。"
          />
        ) : (
          <div className="space-y-3">
            {proposals.map((prop) => {
              const isPending = prop.status === 'pending'
              return (
                <div
                  key={prop.id}
                  className="space-y-2.5 rounded-[var(--radius-md)] border p-3.5"
                  style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-primary)' }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge
                        tone={
                          prop.status === 'pending'
                            ? 'warning'
                            : prop.status === 'executed'
                              ? 'success'
                              : prop.status === 'failed'
                                ? 'danger'
                                : 'neutral'
                        }
                      >
                        {prop.status === 'pending'
                          ? '待审批'
                          : prop.status === 'executed'
                            ? '已执行'
                            : prop.status === 'failed'
                              ? '执行失败'
                              : prop.status === 'applying' ? '执行中，若中断请核对文件' : '已拒绝'}
                      </Badge>
                      <span className="text-[length:var(--type-body)] font-medium" style={{ color: 'var(--text-primary)' }}>
                        {prop.title}
                      </span>
                    </div>
                    {isPending ? (
                      <div className="flex items-center gap-2">
                        <ActionButton
                          variant="solid"
                          tone="accent"
                          size="sm"
                          busy={decidingId === prop.id}
                          busyLabel="写入中…"
                          onClick={() => void handleDecide(prop.id, 'approve')}
                        >
                          <Check size={13} />
                          <span>批准执行</span>
                        </ActionButton>
                        <ActionButton
                          variant="plain"
                          tone="danger"
                          size="sm"
                          disabled={decidingId === prop.id}
                          onClick={() => void handleDecide(prop.id, 'reject')}
                        >
                          <X size={13} />
                          <span>拒绝</span>
                        </ActionButton>
                      </div>
                    ) : null}
                  </div>
                  <p className="text-[length:var(--type-caption)]" style={{ color: 'var(--text-secondary)' }}>
                    {prop.summary}
                  </p>
                  {prop.error ? <InlineNotice tone="danger">{prop.error}</InlineNotice> : null}
                  {prop.changes.map((chg) => (
                    <pre
                      key={chg.label}
                      className="max-h-52 overflow-auto rounded-[var(--radius-sm)] border p-2.5 text-[length:var(--type-meta)] leading-relaxed"
                      style={{
                        borderColor: 'var(--border-subtle)',
                        background: 'var(--card-bg)',
                        color: 'var(--text-secondary)',
                        fontFamily: 'var(--font-mono)',
                      }}
                    >
                      {chg.diff}
                    </pre>
                  ))}
                </div>
              )
            })}
          </div>
        )}
      </SurfaceCard>
    </div>
  )
}
