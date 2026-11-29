import type { Object3D } from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { modelList } from './config'
import type { LoadProgress, ModelItem, ModelLoadResult } from './types'

/** 探测文件开头时请求的字节数（只取极小片段，避免重新下载整个模型） */
const SNIFF_BYTES = 160

interface SniffResult {
  /** HTTP 状态码 */
  status: number
  /** 响应是否成功 */
  ok: boolean
  /** 文件开头内容（按文本解码） */
  head: string
}

/**
 * 读取文件开头片段，用于分析加载失败的原因
 * 探测本身失败（如断网、跨域）时返回 null，不影响原始错误
 */
async function sniffFileHead(url: string): Promise<SniffResult | null> {
  try {
    const response = await fetch(url, {
      headers: { Range: `bytes=0-${SNIFF_BYTES - 1}` },
      cache: 'no-store',
    })

    if (!response.ok || !response.body) {
      return { status: response.status, ok: response.ok, head: '' }
    }

    const reader = response.body.getReader()
    const { value } = await reader.read()
    // 拿到开头片段后立即取消，剩余内容不再下载
    await reader.cancel().catch(() => {})

    return {
      status: response.status,
      ok: true,
      head: value ? new TextDecoder().decode(value.subarray(0, SNIFF_BYTES)) : '',
    }
  } catch {
    return null
  }
}

/**
 * 把加载失败翻译成可操作的提示
 * 常见原因：Git LFS 指针未拉取、路径不存在、被开发服务器回退到 index.html
 */
async function describeLoadFailure(url: string, error: unknown): Promise<string> {
  const message = `模型加载失败: ${url}`
  const detail = error instanceof Error && error.message ? `（${error.message}）` : ''
  const info = await sniffFileHead(url)

  if (!info) return `${message}${detail}`

  if (!info.ok) {
    return info.status === 404
      ? `${message}（HTTP 404，文件不存在）`
      : `${message}（HTTP ${info.status}）`
  }

  // Git LFS 未拉取时，浏览器拿到的是指针文本而不是模型二进制
  if (info.head.startsWith('version https://git-lfs')) {
    return `${message}（文件是 Git LFS 指针，真实模型未拉取，请在项目根目录执行 git lfs pull）`
  }

  if (info.head.trimStart().startsWith('<')) {
    return `${message}（返回的是 HTML 页面，通常是路径错误或被开发服务器回退到 index.html）`
  }

  if (url.endsWith('.glb') && !info.head.startsWith('glTF')) {
    return `${message}（文件内容不是有效的 GLB 二进制）`
  }

  return `${message}${detail}`
}

/**
 * 按名称精确移除模型中的节点（连同其子树）
 * 名称需与 GLTFLoader 解析后的 object.name 一致
 * @returns 实际移除的节点数量（便于排查名称不匹配的情况）
 */
function removeNodesByName(root: Object3D, names?: string[]): number {
  if (!names?.length) return 0

  // 先收集再移除，避免在 traverse 过程中修改子节点列表
  const targets: Object3D[] = []
  root.traverse(object => {
    if (names.includes(object.name)) targets.push(object)
  })
  targets.forEach(object => object.removeFromParent())
  return targets.length
}

/**
 * 批量加载 glTF / GLB 模型
 * 模型清单默认取 ./config.ts 的 modelList，也可由调用方传入自定义清单
 * 每个文件权重相同，按文件维度汇总总进度
 */
export function loadGLTFModels(
  onProgress?: (progress: LoadProgress) => void,
  models: ModelItem[] = modelList,
): Promise<ModelLoadResult[]> {
  const loader = new GLTFLoader()
  const totalCount = models.length

  // 每个文件已下载的比例 0 ~ 1
  const shares = new Array(totalCount).fill(0)

  const report = (currentFile: string) => {
    const sum = shares.reduce((acc, value) => acc + value, 0)
    const loadedCount = shares.filter(value => value >= 1).length
    onProgress?.({
      progress: Math.round((sum / totalCount) * 100),
      currentFile,
      loadedCount,
      totalCount,
    })
  }

  const tasks = models.map(
    (model, index) =>
      new Promise<ModelLoadResult>((resolve, reject) => {
        loader.load(
          model.url,
          gltf => {
            // 剔除模型里不需要的构件（如车间的房顶）
            const removed = removeNodesByName(gltf.scene, model.excludeNodes)
            if (import.meta.env.DEV && model.excludeNodes?.length) {
              console.info(
                `[model] ${model.name} 已剔除 ${removed} 个节点（共配置 ${model.excludeNodes.length} 个名称）`,
              )
            }
            shares[index] = 1
            report(model.name)
            resolve({ name: model.name, url: model.url, gltf, grid: model.grid, inside: model.inside })
          },
          event => {
            if (event.total > 0) {
              shares[index] = Math.min(event.loaded / event.total, 0.999)
            } else if (event.lengthComputable) {
              shares[index] = Math.min(event.loaded / event.total, 0.999)
            }
            report(model.name)
          },
          async (error: unknown) => {
            reject(new Error(await describeLoadFailure(model.url, error)))
          },
        )
      }),
  )

  return Promise.all(tasks)
}
