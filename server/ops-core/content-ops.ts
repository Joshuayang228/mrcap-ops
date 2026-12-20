import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { chatJson } from 'mrcap-llm'
import { z } from 'zod'
import type { AiFlavorHit, ContentItem, ContentLintResult, WorkspaceConfig } from '../../shared/ops-types.js'
import { loadLLMConfig } from '../llm-config.js'
import { observeUsage } from '../usage-ledger.js'
import { inspectLocalRepoGit } from './collectors.js'
import type { OpsRuntime } from './tools.js'
import { readProductsRegistry, readWorkspaceConfig } from './workspace.js'

const AI_FLAVOR_PATTERNS: Array<{ pattern: RegExp; phrase: string; reason: string }> = [
  { pattern: /不仅是.{1,16}[，,、]?更是/g, phrase: '不仅是…更是…', reason: '对称升华模板句，改用直接事实陈述' },
  { pattern: /不是.{1,14}[，,、]?而是/g, phrase: '不是…而是…', reason: '高频 AI 对比排比，直接说它是什么即可' },
  { pattern: /深度赋能|全面赋能|赋能/g, phrase: '赋能', reason: '空泛官话，写具体帮用户省了哪一步' },
  { pattern: /生态闭环|完美闭环|全链路闭环/g, phrase: '闭环', reason: '大厂黑话，直接写前后两步怎么连起来' },
  { pattern: /一站式|全方位|全景式|沉浸式体验/g, phrase: '一站式/全景/沉浸式', reason: '广告腔套词，换具体功能细节' },
  { pattern: /值得关注的是|值得一提的是|总而言之|综上所述/g, phrase: '值得关注的是/总而言之', reason: 'AI 过渡填充词，删掉不影响句意' },
  { pattern: /无缝衔接|丝滑体验|重塑|革新|颠覆性/g, phrase: '无缝/丝滑/重塑/革新', reason: '夸张修辞，用可验证事实替代' },
  { pattern: /静待花开|未来可期|开启新篇章|迈出坚实一步/g, phrase: '展望套话', reason: '空洞结尾，改成具体下一步或邀请反馈' },
]

/**
 * 确定性去 AI 味文案体检（零模型消耗，随时可对单篇草稿或全量草稿运行）。
 */
export function lintAiFlavor(text: string): ContentLintResult {
  const hits: AiFlavorHit[] = []
  for (const rule of AI_FLAVOR_PATTERNS) {
    rule.pattern.lastIndex = 0
    if (rule.pattern.test(text)) {
      hits.push({ phrase: rule.phrase, reason: rule.reason })
    }
  }
  const score = Math.max(0, 100 - hits.length * 15)
  return {
    score,
    passed: hits.length === 0,
    hits,
  }
}

const CHANNEL_GUIDANCE: Record<string, string> = {
  'github-release': 'GitHub Release Notes：Markdown 列表，讲清本次新增、修复和安装/升级注意，不写虚词。',
  'wechat-moments': '微信朋友圈：100~220 字，像给熟人随口分享最近折腾完一个小工具，直给痛点和截图看点，不加井号标签。',
  xiaohongshu: '小红书：抓人但真诚的短标题（20 字内）+ 分段短句（300 字内）+ 3~5 个自然话题标签，讲清解决什么麻烦。',
  'wechat-mp': '微信公众号短推文：带清晰小标题（500~800 字），有背景、具体做法和开源地址，像工程师写实录。',
  jike: '即刻动态：150~280 字，独立开发者口吻，讲一个最具体的新变化或踩坑收获，配直链。',
  v2ex: 'V2EX 分享创造帖：冷静克制，开篇一句话说明做什么、技术栈、开源协议、下载/源码链接，欢迎拍砖。',
  x: 'X (Twitter)：精炼 2~3 句，中文为主（技术名词保留英文），直给亮点与 GitHub 链接。',
}

