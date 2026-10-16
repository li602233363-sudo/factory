/**
 * assets/config 各模块（纯数据配置，js 实现）的类型声明
 * 只声明 three 场景代码实际消费的部分，其余导出保持宽松类型
 */

/** 轮廓点：[x, y, z] 世界坐标 */
export type OutlinePoint = [number, number, number]

/** 底面信息：外轮廓 + 挖孔轮廓 */
export interface GroundInfo {
  /** 外轮廓点列表（至少 3 个点） */
  outline: OutlinePoint[]
  /** 挖孔轮廓点列表（每个孔是一条闭合折线） */
  holes: OutlinePoint[][]
}

/** 围墙段配置 */
export interface WallInfo {
  /** 段名（如 AB / BC） */
  name: string
  /** 高度 */
  height: number
  /** 厚度 */
  depth: number
  /** 起点坐标 */
  sp: OutlinePoint
  /** 终点坐标 */
  ep: OutlinePoint
}

export declare function getStationGroundInfo(info: GroundInfo): GroundInfo
export declare function getBaseGroundInfo(): { radius: number; holes: OutlinePoint[][] }

export declare function getWallInfoList(): WallInfo[]

export declare function getRoadGroundInfo(): { outline: unknown[] }
export declare function getOuterRoadGroundInfo(): { outline: unknown[] }
export declare function getCrubInfoList(): unknown[]
export declare function getOuterCrubInfoList(): unknown[]
export declare function drawPoints(): unknown
export declare function testPath(): unknown

export declare function getRegionInfoList(): unknown[]
