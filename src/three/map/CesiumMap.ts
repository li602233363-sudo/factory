// 必须在 import cesium 之前先执行，设置资源访问路径
import './cesium-bootstrap'
import * as Cesium from 'cesium'
import 'cesium/Build/Cesium/Widgets/widgets.css'
import * as THREE from 'three'
import { mapConfig, type MapConfig } from './config'
import { GeoAnchor } from './GeoAnchor'
import { syncCesiumFromThree } from './CameraSync'

/** 角度 -> 弧度 */
const DEG2RAD = Math.PI / 180

/** 等待若干毫秒 */
function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * CesiumMap —— 真实地球底图封装
 *
 * 职责：
 *  1. 创建 Cesium Viewer（关闭默认控件与默认 Ion 影像，避免无 token 报错 / 黑屏）
 *  2. 叠加天地图矢量底图（vec_w 底图 + cva_w 注记），未配置密钥时回退 ArcGIS 在线影像
 *  3. 启用全球真实地形：优先 Cesium World Terrain（需 Ion token），否则回退 ArcGIS Terrain3D
 *  4. 采样锚点（config.center）的真实海拔，构建 GeoAnchor 供 three ⇄ 地球坐标换算
 *  5. 对外提供每帧 render() / 相机同步 / resize / dispose
 */
export class CesiumMap {
  /** Cesium 挂载容器 */
  private readonly container: HTMLElement
  /** 合并后的地图配置 */
  private readonly config: MapConfig

  /** Cesium 视图实例，init 成功前为 null */
  viewer: Cesium.Viewer | null = null
  /** 地理锚点（three 世界原点对应的地球位置） */
  anchor: GeoAnchor | null = null
  /** init 是否已完成（完成前每帧渲染 / 相机同步都会跳过） */
  ready = false
  private disposed = false
  /** 地形服务是否可用（不可用时海拔采样直接返回 0） */
  private terrainOk = false

  constructor(container: HTMLElement, overrides: Partial<MapConfig> = {}) {
    this.container = container
    this.config = { ...mapConfig, ...overrides }
  }

  /**
   * 判断指定 Viewer 是否仍归本实例所有且尚未被销毁。
   *
   * init() 内有多处 await（影像 / 地形 / 海拔采样，常触发网络请求），
   * 期间可能被 dispose() 销毁（切换「纯三维 / 地图模式」、组件卸载、HMR 重载等）。
   * 若销毁后仍继续使用旧 viewer，会触发 Cesium 的
   * 「Cannot read properties of undefined (reading 'scene')」崩溃
   * （Viewer.scene 读取 _cesiumWidget，而 destroy() 将其置为 undefined）。
   */
  private alive(viewer: Cesium.Viewer): boolean {
    return !this.disposed && this.viewer === viewer && !viewer.isDestroyed()
  }

