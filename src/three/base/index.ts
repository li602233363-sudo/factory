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
  type ModelInsideRule,
  type ModelLoadResult,
} from '../model/index'
import { CreateCommunityOutline } from '../dimian/index'
import type { CesiumMap } from '../map/CesiumMap'
import {
  createGridPlacements,
  createInteriorPlacements,
  type GridPlacement,
} from '../utils/layout'

/** 模型落地时统一保留的离地间隙（相对地面 y = 0） */
const MODEL_GROUND_CLEARANCE = 0.2
/** 参与“落地”计算的网格最少顶点数：低于该值且尺寸很小的视为导出碎片 */
const MIN_BOUNDS_VERTEX_COUNT = 12
/** 参与“落地”计算的网格最小包围盒对角线，低于该值视为导出碎片 */
const MIN_BOUNDS_FRAGMENT_SIZE = 1
/** 实例化后整片模型的三角形数告警阈值：超过后建议减少实例数或换低模 */
const INSTANCE_TRIANGLE_WARN = 5_000_000

/** 已摆放模型的关键信息：供内嵌模型（如机器摆进车间）定位使用 */
interface PlacedModelInfo {
  /** 模型每一份实例的摆放（原点位置 + 绕 y 旋转） */
  placements: GridPlacement[]
  /** 单份实例未旋转时的占地尺寸（x 向宽、z 向深） */
  footprint: THREE.Vector2
  /** 模型自身包围盒中心（模型局部坐标） */
  center: THREE.Vector3
}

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

  /**
   * 实例代数：每次 dispose()（场景重建 / 组件卸载）自增，
   * 用于让等待 `await import('cesium')` / 底图初始化的旧实例自动作废，
   * 避免它在同一个容器里叠建第二个 Viewer。
   */
  private generation = 0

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

    // 地面（先创建：模型的均匀排布以地面范围为准）
    const ground = new CreateCommunityOutline().self
    this.scene.add(ground)
    ground.updateMatrixWorld(true)
    const groundBounds = new THREE.Box3().setFromObject(ground)

    // 初始加载指定模型（模型清单由 model 模块内部的 modelList 提供）
    const results = await loadGLTFModels(this.onProgress)
    this.modelResults = results
    // 第一遍：摆放模型自身（车间等），并记录每份实例的位置 / 朝向 / 占地，
    // 供第二遍把机器等内嵌模型摆进这些实例内部
    const placedModels = new Map<string, PlacedModelInfo>()

    results.forEach(result => {
      // 内嵌模型（inside）要等目标模型摆好，留到第二遍处理
      if (result.inside) return

      const model = result.gltf.scene

      // 统一抬高到地面（y = 0）之上：
      // 先量取模型自身的包围盒底部 y，再把整模型往上抬，
      // 使其最低点落在 MODEL_GROUND_CLEARANCE 处，适配不同尺寸的模型。
      // CAD 导出的模型常夹带零星碎片（例如 6 个顶点的小三角面），
      // 它们可能落到地面以下很远，会把包围盒拉低导致整个模型被抬得过高，
      // 因此量取落地高度时忽略这类又小又少顶点的碎片。
      model.updateMatrixWorld(true)
      const bounds = this.measureModelBounds(model)
      const lift = MODEL_GROUND_CLEARANCE - bounds.min.y
      const size = bounds.getSize(new THREE.Vector3())

      // 没有配置网格：只创建一份，放在原点（保持模型自身坐标系）
      if (!result.grid) {
        model.position.y += lift
        this.scene.add(model)
        // 单份模型保持自身坐标系（原点即模型原点，不旋转），同样登记供内嵌模型使用
        placedModels.set(result.name, {
          placements: [{ position: new THREE.Vector3(), rotationY: 0 }],
          footprint: new THREE.Vector2(size.x, size.z),
          center: bounds.getCenter(new THREE.Vector3()),
        })
        return
      }

      // 配置了网格：按地面范围均匀铺成 columns × rows
      // 长条形厂房放不进单元格时会自动旋转 90°；
      // 多份实例用 InstancedMesh 复用同一份几何体与材质，不会把百兆模型复制 N 份
      const placements = createGridPlacements({
        area: groundBounds,
        footprint: new THREE.Vector2(size.x, size.z),
        center: bounds.getCenter(new THREE.Vector3()),
        columns: result.grid.columns,
        rows: result.grid.rows,
      })
      this.addInstancedModel(model, placements, lift)
      placedModels.set(result.name, {
        placements,
        footprint: new THREE.Vector2(size.x, size.z),
        center: bounds.getCenter(new THREE.Vector3()),
      })
    })

    // 第二遍：把 inside 配置的模型（如机器）摆进目标模型（车间）的每一份实例内部
    results.forEach(result => {
      const rule = result.inside
      if (!rule) return

      const target = placedModels.get(rule.target)
      if (!target) {
        console.warn(`[model] ${result.name} 的 inside.target「${rule.target}」不存在，已跳过`)
        return
      }

      const model = result.gltf.scene
      model.updateMatrixWorld(true)
      const bounds = this.measureModelBounds(model)
      const lift = MODEL_GROUND_CLEARANCE - bounds.min.y
      const size = bounds.getSize(new THREE.Vector3())

      const placements = createInteriorPlacements({
        buildings: target.placements,
        buildingFootprint: target.footprint,
        buildingCenter: target.center,
        footprint: new THREE.Vector2(size.x, size.z),
        center: bounds.getCenter(new THREE.Vector3()),
        columns: rule.columns,
        rows: rule.rows,
        marginRatio: rule.marginRatio,
      })

      // 内嵌模型全在车间内部：关闭投影，避免实例数把阴影开销放大 N 倍
      this.addInstancedModel(model, placements, lift, { castShadow: false })

      if (import.meta.env.DEV) {
        this.reportInstanceCost(result.name, model, placements.length, rule)
      }
    })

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
    const generation = this.generation

    try {
      // 动态 import：未启用地图模式的项目不会把 Cesium 打进主包
      const { CesiumMap } = await import('../map/CesiumMap')
      // 等待动态 import 期间本实例可能已被销毁 / 重建（mapContainer 是同一个 DOM，
      // 无法据此区分新旧实例，需用代数 generation 判断）
      if (generation !== this.generation || container !== this.mapContainer) return

      const map = new CesiumMap(container)
      this.map = map
      await map.init()

      // init 完成后本实例若已被销毁 / 重建：回收刚创建的地图，避免容器残留 Viewer
      if (generation !== this.generation) {
        map.dispose()
        if (this.map === map) this.map = null
        return
      }
    } catch (error) {
      // 等待期间已被销毁 / 重建：这本就不是本实例的初始化错误，静默丢弃
      if (generation !== this.generation) return
      console.error('[ThreeBase] 地图初始化失败，继续以三维模式运行', error)
      this.map = null
    }
  }

  /**
   * 量取模型的包围盒，用于“落地”与居中对齐
   * CAD 导出的模型常夹带零星碎片（例如 6 个顶点的小三角面），
   * 它们可能落到地面以下很远，会把包围盒拉低导致整个模型被抬得过高，
   * 因此忽略这类又小又少顶点的碎片
   */
  private measureModelBounds(root: THREE.Object3D): THREE.Box3 {
    const bounds = new THREE.Box3()
    root.traverse(object => {
      if (!(object instanceof THREE.Mesh)) return
      const position = object.geometry?.getAttribute('position')
      if (!position) return

      const objectBounds = new THREE.Box3().setFromObject(object)
      const diagonal = objectBounds.getSize(new THREE.Vector3()).length()
      const isFragment =
        position.count < MIN_BOUNDS_VERTEX_COUNT && diagonal < MIN_BOUNDS_FRAGMENT_SIZE
      if (isFragment) return

      bounds.union(objectBounds)
    })
    // 全部都是碎片等极端情况下，退回整模型包围盒，保证仍有基准
    if (bounds.isEmpty()) bounds.setFromObject(root)
    return bounds
  }

  /**
   * 用 InstancedMesh 把同一模型在场景中铺开成多份实例
   * 几何体与材质全程只保留一份，每份实例只多一组实例矩阵，
   * 避免 clone 出上千个网格导致 draw call 成倍增长
   */
  private addInstancedModel(
    source: THREE.Object3D,
    placements: GridPlacement[],
    lift: number,
    /**
     * 可选的渲染覆盖项
     * castShadow：内嵌在车间内部的模型看不见投影，关掉可省下 N 倍阴影绘制
     */
    options: { castShadow?: boolean } = {},
  ) {
    // 实例矩阵需要网格相对模型根节点的世界矩阵，先刷新一次
    source.updateMatrixWorld(true)

    // 每个实例的世界矩阵 = 摆放变换（平移 + 绕 y 旋转）× 网格自身的矩阵
    const matrix = new THREE.Matrix4()
    source.traverse(object => {
      if (!(object instanceof THREE.Mesh)) return
      // 骨骼网格无法直接实例化（厂房这类静态模型用不到，安全跳过）
      if ((object as THREE.SkinnedMesh).isSkinnedMesh) return

      const instanced = new THREE.InstancedMesh(
        object.geometry,
        object.material,
        placements.length,
      )
      placements.forEach((placement, index) => {
        matrix.makeRotationY(placement.rotationY)
        matrix.setPosition(placement.position.x, placement.position.y + lift, placement.position.z)
        matrix.multiply(object.matrixWorld)
        instanced.setMatrixAt(index, matrix)
      })
      instanced.instanceMatrix.needsUpdate = true
      // 实例矩阵只写一次：标记为静态用途，避免每帧回传整块矩阵缓冲
      instanced.instanceMatrix.setUsage(THREE.StaticDrawUsage)
      // 实例位置固定，关掉矩阵自更新，省掉每帧的矩阵合成
      instanced.matrixAutoUpdate = false
      instanced.updateMatrix()
      instanced.castShadow = options.castShadow ?? object.castShadow
      instanced.receiveShadow = object.receiveShadow
      // 实例分散在整个地面上，必须按全部实例重算包围球，否则会被视锥误剔除
      instanced.computeBoundingSphere()
      this.scene.add(instanced)
    })
  }

  /**
   * DEV 下统计实例化后的渲染成本（单份面数 × 实例数）
   * 数量超出阈值时给出提示，便于按需调整 inside.columns / inside.rows
   */
  private reportInstanceCost(
    name: string,
    source: THREE.Object3D,
    count: number,
    rule: ModelInsideRule,
  ) {
    let triangles = 0
    source.traverse(object => {
      if (!(object instanceof THREE.Mesh)) return
      if ((object as THREE.SkinnedMesh).isSkinnedMesh) return
      const geometry = object.geometry
      const index = geometry.getIndex()
      triangles += (index ? index.count : geometry.attributes.position.count) / 3
    })

    const total = Math.round(triangles * count)
    console.info(
      `[model] ${name}：每间 ${rule.columns} × ${rule.rows} 台，共 ${count} 个实例，` +
        `约 ${(total / 10000).toFixed(1)} 万面（单份 ${(triangles / 10000).toFixed(1)} 万面）`,
    )

    if (total > INSTANCE_TRIANGLE_WARN) {
      console.warn(
        `[model] ${name} 实例化后约 ${(total / 10000).toFixed(1)} 万面，已超过 ` +
          `${(INSTANCE_TRIANGLE_WARN / 10000).toFixed(0)} 万面，建议减少 inside.columns / inside.rows 或换低模`,
      )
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
    // 代数自增：让仍在等待动态 import / 底图初始化的异步流程作废
    this.generation++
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