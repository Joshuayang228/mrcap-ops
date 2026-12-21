import { UsagePanel } from './UsagePanel'
import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { Download, RefreshCw, Sparkles, Upload, X } from 'lucide-react'
import {
  detectPresetIdFromBaseUrl,
  PROVIDER_PRESET_GROUPS,
  PROVIDER_PRESETS,
} from 'mrcap-llm'
import {
  ActionButton,
  applyMrcapFontScale,
  applyMrcapTheme,
  DESIGN_THEME_ASSETS,
  FormField,
  IconButton,
  InlineNotice,
  ModalShell,
  normalizeThemeId,
  SegmentedControl,
  SelectField,
  TextField,
  useToast,
  type FontScaleId,
  type ThemeId,
} from 'mrcap-ui'
import { AppDataSchema, AppSettingsSchema, type AppData, type AppSettings } from '../../shared/types'

export interface SettingsModalProps {
  open: boolean
  onClose: () => void
  onBackupImported?: () => void
}

/**
 * 开箱即用的「外观 + 模型 + 备份」设置弹窗（由 mrcap-ui 与 mrcap-llm 联合驱动）。
 */
export function SettingsModal({ open, onClose, onBackupImported }: SettingsModalProps) {
  const { toast } = useToast()
  const [theme, setTheme] = useState<ThemeId>(() =>
    normalizeThemeId(typeof document !== 'undefined' ? document.documentElement.dataset.theme : undefined),
  )
  const [fontScale, setFontScale] = useState<FontScaleId>(() => {
    const saved = typeof document !== 'undefined' ? document.documentElement.dataset.fontScale : undefined
    return saved === 'sm' || saved === 'lg' ? saved : 'md'
  })
  const [pendingBackup, setPendingBackup] = useState<AppData | null>(null)
  const revision = useRef(0)
  const importInputRef = useRef<HTMLInputElement>(null)
  const [currentPresetId, setCurrentPresetId] = useState('custom')
  const [form, setForm] = useState<AppSettings | null>(null)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [fetchingModels, setFetchingModels] = useState(false)
  const [fetchedModels, setFetchedModels] = useState<string[]>([])
  const [notice, setNotice] = useState<{ tone: 'info' | 'danger'; text: string } | null>(null)

  // 配置更新或弹窗关闭后，旧请求不得用过期的模型列表覆盖新输入。
  function invalidate(clearModels = true) {
    revision.current++
    setTesting(false)
    setSaving(false)
    setFetchingModels(false)
    setNotice(null)
    if (clearModels) setFetchedModels([])
  }

  useEffect(() => {
    if (!open) return
    invalidate()
    setForm(null)
    setPendingBackup(null)
    const id = revision.current
    fetch('/api/settings')
      .then(async res => {
        if (!res.ok) throw new Error('读取失败')
        const settings = AppSettingsSchema.parse((await res.json()).settings)
        if (revision.current !== id) return
        setCurrentPresetId(detectPresetIdFromBaseUrl(settings.llm.baseUrl))
        setForm(settings)
      })
      .catch(() => {
        if (revision.current === id) setNotice({ tone: 'danger', text: '读取本地设置失败' })
      })
    return () => { revision.current++ }
  }, [open])

  if (!open) return null

  function updateField(field: 'baseUrl' | 'apiKey' | 'model', value: string) {
    invalidate(field !== 'model')
    if (field === 'baseUrl') {
      setCurrentPresetId('custom')
      if (form?.llm.apiKey) setNotice({ tone: 'info', text: '服务地址已更改，请重新填写密钥。' })
    }
    setForm(prev => prev && ({ llm: {
      ...prev.llm,
      ...(field === 'baseUrl' ? { provider: 'auto' as const, apiKey: '' } : {}),
      [field]: value,
    } }))
  }

  function handleThemeChange(next: ThemeId) {
    setTheme(next)
    applyMrcapTheme(next)
  }

  function handleFontScaleChange(next: FontScaleId) {
    setFontScale(next)
    applyMrcapFontScale(next)
  }

  function handlePresetChange(presetId: string) {
    if (!form) return
    invalidate()
    setCurrentPresetId(presetId)
    if (presetId === 'custom') {
      setForm({ llm: { ...form.llm, provider: 'auto', baseUrl: '', apiKey: '' } })
      return
    }
    const preset = PROVIDER_PRESETS.find((p) => p.id === presetId)
    if (!preset) return
    setForm({
      ...form,
      llm: {
        ...form.llm,
        provider: preset.provider,
        baseUrl: preset.baseUrl,
        apiKey: preset.baseUrl === form.llm.baseUrl ? form.llm.apiKey : '',
        model: preset.suggestedModel || form.llm.model,
      },
    })
  }

  async function handleFetchModels() {
    if (!form) return
    const id = revision.current
    setFetchingModels(true)
    setNotice(null)
    try {
      const res = await fetch('/api/settings/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      })
      const data = (await res.json()) as { ok: boolean; models?: string[]; error?: string }
      if (id !== revision.current) return
      if (!data.ok) {
        setNotice({ tone: 'danger', text: data.error || '获取模型列表失败' })
        return
      }
      const list = data.models ?? []
      setFetchedModels(list)
      if (list.length === 0) {
        setNotice({ tone: 'info', text: '该接口未返回模型列表，请手动填写模型名' })
      } else {
        setForm(prev => prev && !prev.llm.model
          ? { llm: { ...prev.llm, model: list[0] } }
          : prev)
        setNotice({ tone: 'info', text: `已获取 ${list.length} 个可用模型` })
      }
    } catch {
      if (id !== revision.current) return
      setNotice({ tone: 'danger', text: '拉取模型列表失败，请检查网络或服务状态' })
    } finally {
      if (id === revision.current) setFetchingModels(false)
    }
  }

  async function handleTestConnection() {
    if (!form) return
    const id = revision.current
    setTesting(true)
    setNotice(null)
    try {
      const res = await fetch('/api/settings/test-llm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      })
      const data = (await res.json()) as { ok: boolean; latencyMs?: number; error?: string }
      if (id !== revision.current) return
      if (data.ok) {
        setNotice({ tone: 'info', text: `连接成功（耗时 ${data.latencyMs ?? 0}ms）` })
      } else {
        setNotice({ tone: 'danger', text: data.error || '连接失败' })
      }
    } catch {
      if (id !== revision.current) return
      setNotice({ tone: 'danger', text: '无法连接到本地服务端' })
    } finally {
      if (id === revision.current) setTesting(false)
    }
  }

  async function handleSave() {
    if (!form) return
    const id = revision.current
    setSaving(true)
    try {
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      })
      if (id !== revision.current) return
      if (!res.ok) throw new Error('保存失败')
      toast('设置已保存', 'success')
      onClose()
    } catch {
      if (id !== revision.current) return
      setNotice({ tone: 'danger', text: '保存设置失败，请重试' })
    } finally {
      if (id === revision.current) setSaving(false)
    }
  }

  async function handleExportBackup() {
    try {
      const res = await fetch('/api/data')
      if (!res.ok) throw new Error('读取失败')
      const data = AppDataSchema.parse(await res.json())
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `mrcap-ops-backup-${new Date().toISOString().slice(0, 10)}.json`
      link.click()
      URL.revokeObjectURL(url)
      toast('已导出本地备份', 'success')
    } catch {
      setNotice({ tone: 'danger', text: '导出失败，请检查本地数据和服务' })
    }
  }

  async function handleImportBackup(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    setPendingBackup(null)
    if (!file) return
    const id = revision.current
    try {
      const parsed = AppDataSchema.parse(JSON.parse(await file.text()))
      if (revision.current !== id) return
      setPendingBackup(parsed)
    } catch {
      if (id === revision.current) setNotice({ tone: 'danger', text: '备份格式或版本无效，未导入' })
    }
  }

  async function applyBackup(parsed: AppData) {
    const id = revision.current
    setPendingBackup(null)
    try {
      const res = await fetch('/api/data', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed),
      })
      if (revision.current !== id) return
      if (!res.ok) throw new Error('导入失败')
      toast('已导入备份数据', 'success')
      onBackupImported?.()
    } catch {
      if (id !== revision.current) return
      setNotice({ tone: 'danger', text: '导入失败，请检查备份格式和本地服务' })
    }
  }

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      ariaLabel="应用设置"
      panelClassName="max-w-lg max-h-[86dvh] flex flex-col overflow-hidden"
    >
      <div
        className="flex items-center justify-between border-b px-5 py-4"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <h2 className="text-[length:var(--type-title)] font-semibold" style={{ color: 'var(--text-primary)' }}>
          应用设置
        </h2>
        <IconButton label="关闭设置" title="关闭" onClick={onClose}>
          <X size={16} />
        </IconButton>
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4 scrollbar-hover">
        <section className="space-y-3">
          <div className="text-[length:var(--type-caption)] font-medium" style={{ color: 'var(--text-muted)' }}>
            外观
          </div>
          <div className="grid grid-cols-2 gap-2">
            {DESIGN_THEME_ASSETS.map((item) => {
              const active = item.id === theme
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleThemeChange(item.id)}
                  className="flex cursor-pointer items-center gap-2.5 rounded-[var(--radius-md)] border px-3 py-2 text-left transition"
                  style={{
                    borderColor: active ? 'var(--accent)' : 'var(--border-subtle)',
                    background: active ? 'var(--accent-subtle)' : 'var(--bg-primary)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <span
                    className="h-3.5 w-3.5 shrink-0 rounded-full"
                    style={{ background: item.representativeColor }}
                    aria-hidden="true"
                  />
                  <span className="truncate text-[length:var(--type-control)] font-medium">{item.labelZh}</span>
                </button>
              )
            })}
          </div>
          <SegmentedControl
            ariaLabel="字号大小"
            value={fontScale}
            onChange={(val) => handleFontScaleChange(val as FontScaleId)}
            items={[
              { id: 'sm', label: '偏小' },
              { id: 'md', label: '标准' },
              { id: 'lg', label: '偏大' },
            ]}
          />
        </section>

        {form ? (
          <section className="space-y-3">
            <div className="text-[length:var(--type-caption)] font-medium" style={{ color: 'var(--text-muted)' }}>
              大模型连接
            </div>

            <FormField label="服务商预设">
              <SelectField
                aria-label="服务商预设"
                value={currentPresetId}
                onChange={(e) => handlePresetChange(e.target.value)}
              >
                {PROVIDER_PRESET_GROUPS.map((group) => (
                  <optgroup key={group.group} label={group.group}>
                    {group.items.map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {preset.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
                <option value="custom">自定义端点</option>
              </SelectField>
            </FormField>

            <FormField label="Base URL">
              <TextField
                value={form.llm.baseUrl}
                onChange={(e: ChangeEvent<HTMLInputElement>) => updateField('baseUrl', e.target.value)}
                placeholder="https://api.deepseek.com"
              />
            </FormField>

            <FormField label="API Key" hint="仅保存在本机 data/settings.json，不上传第三方。">
              <TextField
                type="password"
                value={form.llm.apiKey}
                onChange={(e: ChangeEvent<HTMLInputElement>) => updateField('apiKey', e.target.value)}
                placeholder="输入 API Key（本机 Ollama 可留空）"
              />
            </FormField>

            <FormField label="模型名称">
              <div className="flex items-center gap-2">
                {fetchedModels.length > 0 ? (
                  <SelectField
                    aria-label="选择已拉取模型"
                    value={form.llm.model}
                    onChange={(e) => updateField('model', e.target.value)}
                  >
                    {form.llm.model && !fetchedModels.includes(form.llm.model) && (
                      <option value={form.llm.model}>{form.llm.model}</option>
                    )}
                    {fetchedModels.map((m) => (
                      <option key={m} value={m}>{m}</option>
                    ))}
                  </SelectField>
                ) : (
                  <TextField
                    value={form.llm.model}
                    onChange={(e: ChangeEvent<HTMLInputElement>) => updateField('model', e.target.value)}
                    placeholder="deepseek-chat"
                  />
                )}
                <ActionButton busy={fetchingModels} busyLabel="拉取中" onClick={handleFetchModels}>
                  <RefreshCw size={14} />
                  <span>拉取模型</span>
                </ActionButton>
              </div>
            </FormField>

            <div className="flex items-center gap-2">
              <ActionButton busy={testing} busyLabel="测试中" onClick={handleTestConnection}>
                <Sparkles size={14} />
                <span>测试连接</span>
              </ActionButton>
            </div>
          </section>
        ) : null}

        {open && <UsagePanel />}

        <section className="space-y-2.5">
          <div className="text-[length:var(--type-caption)] font-medium" style={{ color: 'var(--text-muted)' }}>
            本地备份
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ActionButton onClick={handleExportBackup}>
              <Download size={14} />
              <span>导出 JSON</span>
            </ActionButton>
            <ActionButton onClick={() => importInputRef.current?.click()}>
              <Upload size={14} />
              <span>导入 JSON</span>
            </ActionButton>
            <input ref={importInputRef} type="file" accept="application/json" className="hidden" onChange={handleImportBackup} />
          </div>
        </section>

        {pendingBackup ? (
          <InlineNotice
            tone="warning"
            role="alert"
            action={
              <div className="flex items-center gap-2">
                <ActionButton size="sm" variant="plain" onClick={() => setPendingBackup(null)}>
                  取消导入
                </ActionButton>
                <ActionButton size="sm" variant="solid" tone="danger" onClick={() => applyBackup(pendingBackup)}>
                  确认替换
                </ActionButton>
              </div>
            }
          >
            将用备份中的 {pendingBackup.notes.length} 条记录替换全部现有记录，此操作无法撤销。
          </InlineNotice>
        ) : null}
        {notice ? <InlineNotice tone={notice.tone}>{notice.text}</InlineNotice> : null}
      </div>

      <div
        className="flex items-center justify-end gap-2 border-t px-5 py-3.5"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <ActionButton variant="plain" onClick={onClose}>取消</ActionButton>
        <ActionButton variant="solid" tone="accent" busy={saving} busyLabel="保存中" onClick={handleSave}>
          保存设置
        </ActionButton>
      </div>
    </ModalShell>
  )
}
