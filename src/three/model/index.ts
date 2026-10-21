import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'
import type { Object3D } from 'three'

export interface ModelItem {
  /** 模型名称（用于进度提示） */
  name: string
  /** 模型地址 */
  url: string
  /**
   * 加载完成后需要从模型中移除的节点名（精确匹配，连同其子树一起移除）
   * 用于模型内部把不需要的构件单独成组导出的情况，
   * 例如车间模型里的房顶与厂房是两个独立构件，加载时只保留厂房
   */
  excludeNodes?: string[]
  /**
   * 网格排布：在地面范围内按 columns × rows 均匀铺开
   * 同一模型只加载 / 解析一次，多份实例共用几何体与材质（InstancedMesh），
   * 适合“厂区地面上均匀摆 N 个厂房”这类需求
   */
  grid?: {
    /** 沿 x 方向的列数 */
    columns: number
    /** 沿 z 方向的行数 */
    rows: number
  }
}

export interface ModelLoadResult {
  name: string
  url: string
  gltf: GLTF
  /** 该模型的网格排布配置（未配置时只创建一份） */
  grid?: ModelItem['grid']
}

export interface LoadProgress {
  /** 总进度 0 ~ 100 */
  progress: number
  /** 当前正在下载的文件名称 */
  currentFile: string
  /** 已完成数量 */
  loadedCount: number
  /** 总数量 */
  totalCount: number
}

/**
 * 3D 模型资源清单
 * 集中管理初始化需要加载的模型名称与地址
 */
export const modelList: ModelItem[] = [
  // 当前场景只摆厂房：士兵 / CNC 需要时再打开
  // {
  //   name: 'Soldier.glb',
  //   url: `${import.meta.env.BASE_URL}gltf/Soldier.glb`,
  // },
  {
    name: '机器',
    url: `${import.meta.env.BASE_URL}models/newCnc5.glb`,
  },
  {
    name: '车间',
    url: `${import.meta.env.BASE_URL}models/chejian3.glb`,
    // 该 GLB 里房顶是与厂房分开的独立构件：下面三个 Group 是重叠的穹顶（房顶），
    // 整体位于地面以下（约 y = -824 ~ -631），加载后直接剔除，只保留厂房主体
    excludeNodes: [
      'Group-1315655-216-62',
      'Group-1315655-218-992',
      'Group-1315655-184-194',
    ],
    // 在厂区地面上按 4 列 × 2 行均匀铺 8 个厂房
    // 只下载 / 解析一次，8 份实例共用同一份几何体与材质
    grid: { columns: 4, rows: 2 },
  },
  // { name: 'CNC', url: `${import.meta.env.BASE_URL}models/cnc.glb` },
]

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
 * 模型清单直接使用本模块的 modelList，无需调用方传入
 * 每个文件权重相同，按文件维度汇总总进度
 */
export function loadGLTFModels(
  onProgress?: (progress: LoadProgress) => void,
): Promise<ModelLoadResult[]> {
  const models = modelList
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
            resolve({ name: model.name, url: model.url, gltf, grid: model.grid })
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
