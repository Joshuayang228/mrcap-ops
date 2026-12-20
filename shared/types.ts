import { z } from 'zod'

export const LLMProviderSchema = z.enum(['auto', 'openai', 'anthropic', 'gemini'])

export const AppSettingsSchema = z.object({
  llm: z.object({
    provider: LLMProviderSchema.default('auto'),
    baseUrl: z.string().default('https://api.deepseek.com'),
    apiKey: z.string().default(''),
    model: z.string().default('deepseek-chat'),
  }),
})

export type AppSettings = z.infer<typeof AppSettingsSchema>

export const DEFAULT_SETTINGS: AppSettings = AppSettingsSchema.parse({ llm: {} })

export const AppDataSchema = z.object({
  version: z.literal(1),
  updatedAt: z.string().default(() => new Date().toISOString()),
  notes: z.array(
    z.object({
      id: z.string().min(1),
      title: z.string().min(1),
      content: z.string().default(''),
      createdAt: z.string(),
    }).strict(),
  ),
}).strict()

export type AppData = z.infer<typeof AppDataSchema>
