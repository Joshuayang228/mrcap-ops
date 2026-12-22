import { useMemo, useState } from 'react'
import { ExternalLink, RefreshCw } from 'lucide-react'
import {
  ActionButton,
  Badge,
  EmptyState,
  InlineNotice,
  MetricStrip,
  SegmentedControl,
  SurfaceCard,
  type BadgeTone,
} from 'mrcap-ui'
import type { DriftState, OpsBriefing, ProductCategory } from '../../shared/ops-types'

interface OverviewTabProps {
  briefing: OpsBriefing
  syncingId: string | null
  onSyncOne: (productId: string) => void
  onInspectProduct: (productId: string) => void
}

const CATEGORY_LABELS: Record<ProductCategory, string> = {
  product: '前台产品',
  platform: '中台基建',
  site: '官网站点',
}

function driftBadge(state: DriftState): { label: string; tone: BadgeTone } {
  if (state === 'site_outdated') return { label: '官网版本落后', tone: 'warning' }
  if (state === 'unreleased_commits') return { label: '有未发版提交', tone: 'accent' }
  if (state === 'synced') return { label: '已对齐', tone: 'success' }
  return { label: '尚无标签', tone: 'neutral' }
}

function formatTime(iso: string): string {
  if (!iso) return '尚未同步'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

export function OverviewTab({ briefing, syncingId, onSyncOne, onInspectProduct }: OverviewTabProps) {
  const [filter, setFilter] = useState('all')

  const filteredProducts = useMemo(() => {
    if (filter === 'all') return briefing.products
    return briefing.products.filter((item) => item.product.category === filter)
  }, [briefing.products, filter])

  const maxPv = useMemo(() => {
    const vals = briefing.siteTrend.map((d) => d.todayPv)
    return Math.max(1, ...vals)
  }, [briefing.siteTrend])

  const kpiItems = [
    {
      label: '官网今日 UV / PV',
      value: `${briefing.summary.siteTodayUv} / ${briefing.summary.siteTodayPv}`,
      subValue: `累计 ${briefing.summary.siteTotalUv} 人 · ${briefing.summary.siteTotalPv} 次`,
      tone: 'accent' as const,
    },
    {
      label: '全线 GitHub Stars',
      value: String(briefing.summary.totalStars),
      subValue: `${briefing.summary.productCount} 个产品 · ${briefing.summary.platformCount} 个中台`,
      tone: 'default' as const,
    },
    {
      label: '安装包总下载量',
      value: String(briefing.summary.totalDownloads),
      subValue: `开放 Issues ${briefing.summary.openIssues}`,
      tone: 'success' as const,
    },
    {
      label: '版本漂移 / 待办',
      value: `${briefing.summary.driftCount} 项漂移`,
      subValue: `草稿 ${briefing.summary.draftCount} · 反馈 ${briefing.summary.openFeedbackCount}`,
      tone: briefing.summary.driftCount > 0 ? ('danger' as const) : ('default' as const),
    },
  ]

  return (
    <div className="space-y-5">
      <MetricStrip items={kpiItems} aria-label="运营总览指标" />

      {briefing.alerts.length > 0 ? (
        <div className="space-y-2">
          {briefing.alerts.slice(0, 4).map((alert, idx) => (
            <InlineNotice key={`${alert.code}-${idx}`} tone={alert.level === 'warning' ? 'warning' : 'info'}>
              {alert.message}
            </InlineNotice>
          ))}
        </div>
      ) : null}

      {briefing.health && <SurfaceCard className="min-w-0 p-4">
        <details>
          <summary className="cursor-pointer font-semibold">
            中台健康检查 · {briefing.health.rows.length} 项依赖 · {briefing.health.behind} 项落后 · {briefing.health.gaps} 项缺口 · {briefing.health.failed} 项失败 · {briefing.health.unverified} 项待验证
          </summary>
          <p className="mt-2" style={{ color: 'var(--text-muted)' }}>声明版本 → 已知发布基线。回归结果仅适用于当前干净提交。</p>
          {briefing.health.invalidPolicy && <InlineNotice tone="warning">健康规则文件无效，请检查项目与证据。</InlineNotice>}
          {briefing.health.rows.map(row => (
            <div className="mt-3 flex flex-wrap justify-between gap-2 break-all" key={row.project + '/' + row.dependency}>
              <span>{row.project} · {row.dependency}</span>
              <span className="tabular-nums">{row.current || '—'} → {row.target || '—'} · {row.state} · 回归{row.regression}</span>
              {row.missing.length > 0 && <span>缺少 {row.missing.join('、')}</span>}
            </div>
          ))}
          {briefing.health.unreadable.length > 0 && <p className="mt-3 break-all">未读取到项目清单 · {briefing.health.unreadable.join('、')}</p>}
          {briefing.health.outsideNode?.length > 0 && <div className="mt-3 space-y-1 break-all" style={{ color: 'var(--text-muted)' }}>
            <p>未纳入 Node 依赖检查（按登记类型）</p>
            {briefing.health.outsideNode.map(item => <p key={item.project}>{item.project} · {item.scope}</p>)}
          </div>}
        </details>
      </SurfaceCard>}

      {briefing.siteTrend.length >= 2 ? (
        <SurfaceCard className="space-y-3 p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[length:var(--type-title)] font-semibold" style={{ color: 'var(--text-primary)' }}>
              官网近期访问快照
            </h2>
            <span className="text-[length:var(--type-caption)]" style={{ color: 'var(--text-muted)' }}>
              最近同步：{formatTime(briefing.summary.lastSyncAt)}
            </span>
          </div>
          <div className="grid grid-cols-7 gap-2 sm:grid-cols-14">
            {briefing.siteTrend.map((snap) => {
              const pct = Math.max(8, Math.round((snap.todayPv / maxPv) * 100))
              return (
                <div key={snap.day} className="flex flex-col items-center gap-1" title={`${snap.day} · UV ${snap.todayUv} / PV ${snap.todayPv}`}>
                  <div
                    className="flex h-16 w-full items-end rounded-[var(--radius-sm)] p-0.5"
                    style={{ background: 'var(--bg-secondary)' }}
                  >
                    <div
                      className="w-full rounded-[var(--radius-sm)] transition-all"
                      style={{ height: `${pct}%`, background: 'var(--accent)' }}
                    />
                  </div>
                  <span className="text-[length:var(--type-meta)] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                    {snap.day.slice(5)}
                  </span>
                </div>
              )
            })}
          </div>
        </SurfaceCard>
      ) : null}

      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-[length:var(--type-title)] font-semibold" style={{ color: 'var(--text-primary)' }}>
            全线产品矩阵
          </h2>
          <SegmentedControl
            ariaLabel="按类别筛选产品"
            value={filter}
            onChange={setFilter}
            items={[
              { id: 'all', label: `全部 (${briefing.products.length})` },
              { id: 'product', label: '前台产品' },
              { id: 'platform', label: '中台基建' },
              { id: 'site', label: '官网站点' },
            ]}
          />
        </div>

        {filteredProducts.length === 0 ? (
          <EmptyState title="当前分类暂无项目" description="可通过 AI 工具 ops_upsert_product 或编辑 products.json 登记项目。" />
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {filteredProducts.map(({ product, metrics, drift }) => {
              const badge = driftBadge(drift.state)
              const busy = syncingId === product.id
              return (
                <SurfaceCard key={product.id} className="flex flex-col justify-between gap-3 p-4">
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="truncate text-[length:var(--type-title)] font-semibold" style={{ color: 'var(--text-primary)' }}>
                            {product.name}
                          </h3>
                          <Badge tone="neutral">{CATEGORY_LABELS[product.category]}</Badge>
                          <Badge tone={badge.tone}>{badge.label}</Badge>
                        </div>
                        <p className="mt-1 text-[length:var(--type-caption)] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                          {product.summary || product.repo}
                        </p>
                      </div>
                    </div>

                    <div
                      className="grid grid-cols-4 gap-2 border-y py-2.5 text-[length:var(--type-caption)]"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <div>
                        <div style={{ color: 'var(--text-muted)' }}>官网版本</div>
                        <div className="font-medium tabular-nums" style={{ color: 'var(--text-primary)' }}>
                          {product.siteVersion || '—'}
                        </div>
                      </div>
                      <div>
                        <div style={{ color: 'var(--text-muted)' }}>最新 Tag</div>
                        <div className="font-medium tabular-nums" style={{ color: 'var(--text-primary)' }}>
                          {drift.latestReleaseTag || '—'}
                        </div>
                      </div>
                      <div>
                        <div style={{ color: 'var(--text-muted)' }}>Stars</div>
                        <div className="font-medium tabular-nums" style={{ color: 'var(--text-primary)' }}>
                          {metrics ? metrics.stars : '—'}
                        </div>
                      </div>
                      <div>
                        <div style={{ color: 'var(--text-muted)' }}>下载量</div>
                        <div className="font-medium tabular-nums" style={{ color: 'var(--text-primary)' }}>
                          {metrics ? metrics.totalDownloads : '—'}
                        </div>
                      </div>
                    </div>

                    <div className="text-[length:var(--type-caption)]" style={{ color: 'var(--text-muted)' }}>
                      {metrics?.fetchError ? metrics.fetchError : drift.note}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="flex items-center gap-2">
                      <ActionButton variant="plain" size="sm" onClick={() => onInspectProduct(product.id)}>
                        详情
                      </ActionButton>
                      <ActionButton
                        variant="plain"
                        size="sm"
                        busy={busy}
                        busyLabel="同步中…"
                        onClick={() => onSyncOne(product.id)}
                      >
                        <RefreshCw size={13} />
                        <span>同步</span>
                      </ActionButton>
                    </div>
                    {product.repo ? (
                      <a
                        href={`https://github.com/${product.repo}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[length:var(--type-caption)] hover:underline"
                        style={{ color: 'var(--accent-fg)' }}
                      >
                        <span>{product.repo}</span>
                        <ExternalLink size={12} />
                      </a>
                    ) : null}
                  </div>
                </SurfaceCard>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
