import { chatJson } from 'mrcap-llm'
import { z } from 'zod'
import type { CopilotAskResponse, CopilotToolTrace } from '../../shared/ops-types.js'
import { loadLLMConfig } from '../llm-config.js'
import { observeUsage } from '../usage-ledger.js'
import { invokeOpsTool, listToolDescriptors, type OpsRuntime } from './tools.js'

const CopilotStepSchema = z.object({
  mode: z.enum(['tool_call', 'final']),
  toolName: z.string().optional(),
  toolArgs: z.record(z.string(), z.unknown()).optional(),
  reply: z.string().optional(),
})

/**
 * 网页内置 AI 运营副驾（真 Tool-Calling Agent Loop，基于 `mrcap-llm` 的 `chatJson` 实现三协议通用）。
 *
 * 背景：仅把静态 JSON 塞进 System Prompt 时，副驾只能回答已有快照，无法按需深查单项目、巡检官网资源或生成提案。
 * 设计意图：采用有界 ReAct 环（最多 4 轮），AI 可自主调用 `ops-core` 中除直接执行审批（`ops_decide_proposal`）外的全部工具；
 * 任何外部写入都只能生成 `pending` 提案交由人工点击确认，既做到「AI 了解一切、做到一切」，又守住外部副作用安全红线。
 */
export async function runOpsCopilot(
  runtime: OpsRuntime,
  userPrompt: string,
): Promise<CopilotAskResponse> {
  const config = await loadLLMConfig(runtime.workspaceDir)
  // 禁止副驾自己批准自己的外部写入提案，保证人机审批闭环
  const allowedTools = listToolDescriptors().filter((t) => t.name !== 'ops_decide_proposal')
  const toolCatalog = allowedTools
    .map((t) => `- ${t.name} [${t.access}]: ${t.title} — ${t.description} | schema=${JSON.stringify(t.inputSchema)}`)
    .join('\n')

  const systemPrompt = [
    '你是个人产品矩阵的 AI 运营副驾。你可以自主调用下列运营中台工具读取实时数据、巡检官网、起草多平台内容、录入反馈或生成待审批变更提案。',
    '规则：',
    '1. 每次严格返回 JSON：需要调工具时返回 {"mode":"tool_call","toolName":"...","toolArgs":{...}}；信息充足时返回 {"mode":"final","reply":"..."}。',
    '2. 严禁编造不存在的数据；需要最新信息时先调工具。',
    '3. 回复直接说人话、讲重点、给可执行建议；若生成了待审批提案，请明确提示用户去「发版与同步」页确认执行。',
    `可用工具清单：\n${toolCatalog}`,
  ].join('\n\n')

  const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ]

  const traces: CopilotToolTrace[] = []
  const createdProposalIds: string[] = []
  const maxSteps = 4

  for (let step = 0; step < maxSteps; step += 1) {
    const res = await chatJson({
      config,
      schema: CopilotStepSchema,
      messages,
      caller: 'ops-copilot-loop',
      onUsage: observeUsage(runtime.workspaceDir),
    })

    if (res.mode === 'final' || !res.toolName) {
      return {
        reply: res.reply?.trim() || '已完成处理。',
        traces,
        createdProposalIds,
      }
    }

    const toolName = res.toolName
    if (toolName === 'ops_decide_proposal') {
      traces.push({ toolName, ok: false, summary: '已拦截：外部写入提案须由人工点击审批' })
      messages.push({ role: 'assistant', content: JSON.stringify(res) })
      messages.push({ role: 'user', content: '系统安全策略：AI 不能直接审批执行提案，请向用户说明提案已就绪等待人工确认。' })
      continue
    }

    const outcome = await invokeOpsTool(runtime, toolName, res.toolArgs ?? {}, 'web-copilot')
    traces.push({
      toolName,
      ok: outcome.ok,
      summary: outcome.ok ? outcome.summary : outcome.error,
    })

    if (outcome.ok && (toolName === 'ops_propose_site_sync' || toolName === 'ops_propose_wishlist_route')) {
      const propId = (outcome.data as { id?: string } | null)?.id
      if (propId) createdProposalIds.push(propId)
    }

    messages.push({ role: 'assistant', content: JSON.stringify(res) })
    messages.push({
      role: 'user',
      content: `工具 ${toolName} 执行结果：${JSON.stringify(outcome).slice(0, 10000)}\n请继续判断是否需要调用其他工具，或给出最终回答（mode: "final"）。`,
    })
  }

  // 达到轮次上限后要求收敛总结
  messages.push({
    role: 'user',
    content: '已达到本轮工具调用上限，请基于已拿到的结果直接输出最终中文总结（mode: "final"）。',
  })
  const finalStep = await chatJson({
    config,
    schema: CopilotStepSchema,
    messages,
    caller: 'ops-copilot-final',
    onUsage: observeUsage(runtime.workspaceDir),
  })

  return {
    reply: finalStep.reply?.trim() || traces.map((t) => `${t.toolName}: ${t.summary}`).join('\n'),
    traces,
    createdProposalIds,
  }
}
