import * as THREE from 'three'
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import {
  createCamera,
  createOrbitControls,
  createRenderer,
  createScene,
  type OrbitControlsOptions,
} from '../utils/init'
import { createAmbientLight, createDirectionalLight } from '../utils/light'
import {
  loadGLTFModels,
  type LoadProgress,
  type ModelLoadResult,
} from '../model/index'
import { CreateCommunityOutline } from '../dimian/index'
import type { CesiumMap } from '../map/CesiumMap'

export interface ThreeBaseOptions {
  /** 加载进度回调 */
  onProgress?: (progress: LoadProgress) => void
  /** 相机控件（OrbitControls）配置 */
  controls?: OrbitControlsOptions
  /**
   * Cesium 地球底图容器；传入即启用「地图模式」：
   * three 画布透明化叠加在 Cesium 影像之上，相机姿态每帧镜像同步
   * 未传入时保持纯 three 场景（默认背景色），不加载 Cesium 相关代码
   */
  mapContainer?: HTMLElement
}

/**
 * Three.js 基础场景封装
 * 负责组合初始化工具、灯光工具、模型加载、渲染循环以及资源销毁
 */
export default class ThreeBase {
  /** 挂载容器 */
  container: HTMLElement

  /** 加载完成的模型，用于资源销毁 */
  modelResults: ModelLoadResult[] = []

  scene!: THREE.Scene
  camera!: THREE.PerspectiveCamera
  renderer!: THREE.WebGLRenderer

  /** 相机控件：轨道控制（左键旋转 / 右键平移 / 滚轮缩放） */
  controls!: OrbitControls

  /** 渲染帧 id */
  animationId = 0

  /** 地图模式下的 Cesium 底图（initMap 完成前为 null） */
  map: CesiumMap | null = null

  constructor(container: HTMLElement, options: ThreeBaseOptions = {}) {
    this.container = container
    this.onProgress = options.onProgress
    this.controlsOptions = options.controls
    this.mapContainer = options.mapContainer
  }

  /** 加载进度回调（由外部注入） */
  private onProgress?: ThreeBaseOptions['onProgress']

  /** 相机控件配置（由外部注入） */
  private controlsOptions?: ThreeBaseOptions['controls']

  /** Cesium 底图容器（由外部注入，传入即启用地图模式） */
  private mapContainer?: HTMLElement

  async init() {
    const mapMode = Boolean(this.mapContainer)

    // 场景、相机、渲染器（通用初始化逻辑已抽离到 utils/init）
    // 地图模式：场景不设背景、画布开 alpha，透出底下 Cesium 的地球影像
    this.scene = createScene({ background: mapMode ? null : undefined })
    this.camera = createCamera(this.container)
    this.renderer = createRenderer(this.container, { alpha: mapMode })

    // 相机控件（创建逻辑抽离到 utils/init）
    this.controls = createOrbitControls(
      this.camera,
      this.renderer.domElement,
      this.controlsOptions,
    )

    // 灯光（创建逻辑抽离到 utils/light，是否入场景由调用方决定）
    this.scene.add(createAmbientLight())
    this.scene.add(createDirectionalLight())

    // 网格地面参考
    // const grid = new THREE.GridHelper(20, 20, 0x444444, 0x2a2a2a)
    // this.scene.add(grid)

    // 初始加载指定模型（模型清单由 model 模块内部的 modelList 提供）
    const results = await loadGLTFModels(this.onProgress)
    this.modelResults = results
    // results.forEach((result, index) => {
    //   const model = result.gltf.scene
    //   // 两个模型沿 x 轴并排摆放，间距 3
    //   model.position.x = (index - (results.length - 1) / 2) * 3
    //   this.scene.add(model)
    // })
    // 地面
    this.scene.add(new CreateCommunityOutline().self)

    // 地图底图异步加载（不阻塞主场景，ready 之前每帧只渲染 three）
    this.initMap()

    window.addEventListener('resize', this.handleResize)
    this.animate()
  }

  /**
   * 初始化地图底图（异步加载 Cesium，资源较重）
   * 仅在构造时传入了 mapContainer 的情况下启用；初始化失败时静默降级为纯 three 场景
   */
  private async initMap(): Promise<void> {
    const container = this.mapContainer
    if (!container) return

    try {
      // 动态 import：未启用地图模式的项目不会把 Cesium 打进主包
      const { CesiumMap } = await import('../map/CesiumMap')
      if (container !== this.mapContainer) return // 等待期间已被销毁 / 重建

      const map = new CesiumMap(container)
      this.map = map
      await map.init()
    } catch (error) {
      console.error('[ThreeBase] 地图初始化失败，继续以三维模式运行', error)
      this.map = null
    }
  }

  // 后期处理
  setPasses = () =>{
    
  }
  handleResize = () => {
    const { clientWidth, clientHeight } = this.container
    this.camera.aspect = clientWidth / clientHeight
    this.camera.updateProjectionMatrix()
    this.renderer.setSize(clientWidth, clientHeight)
    this.map?.resize()
  }

  animate = () => {
    this.animationId = requestAnimationFrame(this.animate)
    // 阻尼与自动旋转需要逐帧更新
    this.controls.update()

    // 地图模式：先刷新相机矩阵 → 把相机姿态镜像给 Cesium → 先渲染真实底图，再叠加 three
    if (this.map?.ready) {
      this.camera.updateMatrixWorld(true)
      this.map.syncFromThreeCamera(this.camera)
      this.map.render()
    }

    this.renderer.render(this.scene, this.camera)
  }

  dispose() {
    // 0. 销毁地图（Cesium viewer：停内部循环、释放 GPU / WebGL）
    this.map?.dispose()
    this.map = null

    cancelAnimationFrame(this.animationId)
    window.removeEventListener('resize', this.handleResize)

    // 移除相机控件绑定的 DOM 事件监听
    this.controls.dispose()

    // 释放模型占用的几何体、材质与纹理
    this.modelResults.forEach(({ gltf }) => {
      gltf.scene.traverse(object => {
        if (!(object instanceof THREE.Mesh)) return
        const mesh = object as THREE.Mesh
        mesh.geometry?.dispose()

        const materials = Array.isArray(mesh.material)
          ? mesh.material
          : [mesh.material]
        materials.forEach(material => {
          Object.values(material).forEach(value => {
            if (value && typeof value === 'object' && 'isTexture' in value) {
              ;(value as THREE.Texture).dispose()
            }
          })
          material.dispose()
        })
      })
    })

    this.renderer.dispose()
    this.renderer.domElement.remove()
  }
}