async function loadStyleGuides(workspace: WorkspaceConfig): Promise<string> {
  const chunks: string[] = []
  for (const rawPath of workspace.styleGuidePaths.slice(0, 3)) {
    const p = rawPath.trim()
    if (!p || !existsSync(p)) continue
    try {
      const content = await readFile(p, 'utf8')
      chunks.push(content.slice(0, 2600))
    } catch {
      // 单份风格文件不可读时不阻断生成
    }
  }
  return chunks.join('\n\n---\n\n')
}

const GeneratedDraftsSchema = z.object({
  drafts: z.array(
    z.object({
      channel: z.string().min(1),
      title: z.string().min(1),
      body: z.string().min(1),
    }),
  ).min(1),
})

/**
 * 基于真实产品信息、本地近期提交与工作区写作风格，经 `mrcap-llm` 批量生成多渠道去 AI 味宣发草稿并落库。
 */
export async function generateChannelDrafts(
  runtime: OpsRuntime,
  input: {
    productId: string
    channels: string[]
    topic?: string
    releaseNotes?: string
  },
): Promise<{ items: ContentItem[]; lints: Record<string, ContentLintResult> }> {
  const [workspace, registry] = await Promise.all([
    readWorkspaceConfig(runtime.workspaceDir),
    readProductsRegistry(runtime.workspaceDir),
  ])
  const product = registry.products.find((p) => p.id === input.productId)
  if (!product) throw new Error(`未找到产品：${input.productId}`)

  const channels = input.channels.length > 0 ? input.channels : ['wechat-moments', 'jike', 'github-release']
  const [localGit, styleGuides, llmConfig] = await Promise.all([
    inspectLocalRepoGit(product.localPath),
    loadStyleGuides(workspace),
    loadLLMConfig(runtime.workspaceDir),
  ])

  const channelSpecs = channels
    .map((ch) => `- ${ch}: ${CHANNEL_GUIDANCE[ch] ?? '简洁真诚、去 AI 味、只写事实。'}`)
    .join('\n')

  const systemPrompt = [
    '你是独立开发者的内容编辑，负责把真实的产品更新改写成不同平台的自然人话草稿。',
    '硬性要求：严格遵守事实，不编造未提及的数据或功能；禁用「不仅是…更是…」「赋能」「闭环」「一站式」「重塑」「静待花开」等 AI 套话。',
    styleGuides ? `以下是工作区配置的个人写作与去 AI 味参考：\n${styleGuides}` : '',
    '请严格输出合法 JSON，格式为 {"drafts":[{"channel":"...","title":"...","body":"..."}]}。',
  ].filter(Boolean).join('\n\n')

  const userPrompt = [
    `产品名称：${product.name}（id: ${product.id}）`,
    `简介：${product.summary}`,
    `GitHub 仓库：https://github.com/${product.repo}`,
    product.sitePage && workspace.website.baseUrl ? `官网详情页：${workspace.website.baseUrl.replace(/\/$/, '')}/${product.sitePage}` : '',
    `官网版本：${product.siteVersion || '未标注'} | 本地最新 Tag：${localGit.latestTag || '无'}`,
    localGit.unreleasedCommits.length > 0 ? `近期提交记录：\n${localGit.unreleasedCommits.slice(0, 12).join('\n')}` : '',
    input.topic ? `本次重点主题：${input.topic}` : '',
    input.releaseNotes ? `补充更新说明：\n${input.releaseNotes}` : '',
    `请为以下 ${channels.length} 个渠道分别生成 1 份草稿：\n${channelSpecs}`,
  ].filter(Boolean).join('\n')

  const result = await chatJson({
    config: llmConfig,
    schema: GeneratedDraftsSchema,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    caller: 'ops-content-generate',
    onUsage: observeUsage(runtime.workspaceDir),
  })

  const items: ContentItem[] = []
  const lints: Record<string, ContentLintResult> = {}
  for (const draft of result.drafts) {
    const saved = runtime.db.upsertContentItem({
      productId: product.id,
      channel: draft.channel,
      title: draft.title,
      body: draft.body,
      status: 'draft',
    })
    items.push(saved)
    lints[saved.id] = lintAiFlavor(`${saved.title}\n${saved.body}`)
  }

  return { items, lints }
}
