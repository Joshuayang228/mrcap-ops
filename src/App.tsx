import { useCallback, useEffect, useState } from 'react'
import { Bot, RefreshCw, Settings } from 'lucide-react'
import {
  ActionButton,
  Badge,
  Drawer,
  ErrorState,
  IconButton,
  PageHeader,
  Spinner,
  TabStrip,
  useToast,
} from 'mrcap-ui'
import type {
  ContentItem,
  FeedbackItem,
  LocalGitStatus,
  OpsBriefing,
  OpsToolDescriptor,
  ProductItem,
  ProductMetricSnapshot,
  VersionDriftItem,
} from '../shared/ops-types'
import { ContentOpsTab } from './components/ContentOpsTab'
import { FeedbackOpsTab } from './components/FeedbackOpsTab'
import { OpsCopilotDrawer } from './components/OpsCopilotDrawer'
import { OverviewTab } from './components/OverviewTab'
import { ReleaseOpsTab } from './components/ReleaseOpsTab'
import { SettingsModal } from './components/SettingsModal'
import { ToolsAuditTab } from './components/ToolsAuditTab'

interface ProductInspectPayload {
  product: ProductItem
  drift: VersionDriftItem
  localGit: LocalGitStatus
  history: ProductMetricSnapshot[]
  drafts: ContentItem[]
  feedback: FeedbackItem[]
}

