/**
 * three-base-utils 只发布了 js 产物，这里补齐用到的子模块声明
 */
declare module 'three-base-utils/loader' {
  import type * as THREE from 'three'

  /** 按同步方式创建 Texture（图片由内部异步加载，加载完成后自动上传显存） */
  export function loadTexture(url: string): THREE.Texture
}
