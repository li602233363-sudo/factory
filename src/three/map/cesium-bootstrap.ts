/**
 * Cesium 需要通过 window.CESIUM_BASE_URL 定位 Workers / Assets / Widgets 等运行时资源
 * 本文件必须最先被 import（放在 import cesium 之前），保证打包后资源路径正确
 * 对应的静态资源由 vite.config.ts 的 copy-cesium-assets 插件拷贝到 public/cesium
 */

declare global {
  interface Window {
    /** Cesium 运行时静态资源（Workers / Assets / Widgets）的根路径 */
    CESIUM_BASE_URL?: string
  }
}

if (typeof window !== 'undefined') {
  const base = (import.meta.env.BASE_URL || './').replace(/\/?$/, '/')
  window.CESIUM_BASE_URL = window.CESIUM_BASE_URL || `${base}cesium/`
}

export {}
