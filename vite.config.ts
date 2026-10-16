import { closeSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { extname, join, relative, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import vue from '@vitejs/plugin-vue'
import { defineConfig, type Plugin } from 'vite'

/** Git LFS 指针文件的固定开头 */
const LFS_POINTER_MAGIC = 'version https://git-lfs.github.com/spec/v1'

/** 需要检查的模型扩展名 */
const MODEL_EXTENSIONS = ['.glb', '.gltf']

/** 识别文件类型时读取的字节数（只读开头，避免载入大模型） */
const SAMPLE_SIZE = 64

/**
 * 判断文件是否为未拉取的 Git LFS 指针文件
 */
function isLfsPointer(file: string): boolean {
  const fd = openSync(file, 'r')

  try {
    const buffer = Buffer.alloc(SAMPLE_SIZE)
    const bytes = readSync(fd, buffer, 0, SAMPLE_SIZE, 0)
    return buffer.subarray(0, bytes).toString('utf8').startsWith(LFS_POINTER_MAGIC)
  } finally {
    closeSync(fd)
  }
}

/**
 * 递归找出目录下所有仍是 Git LFS 指针的模型文件
 */
function findLfsPointers(dir: string): string[] {
  const pointers: string[] = []

  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name)

    if (entry.isDirectory()) {
      pointers.push(...findLfsPointers(fullPath))
      continue
    }

    if (!MODEL_EXTENSIONS.includes(extname(entry.name))) continue
    if (statSync(fullPath).size > 0 && isLfsPointer(fullPath)) {
      pointers.push(fullPath)
    }
  }

  return pointers
}

/**
 * 启动 / 构建前检查静态模型资源
 * 未被拉取的 LFS 指针只会返回一段文本，浏览器端必然出现「模型加载失败」
 */
function lfsModelGuard(): Plugin {
  let root = process.cwd()

  const report = (warn: (message: string) => void) => {
    const publicDir = join(root, 'public')
    if (!existsSync(publicDir)) return

    const pointers = findLfsPointers(publicDir)
    if (!pointers.length) return

    const list = pointers.map(file => `  - ${relative(root, file)}`).join('\n')
    warn(
      `检测到 ${pointers.length} 个模型文件仍是 Git LFS 指针（真实内容未拉取），浏览器无法加载：\n` +
        `${list}\n请在项目根目录执行 git lfs pull 后重新启动。`,
    )
  }

  return {
    name: 'lfs-model-guard',
    configResolved(config) {
      root = config.root
    },
    buildStart() {
      report(message => this.warn(message))
    },
    configureServer(server) {
      report(message => server.config.logger.warn(message))
    },
  }
}

/**
 * 目录拷贝：Windows 下优先用 robocopy（Node fs.cpSync 复制大目录在 Windows 上会原生崩溃），
 * 其他平台回退 fs.cpSync
 */
function copyDirSync(src: string, dst: string): void {
  if (!existsSync(src)) return
  mkdirSync(dst, { recursive: true })

  if (process.platform === 'win32') {
    const result = spawnSync('robocopy', [src, dst, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP'], { encoding: 'utf8' })
    // robocopy 返回码：0 ~ 7 视为成功，>= 8 为失败
    if (result.status !== null && result.status >= 8) {
      throw new Error(`[copy-cesium] robocopy 失败，退出码 ${result.status}`)
    }
    return
  }

  cpSync(src, dst, { recursive: true, force: true })
}

/**
 * 把 Cesium 运行所需的静态资源（Workers / Assets / Widgets / ThirdParty）
 * 在 dev / build 启动前自动拷贝到 public/cesium，
 * 与 src/three/map/cesium-bootstrap.ts 里设置的 window.CESIUM_BASE_URL 对应，
 * 保证瓦片解码 worker 与内置贴图能正常加载
 */
function copyCesiumAssets(): Plugin {
  const src = resolve(process.cwd(), 'node_modules/cesium/Build/Cesium')
  const dst = resolve(process.cwd(), 'public/cesium')

  return {
    name: 'copy-cesium-assets',
    buildStart() {
      try {
        copyDirSync(src, dst)
        console.log('[copy-cesium] Cesium 静态资源已就绪 -> public/cesium')
      } catch (error) {
        console.warn('[copy-cesium] 静态资源拷贝失败：', error)
      }
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [vue(), lfsModelGuard(), copyCesiumAssets()],
  resolve: {
    alias: [
      {
        /**
         * 统一使用 Cesium 官方构建的 ESM 单文件，避免 Vite 处理其源码海量模块导致构建过慢
         * 用正则精确匹配裸模块 id，避免误伤 'cesium/Build/Cesium/Widgets/widgets.css' 等子路径导入
         * 类型检查不受影响：vue-tsc 仍按 node_modules/cesium/Source/Cesium.d.ts 解析
         */
        find: /^cesium$/,
        replacement: resolve(process.cwd(), 'node_modules/cesium/Build/Cesium/index.js'),
      },
    ],
    /**
     * three-base-utils 自带一份 three@0.153，而应用用的是 three@0.186
     * 不做去重时页面里会存在两个 THREE 实例：
     * three-base-utils/loader 返回的 Texture 不是本应用 THREE.Texture 的实例，
     * three 0.186 不会上传它（version 恒为 0），贴图采样为纯黑
     * 去重后统一使用应用安装的 three
     */
    dedupe: ['three'],
  },
})
