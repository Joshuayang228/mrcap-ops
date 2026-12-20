import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, resolve, sep } from 'node:path'
import { AppDataSchema, AppSettingsSchema, DEFAULT_SETTINGS, type AppData, type AppSettings } from '../shared/types.js'

export const DEFAULT_DATA_DIR = resolve(process.cwd(), 'data')

/**
 * 防路径穿越校验：任何读写都必须落在 dataDir 沙箱目录内部。
 */
export function resolveSafeDataPath(dataDir: string, ...segments: string[]): string {
  const root = resolve(dataDir)
  const target = resolve(root, ...segments)
  if (target !== root && !target.startsWith(`${root}${sep}`)) {
    throw new Error('非法数据路径：禁止越界访问数据目录之外的文件')
  }
  return target
}

/** 原子写入 JSON：先写临时文件再 rename，防止中断导致配置损坏。 */
export async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
  await writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf8')
  await rename(tmpPath, filePath)
}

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