export function App() {
  const { toast } = useToast()
  const [activeTab, setActiveTab] = useState('overview')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [copilotOpen, setCopilotOpen] = useState(false)

  const [briefing, setBriefing] = useState<OpsBriefing | null>(null)
  const [tools, setTools] = useState<OpsToolDescriptor[]>([])
  const [mcpConfig, setMcpConfig] = useState<Record<string, unknown> | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [syncingAll, setSyncingAll] = useState(false)
  const [syncingId, setSyncingId] = useState<string | null>(null)

  const [inspected, setInspected] = useState<ProductInspectPayload | null>(null)
  const [inspectOpen, setInspectOpen] = useState(false)

  const loadAll = useCallback(async () => {
    setError('')
    try {
      const [briefRes, toolsRes] = await Promise.all([
        fetch('/api/ops/briefing'),
        fetch('/api/ops/tools'),
      ])
      if (!briefRes.ok) throw new Error('运营简报加载失败')
      const briefData = (await briefRes.json()) as OpsBriefing
      setBriefing(briefData)
      if (toolsRes.ok) {
        const toolsData = (await toolsRes.json()) as {
          tools: OpsToolDescriptor[]
          mcpConfig: Record<string, unknown>
        }
        setTools(toolsData.tools)
        setMcpConfig(toolsData.mcpConfig)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法连接本地运营中台服务端')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  async function handleSync(productId?: string) {
    if (productId) setSyncingId(productId)
    else setSyncingAll(true)
    try {
      const res = await fetch('/api/ops/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(productId ? { productId } : {}),
      })
      const data = (await res.json()) as { summary?: string; error?: string }
      if (!res.ok) {
        toast(data.error || '同步失败', 'error')
        return
      }
      toast(data.summary || '指标同步完成', 'success')
      await loadAll()
    } catch {
      toast('无法连接本地服务端', 'error')
    } finally {
      setSyncingAll(false)
      setSyncingId(null)
    }
  }

  async function handleInspectProduct(productId: string) {
    setInspectOpen(true)
    setInspected(null)
    try {
      const res = await fetch(`/api/ops/products/${encodeURIComponent(productId)}`)
      if (!res.ok) throw new Error('读取产品详情失败')
      setInspected((await res.json()) as ProductInspectPayload)
    } catch {
      toast('读取产品详情失败', 'error')
      setInspectOpen(false)
    }
  }

  const pendingProposals = briefing?.summary.pendingProposalCount ?? 0

  return (
    <div
      className="flex min-h-dvh flex-col"
      style={{ background: 'var(--bg-primary)', color: 'var(--text-primary)' }}
    >
      <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-5 px-4 py-6 sm:px-6">
        <PageHeader
          title={briefing?.workspace.name || 'mrcap-ops 运营中台'}
          subtitle={briefing?.workspace.isExample ? '当前为示例工作区，可通过 MRCAP_OPS_WORKSPACE 指向私有目录' : undefined}
          actions={
            <div className="flex items-center gap-2">
              <ActionButton
                variant="default"
                size="sm"
                busy={syncingAll}
                busyLabel="同步中…"
                onClick={() => void handleSync()}
              >
                <RefreshCw size={14} />
                <span>同步数据</span>
              </ActionButton>
              <ActionButton variant="solid" tone="accent" size="sm" onClick={() => setCopilotOpen(true)}>
                <Bot size={14} />
                <span>AI 副驾</span>
              </ActionButton>
              <IconButton label="打开应用设置" title="设置" onClick={() => setSettingsOpen(true)}>
                <Settings size={17} />
              </IconButton>
            </div>
          }
        />

        <div className="shrink-0">
          <TabStrip
            label="运营中台主视图"
            variant="underline"
            activeId={activeTab}
            onSelect={setActiveTab}
            items={[
              { id: 'overview', label: '总览驾驶舱' },
              {
                id: 'releases',
                label: '发版与同步',
                badge: pendingProposals > 0 ? <Badge tone="warning">{pendingProposals}</Badge> : undefined,
              },
              { id: 'content', label: '内容工厂' },
              { id: 'feedback', label: '反馈归口箱' },
              { id: 'tools', label: 'AI 工具与审计' },
            ]}
          />
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-16">
            <Spinner />
          </div>
        ) : error ? (
          <ErrorState
            title="加载失败"
            description={error}
            action={<ActionButton onClick={() => void loadAll()}>重试</ActionButton>}
          />
        ) : briefing ? (
          activeTab === 'overview' ? (
            <OverviewTab
              briefing={briefing}
              syncingId={syncingId}
              onSyncOne={(id) => void handleSync(id)}
              onInspectProduct={(id) => void handleInspectProduct(id)}
            />
          ) : activeTab === 'releases' ? (
            <ReleaseOpsTab briefing={briefing} onChanged={() => void loadAll()} />
          ) : activeTab === 'content' ? (
            <ContentOpsTab briefing={briefing} onChanged={() => void loadAll()} />
          ) : activeTab === 'feedback' ? (
            <FeedbackOpsTab
              briefing={briefing}
              onChanged={() => void loadAll()}
              onOpenProposals={() => setActiveTab('releases')}
            />
          ) : (
            <ToolsAuditTab
              tools={tools}
              mcpConfig={mcpConfig}
              actions={briefing.recentActions}
              onRefresh={() => void loadAll()}
            />
          )
        ) : null}
      </div>

      <Drawer
        open={inspectOpen}
        onClose={() => setInspectOpen(false)}
        side="right"
        title={inspected?.product.name || '产品详情'}
        description={inspected?.product.repo}
        widthClassName="w-full max-w-lg"
      >
        {!inspected ? (
          <div className="flex justify-center py-10">
            <Spinner />
          </div>
        ) : (
          <div className="space-y-4 text-[length:var(--type-body)]">
            <div className="flex flex-wrap gap-2">
              <Badge tone="neutral">官网：{inspected.product.siteVersion || '未标注'}</Badge>
              <Badge tone="accent">最新 Tag：{inspected.drift.latestReleaseTag || '无'}</Badge>
              {inspected.localGit.available ? (
                <Badge tone="success">分支：{inspected.localGit.branch}</Badge>
              ) : null}
            </div>
            <p className="text-[length:var(--type-caption)]" style={{ color: 'var(--text-secondary)' }}>
              {inspected.drift.note}
            </p>
            {inspected.localGit.unreleasedCommits.length > 0 ? (
              <div className="space-y-1.5">
                <h3 className="text-[length:var(--type-caption)] font-semibold" style={{ color: 'var(--text-primary)' }}>
                  距最新 Tag 的未发版提交（{inspected.localGit.unreleasedCommits.length}）
                </h3>
                <ul className="space-y-1 text-[length:var(--type-meta)]" style={{ color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}>
                  {inspected.localGit.unreleasedCommits.slice(0, 10).map((line) => (
                    <li key={line} className="truncate">{line}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            <div className="space-y-1.5">
              <h3 className="text-[length:var(--type-caption)] font-semibold" style={{ color: 'var(--text-primary)' }}>
                关联内容草稿（{inspected.drafts.length}）与反馈（{inspected.feedback.length}）
              </h3>
              <p className="text-[length:var(--type-caption)]" style={{ color: 'var(--text-muted)' }}>
                外部 AI 可通过 MCP 工具 ops_save_content_draft / ops_add_feedback 直接写入本产品记录。
              </p>
            </div>
          </div>
        )}
      </Drawer>

      <OpsCopilotDrawer
        open={copilotOpen}
        onClose={() => setCopilotOpen(false)}
        onChanged={() => void loadAll()}
        onOpenReleases={() => setActiveTab('releases')}
      />
      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </div>
  )
}
