import {
  detectProvider,
  prefersThinkingDisabledByHeuristic,
  type LLMConfig,
} from 'mrcap-llm'
import type { AppSettings } from '../shared/types.js'
import { DEFAULT_DATA_DIR, readRawSettings } from './json-store.js'

/**
 * 唯一 LLM 配置装配工厂。
 * 所有服务端调用统一从此工厂取配置，严禁在业务代码中散落手拼 apiKey / baseUrl / model。
 */
export function resolveLLMConfig(
  settings: AppSettings,
  env: NodeJS.ProcessEnv = process.env,
  options?: { disableThinking?: boolean },
): LLMConfig {
  const baseUrl = (settings.llm.baseUrl || env.LLM_BASE_URL || 'https://api.deepseek.com')
    .trim()
    .replace(/\/+$/, '')
  // 环境凭据只属于环境中声明的服务，变更目的地址后不能自动沿用。
  const envUrl = (env.LLM_BASE_URL || 'https://api.deepseek.com').trim().replace(/\/+$/, '')
  const apiKey = (settings.llm.apiKey || (baseUrl === envUrl ? env.LLM_API_KEY : '') || '').trim()
  const model = (settings.llm.model || env.LLM_MODEL || 'deepseek-chat').trim()
  const provider = detectProvider({
    baseUrl,
    provider: settings.llm.provider !== 'auto'
      ? settings.llm.provider
      : ((env.LLM_PROVIDER as LLMConfig['provider']) ?? 'auto'),
  })

  const shouldDisableThinking = options?.disableThinking
    ?? prefersThinkingDisabledByHeuristic(baseUrl, model)

  return {
    provider,
    baseUrl,
    apiKey,
    model,
    ...(shouldDisableThinking ? { thinking: { type: 'disabled' as const } } : {}),
  }
}

export async function loadLLMConfig(
  dataDir = DEFAULT_DATA_DIR,
  options?: { disableThinking?: boolean },
): Promise<LLMConfig> {
  return resolveLLMConfig(await readRawSettings(dataDir), process.env, options)
}
