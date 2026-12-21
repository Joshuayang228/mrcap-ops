
import { expect, it } from 'vitest'
import { resolveLLMConfig } from '../server/llm-config.js'
import { AppSettingsSchema } from '../shared/types.js'

it('binds environment credentials to the configured endpoint', () => {
  const env = { LLM_BASE_URL: 'https://one.invalid/', LLM_API_KEY: 'fixture' }
  const settings = (baseUrl: string) => AppSettingsSchema.parse({ llm: { baseUrl, model: 'test', apiKey: '' } })
  expect(resolveLLMConfig(settings('https://one.invalid'), env).apiKey).toBe('fixture')
  expect(resolveLLMConfig(settings('https://two.invalid'), env).apiKey).toBe('')
})
