import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'

/**
 * 内嵌摆放规则：把模型摆进另一个模型的每一份实例内部
 * 典型场景：厂房按 grid 铺 8 个，机器则每间车间内部铺 columns × rows 台
 */
export interface ModelInsideRule {
  /** 目标模型名称（modelList 中的 name，例如「车间」） */
  target: string
  /** 每个目标实例内部沿 x 方向的列数 */
  columns: number
  /** 每个目标实例内部沿 z 方向的行数 */
  rows: number
  /**
   * 内墙留边：相对目标实例宽 / 深的比例，默认 0.05
   * 向内收一圈，保证内嵌模型不穿进墙体、也留出通道
   */
  marginRatio?: number
}

/** 单条模型资源的声明（只描述「要加载什么、怎么摆」，不含加载实现） */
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
  /**
   * 内嵌摆放：把模型摆进 target 模型的每一份实例内部
   * 配置后模型本身不再单独出现在场景里，只以实例形式存在于目标模型内部
   */
  inside?: ModelInsideRule
}

/** 单个模型的加载结果：原始 gltf 数据 + 该模型的摆放声明 */
export interface ModelLoadResult {
  name: string
  url: string
  gltf: GLTF
  /** 该模型的网格排布配置（未配置时只创建一份） */
  grid?: ModelItem['grid']
  /** 该模型的内嵌摆放配置（摆进其它模型的实例内部） */
  inside?: ModelInsideRule
}

/** 批量加载进度（按文件维度汇总） */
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
