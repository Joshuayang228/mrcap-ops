import { resolveSafeDataPath, writeJsonAtomic } from 'mrcap-data/json'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { AppDataSchema, AppSettingsSchema, DEFAULT_SETTINGS, type AppData, type AppSettings } from '../shared/types.js'

export const DEFAULT_DATA_DIR = resolve(process.cwd(), 'data')

export { resolveSafeDataPath, writeJsonAtomic }

export async function readRawSettings(dataDir = DEFAULT_DATA_DIR): Promise<AppSettings> {
  const filePath = resolveSafeDataPath(dataDir, 'settings.json')
  try {
    const raw = await readFile(filePath, 'utf8')
    return AppSettingsSchema.parse(JSON.parse(raw))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    // 首次启动尚无本地选择，先应用环境配置，密钥仅由服务端工厂读取。
    return { llm: {
      ...DEFAULT_SETTINGS.llm,
      baseUrl: process.env.LLM_BASE_URL?.trim() || DEFAULT_SETTINGS.llm.baseUrl,
      model: process.env.LLM_MODEL?.trim() || DEFAULT_SETTINGS.llm.model,
    } }
  }
}

export async function writeRawSettings(settings: AppSettings, dataDir = DEFAULT_DATA_DIR): Promise<void> {
  const validated = AppSettingsSchema.parse(settings)
  await writeJsonAtomic(resolveSafeDataPath(dataDir, 'settings.json'), validated)
}

export async function readAppData(dataDir = DEFAULT_DATA_DIR): Promise<AppData> {
  const filePath = resolveSafeDataPath(dataDir, 'app-data.json')
  try {
    const raw = await readFile(filePath, 'utf8')
    return AppDataSchema.parse(JSON.parse(raw))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return AppDataSchema.parse({ version: 1, notes: [] })
  }
}

export async function writeAppData(data: AppData, dataDir = DEFAULT_DATA_DIR): Promise<AppData> {
  const next = AppDataSchema.parse({ ...data, updatedAt: new Date().toISOString() })
  await writeJsonAtomic(resolveSafeDataPath(dataDir, 'app-data.json'), next)
  return next
}
