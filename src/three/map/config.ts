/**
 * 地图模式全局配置
 *
 * 依赖的环境变量（在项目根目录 .env 中配置）：
 *  - VITE_TIANDITU_TK      天地图开发者密钥（推荐，用于矢量底图 + 中文注记）
 *  - VITE_CESIUM_ION_TOKEN Cesium Ion token（可选，用于官方全球真实地形与 OSM 建筑；
 *                          不填则回退 ArcGIS 开放影像 / 地形）
 *
 * 说明：lng / lat 为场景锚点经纬度（three 世界原点 0,0,0 对应的地理位置），
 * height 为地形采样高度，由 CesiumMap.init 自动采样回填，无需手填
 */
export interface MapConfig {
  /** 锚点（three 世界原点对应的经纬度） */
  center: {
    lng: number
    lat: number
    /** 海拔（米），自动从地形采样回填 */
    height: number
  }
  /** 缩放：three 单位 -> 米（默认 1 单位 = 1 米） */
  scale: number
  /**
   * 朝向偏移（度）：让底图相对 three 场景绕锚点旋转，用于厂区朝向与地图对齐
   * 正 / 负值方向相反，调到厂区轮廓与底图道路贴合为止（如 90 / -90 / 180）
   */
  heading: number
  /** 相机视野（度），仅用于 Cesium 相机初始 frustum，之后每帧跟随 three 相机 */
  fov: number
  /** 天地图密钥（从环境变量注入，空则回退 ArcGIS 在线影像） */
  tiandituTk: string
  /** Cesium Ion token（从环境变量注入，空则回退 ArcGIS 开放地形） */
  ionToken: string
  /** 天地图瓦片最大层级 */
  tiandituMaxLevel: number
  /** 是否叠加 Cesium Ion 全球 OSM 白模 3D 建筑（需 ionToken；中国大陆覆盖有限） */
  osmBuildings: boolean
}

export const mapConfig: MapConfig = {
  // 锚点（three 世界原点 0,0,0 对应的经纬度），按厂区实际位置修改
  center: {
    lng: 108.7792,
    lat: 34.263804,
    height: 0,
  },

  scale: 1,

  heading: 90,

  fov: 45,

  tiandituTk: import.meta.env.VITE_TIANDITU_TK || '',
  ionToken: import.meta.env.VITE_CESIUM_ION_TOKEN || '',

  tiandituMaxLevel: 18,

  osmBuildings: false,
}