  async init(): Promise<void> {
    const { center, scale, ionToken } = this.config

    if (ionToken) {
      Cesium.Ion.defaultAccessToken = ionToken
    }

    const viewer = new Cesium.Viewer(this.container, {
      baseLayer: false, // 不使用默认 Ion 影像，底图由下方自定义
      animation: false,
      timeline: false,
      geocoder: false,
      homeButton: false,
      sceneModePicker: false,
      baseLayerPicker: false,
      navigationHelpButton: false,
      fullscreenButton: false,
      infoBox: false,
      selectionIndicator: false,
      shouldAnimate: false,
      useDefaultRenderLoop: false, // 由 three 的 rAF 统一驱动
    })
    this.viewer = viewer

    const scene = viewer.scene
    scene.globe.baseColor = Cesium.Color.fromCssColorString('#0b2233')
    scene.globe.enableLighting = false
    scene.globe.depthTestAgainstTerrain = false
    scene.backgroundColor = Cesium.Color.fromCssColorString('#050a10')
    if (scene.skyAtmosphere) scene.skyAtmosphere.show = true

    // 关闭 Cesium 默认天体：它们挂在天球上，会随相机移动并在画面中央投影成灰暗小圆点
    if (scene.moon) scene.moon.show = false

    await this.setupImagery()
    if (!this.alive(viewer)) return // 等待期间已被销毁，中止初始化
    await this.setupTerrain()
    if (!this.alive(viewer)) return // 等待期间已被销毁，中止初始化
    await this.setupOsmBuildings()
    if (!this.alive(viewer)) return // 等待期间已被销毁，中止初始化

    // 采样锚点处的真实海拔，用于厂区贴地
    const groundHeight = await this.sampleGroundHeight(center.lng, center.lat)
    if (!this.alive(viewer)) return // 采样期间已被销毁，中止初始化
    center.height = groundHeight

    this.anchor = new GeoAnchor({
      lng: center.lng,
      lat: center.lat,
      height: groundHeight,
      scale,
      heading: this.config.heading,
    })

    // 初始视野：俯视锚点，three 相机接管后每帧被镜像覆盖
    if (!this.alive(viewer)) return
    const frustum = viewer.camera.frustum as Cesium.PerspectiveFrustum
    frustum.fov = this.config.fov * DEG2RAD

    this.ready = true
    console.log(
      `[CesiumMap] ready @ ${center.lng.toFixed(6)}, ${center.lat.toFixed(6)}, ` +
        `海拔 ${groundHeight.toFixed(1)}m`,
    )
  }

  // ---------------- 底图影像 ----------------

