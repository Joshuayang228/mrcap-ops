import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ProductItemSchema,
  ProductsRegistrySchema,
  WorkspaceConfigSchema,
  type ProductItem,
  type ProductsRegistry,
  type WorkspaceConfig,
} from '../../shared/ops-types.js'

const MODULE_DIR = dirname(fileURLToPath(import.meta.url))
export const PACKAGE_ROOT = resolve(MODULE_DIR, '..', '..')
export const EXAMPLE_WORKSPACE_DIR = resolve(PACKAGE_ROOT, 'examples', 'workspace')

/**
 * 解析当前生效的运营工作区目录。
 *
 * 背景：开源引擎 `mrcap-ops` 禁止内置任何个人私有产品路径或凭据；实际业务配置通过外部私有目录注入。
 * 设计意图：优先读取 `MRCAP_OPS_WORKSPACE`，未显式配置时检查兄弟私有目录（`../../ops-workspace`），
 * 最终回退到仓库自带的零私有示例目录 `examples/workspace/`，确保任何人 clone 后都能零配置启动体验。
 * 关键约束：开源仓内绝不硬编码特定用户绝对路径，只做相对约定探测与显式环境变量优先。
 */
export function resolveWorkspaceDir(explicitDir?: string): { dir: string; isExample: boolean } {
  const fromArg = explicitDir?.trim()
  if (fromArg) return { dir: resolve(fromArg), isExample: false }

  const fromEnv = process.env.MRCAP_OPS_WORKSPACE?.trim()
  if (fromEnv) return { dir: resolve(fromEnv), isExample: false }

  const siblingPrivate = resolve(PACKAGE_ROOT, '..', '..', 'ops-workspace')
  if (existsSync(resolve(siblingPrivate, 'products.json'))) {
    return { dir: siblingPrivate, isExample: false }
  }

  return { dir: EXAMPLE_WORKSPACE_DIR, isExample: true }
}

/**
 * 防路径穿越校验：工作区任何读写都必须严格落在 workspaceDir 内部。
 */
export function resolveWorkspacePath(workspaceDir: string, ...segments: string[]): string {
  const root = resolve(workspaceDir)
  const target = resolve(root, ...segments)
  if (target !== root && !target.startsWith(`${root}${sep}`)) {
    throw new Error('非法工作区路径：禁止越界访问工作区之外的文件')
  }
  return target
}

/**
 * 零依赖加载工作区 `.env` 文件（不覆盖进程已显式设置的环境变量）。
 */
export function loadWorkspaceEnv(workspaceDir: string): void {
  const envPath = resolveWorkspacePath(workspaceDir, '.env')
  if (!existsSync(envPath)) return
  const content = readFileSync(envPath, 'utf8')
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    let val = line.slice(eq + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1)
    }
    if (key && !(key in process.env)) {
      process.env[key] = val
    }
  }
}

async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
  await writeFile(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  await rename(tmpPath, filePath)
}

export async function readWorkspaceConfig(workspaceDir: string): Promise<WorkspaceConfig> {
  const filePath = resolveWorkspacePath(workspaceDir, 'workspace.json')
  try {
    const raw = await readFile(filePath, 'utf8')
    return WorkspaceConfigSchema.parse(JSON.parse(raw))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return WorkspaceConfigSchema.parse({})
    }
    throw error
  }
}

export async function readProductsRegistry(workspaceDir: string): Promise<ProductsRegistry> {
  const filePath = resolveWorkspacePath(workspaceDir, 'products.json')
  try {
    const raw = await readFile(filePath, 'utf8')
    return ProductsRegistrySchema.parse(JSON.parse(raw))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return ProductsRegistrySchema.parse({ version: 1, products: [] })
    }
    throw error
  }
}

export async function upsertProductInRegistry(
  workspaceDir: string,
  incoming: ProductItem,
): Promise<ProductsRegistry> {
  const validated = ProductItemSchema.parse(incoming)
  const current = await readProductsRegistry(workspaceDir)
  const idx = current.products.findIndex((p) => p.id === validated.id)
  const nextProducts = [...current.products]
  if (idx >= 0) {
    nextProducts[idx] = validated
  } else {
    nextProducts.push(validated)
  }
  const next: ProductsRegistry = { version: 1, products: nextProducts }
  await writeJsonAtomic(resolveWorkspacePath(workspaceDir, 'products.json'), next)
  return next
}