  /** 用一张 level0 全球瓦片探测天地图可用性（密钥无效 / 未加白名单 / 网络受限时失败） */
  private detectTiandituTile(tk: string, timeoutMs = 8000): Promise<boolean> {
    const url =
      'https://t0.tianditu.gov.cn/vec_w/wmts?service=wmts&request=GetTile&version=1.0.0' +
      '&LAYER=vec&style=default&tileMatrixSet=w&format=tiles&TileMatrix=0&TileRow=0&TileCol=0' +
      `&tk=${tk}`

    return new Promise(resolve => {
      const img = new Image()
      let done = false
      const finish = (ok: boolean) => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve(ok)
      }
      const timer = setTimeout(() => finish(false), timeoutMs)
      img.onload = () => finish(true)
      img.onerror = () => finish(false)
      img.src = url
    })
  }

  private async setupImagery(): Promise<void> {
    const tk = this.config.tiandituTk

    if (!tk) {
      console.warn(
        '[CesiumMap] 未配置 VITE_TIANDITU_TK（天地图密钥），' +
          '底图回退 ArcGIS 在线影像。在项目根目录 .env 中配置后重启 dev 即可使用天地图。',
      )
      await this.addArcGisImagery()
      return
    }

    const tiandituOk = await this.detectTiandituTile(tk)
    if (!tiandituOk) {
      console.warn(
        '[CesiumMap] 天地图瓦片拉取失败（tk 无效 / 未配置域名白名单 / 网络受限），' +
          '底图自动回退 ArcGIS 在线影像。请到天地图控制台把当前访问域名加入白名单后重启 dev。',
      )
      await this.addArcGisImagery()
      return
    }

    // 天地图矢量底图 + 中文注记（任一图层失败不阻塞整体）
    await this.addTiandituLayer('vec_w', 'vec', tk)
    await this.addTiandituLayer('cva_w', 'cva', tk)
  }

  private async addTiandituLayer(
    layerPath: string,
    layerName: string,
    tk: string,
  ): Promise<void> {
    try {
      const provider = this.createTiandituProvider(layerPath, layerName, tk)
      this.viewer?.imageryLayers.add(new Cesium.ImageryLayer(provider))
    } catch (error) {
      console.warn(`[CesiumMap] 天地图 ${layerName} 图层加载失败`, error)
    }
  }

  private async addArcGisImagery(): Promise<void> {
    try {
      const provider = await Cesium.ArcGisMapServerImageryProvider.fromUrl(
        'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer',
        { enablePickFeatures: false },
      )
      this.viewer?.imageryLayers.add(new Cesium.ImageryLayer(provider))
    } catch (error) {
      console.warn('[CesiumMap] ArcGIS 在线影像加载失败', error)
    }
  }

  /**
   * 构建天地图 WMTS Provider（vec_w 矢量 / cva_w 注记）
   * KVP + 模板占位符混合：把 tk 与固定参数写在 url，
   * Cesium 用 WebMapTileServiceImageryProvider 填充 {TileMatrix}/{TileRow}/{TileCol}
   */
  private createTiandituProvider(
    layerPath: string,
    layerName: string,
    tk: string,
  ): Cesium.WebMapTileServiceImageryProvider {
    const url =
      `https://t{s}.tianditu.gov.cn/${layerPath}/wmts?` +
      `service=wmts&request=GetTile&version=1.0.0&LAYER=${layerName}` +
      `&style=default&tileMatrixSet=w&format=tiles` +
      `&TileMatrix={TileMatrix}&TileRow={TileRow}&TileCol={TileCol}&tk=${tk}`

    return new Cesium.WebMapTileServiceImageryProvider({
      url,
      layer: layerName,
      style: 'default',
      format: 'tiles',
      tileMatrixSetID: 'w',
      subdomains: ['0', '1', '2', '3', '4', '5', '6', '7'],
      tilingScheme: new Cesium.WebMercatorTilingScheme(),
      maximumLevel: this.config.tiandituMaxLevel,
      enablePickFeatures: false,
    })
  }

  // ---------------- 地形 ----------------

  private async setupTerrain(): Promise<void> {
    try {
      let provider: Cesium.TerrainProvider
      if (this.config.ionToken) {
        provider = await Cesium.createWorldTerrainAsync()
      } else {
        console.warn(
          '[CesiumMap] 未配置 VITE_CESIUM_ION_TOKEN，地形使用 ArcGIS Terrain3D（开放服务）。' +
            '配置 token 后重启 dev 可切换为 Cesium World Terrain。',
        )
        // 注意：ArcGIS ImageServer 不是 quantized-mesh 服务，没有 layer.json，
        // 不能用 CesiumTerrainProvider（请求 layer.json 会 400，静默退化成平面），
        // 必须用 Cesium 为 ArcGIS 专用的 ArcGISTiledElevationTerrainProvider
        provider = await Cesium.ArcGISTiledElevationTerrainProvider.fromUrl(
          'https://elevation3d.arcgis.com/arcgis/rest/services/WorldElevation3D/Terrain3D/ImageServer',
        )
      }
      if (this.viewer) this.viewer.terrainProvider = provider
      this.terrainOk = true
    } catch (error) {
      this.terrainOk = false
      console.warn('[CesiumMap] 真实地形加载失败，降级为椭球面（厂区按海拔 0 锚定）', error)
    }
  }

  // ---------------- OSM 3D 建筑 ----------------

  /**
   * 叠加 Cesium Ion 全球 OSM 白模 3D 建筑（3D Tiles），让「地图上的楼」也立起来
   * 需要 VITE_CESIUM_ION_TOKEN；中国大陆 OSM 建筑覆盖有限，部分区域可能无数据
   */
  private async setupOsmBuildings(): Promise<void> {
    if (!this.config.osmBuildings) return
    if (!this.config.ionToken) {
      console.warn('[CesiumMap] 未配置 VITE_CESIUM_ION_TOKEN，跳过 OSM 3D 建筑图层')
      return
    }
    try {
      const tileset = await Cesium.createOsmBuildingsAsync()
      this.viewer?.scene.primitives.add(tileset)
      console.log('[CesiumMap] OSM 3D 建筑图层已加载')
    } catch (error) {
      console.warn('[CesiumMap] OSM 3D 建筑加载失败（网络受限 / token 无效）', error)
    }
  }

  /**
   * 采样指定经纬度的真实海拔（供锚点贴地）
   *
   * 采样手段按可用性依次降级：
   *  1. sampleTerrainMostDetailed：精度最高，但要求 provider 提供 availability
   *     （Cesium World Terrain 支持；ArcGIS provider 不支持，会直接抛错）
   *  2. sampleTerrain(level)：按指定层级直接请求地形切片，任意 provider 都支持，
   *     且不依赖地图已开始渲染（init 阶段 useDefaultRenderLoop=false，globe.getHeight 必为空）
   *  3. 轮询 globe.getHeight：需要先手动 render() 推进地形瓦片加载，否则永远是 undefined
   */
  private async sampleGroundHeight(lng: number, lat: number): Promise<number> {
    const viewer = this.viewer
    if (!this.terrainOk || !viewer) return 0

    const provider = viewer.terrainProvider
    const carto = Cesium.Cartographic.fromDegrees(lng, lat, 0)

    // 1. 最精细采样（有 availability 的 provider，如 Cesium World Terrain）
    if (provider.availability) {
      try {
        await Promise.race([
          Cesium.sampleTerrainMostDetailed(provider, [carto]),
          delay(8000),
        ])
        if (Number.isFinite(carto.height)) return carto.height
      } catch (error) {
        console.warn('[CesiumMap] sampleTerrainMostDetailed 采样失败，降级按层级采样', error)
      }
    }

    // 2. 固定层级采样（ArcGIS Terrain3D 走这里；level 12 分辨率约 30m，足够厂区贴地）
    try {
      await Promise.race([Cesium.sampleTerrain(provider, 12, [carto]), delay(8000)])
      if (Number.isFinite(carto.height)) return carto.height
    } catch (error) {
      console.warn('[CesiumMap] sampleTerrain 采样失败，降级 globe.getHeight 轮询', error)
    }

    // 3. 渲染轮询兜底：每轮手动渲染让地球加载锚点附近地形瓦片，再读插值高度
    for (let i = 0; i < 20 && !this.disposed; i++) {
      viewer.render()
      const height = viewer.scene.globe.getHeight(carto)
      if (height !== undefined && Number.isFinite(height)) return height
      await delay(500)
    }
    return 0
  }

  // ---------------- 每帧渲染 / 相机同步 ----------------

  /**
   * 把 three 相机姿态镜像到 Cesium 相机，供每帧渲染底图前调用
   * @returns 是否同步成功（未就绪 / 已销毁时返回 false）
   */
  syncFromThreeCamera(threeCamera: THREE.PerspectiveCamera): boolean {
    const viewer = this.viewer
    if (!this.ready || this.disposed || !viewer || !this.anchor) return false
    if (viewer.isDestroyed()) return false // 兜底：销毁后不再触碰 camera

    const frustum = viewer.camera.frustum as Cesium.PerspectiveFrustum
    const aspect = Number.isFinite(threeCamera.aspect) ? threeCamera.aspect : 1
    // three fov 为「垂直」视场角；Cesium frustum.fov 在宽 >= 高时表示「水平」FOV，
    // 需按宽高比换算后再赋值，否则两层投影比例不一致，平移时会分层错位
    const vfov = (threeCamera.fov || this.config.fov) * DEG2RAD
    frustum.aspectRatio = aspect
    frustum.fov = aspect >= 1 ? 2 * Math.atan(Math.tan(vfov / 2) * aspect) : vfov

    syncCesiumFromThree(viewer.camera, threeCamera, this.anchor)
    return true
  }

  /** 渲染一帧底图（由 three 的渲染循环每帧调用） */
  render(): void {
    if (!this.ready || this.disposed) return
    const viewer = this.viewer
    if (!viewer || viewer.isDestroyed()) return // 兜底：销毁后不再渲染
    viewer.render()
  }

  resize(): void {
    const viewer = this.viewer
    if (!viewer || this.disposed || viewer.isDestroyed()) return
    viewer.resize()
  }

  // ---------------- 销毁 ----------------

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.ready = false
    if (this.viewer) {
      try {
        this.viewer.destroy()
      } catch (error) {
        console.warn('[CesiumMap] destroy error', error)
      }
      this.viewer = null
    }
    this.anchor = null
  }
}
