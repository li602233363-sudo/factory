import * as THREE from 'three'

/** 单个实例在网格中的摆放结果 */
export interface GridPlacement {
  /** 实例原点在世界坐标中的位置（已抵消模型自身的偏心，y 由调用方决定） */
  position: THREE.Vector3
  /** 绕 y 轴的旋转角度（0 或 Math.PI / 2） */
  rotationY: number
}

export interface GridPlacementOptions {
  /** 可用地面范围（只使用 x / z 范围） */
  area: THREE.Box3
  /** 单个实例未旋转时的占地尺寸（x 向宽、z 向深） */
  footprint: THREE.Vector2
  /** 模型自身包围盒中心（模型局部坐标），用于让几何中心对准单元格中心 */
  center: THREE.Vector3
  /** 沿 x 方向的列数 */
  columns: number
  /** 沿 z 方向的行数 */
  rows: number
}

/**
 * 在给定范围内把模型均匀铺成 columns × rows 的网格
 * - 整个范围按行列均分成同样大小的单元格，每个实例落在自己的单元格中心，
 *   因此列距 / 行距完全一致，模型不会挤在一起
 * - 长条形模型（例如厂房 139 × 63）放不进单元格时会自动旋转 90°，
 *   让长边沿 z 方向摆放，保证实例之间留出均匀的通道
 */
export function createGridPlacements(options: GridPlacementOptions): GridPlacement[] {
  const { area, footprint, center, columns, rows } = options
  const areaSize = area.getSize(new THREE.Vector3())
  const cellWidth = areaSize.x / columns
  const cellDepth = areaSize.z / rows

  /** 给定朝向下，实例能否完整放进单元格 */
  const fits = (width: number, depth: number) => width <= cellWidth && depth <= cellDepth

  // 默认保持模型原朝向；放不下但转 90° 能放下时才旋转
  let rotationY = 0
  if (!fits(footprint.x, footprint.y)) {
    if (fits(footprint.y, footprint.x)) {
      rotationY = Math.PI / 2
    } else {
      console.warn(
        `[layout] 单元格 ${cellWidth.toFixed(1)} × ${cellDepth.toFixed(1)} 放不下 ` +
          `${footprint.x.toFixed(1)} × ${footprint.y.toFixed(1)} 的模型，实例之间会重叠`,
      )
    }
  }

  // 旋转后模型几何中心相对实例原点的偏移，用于让几何中心正好落在单元格中心
  const centerOffset = center.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), rotationY)

  const placements: GridPlacement[] = []
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const x = area.min.x + (column + 0.5) * cellWidth
      const z = area.min.z + (row + 0.5) * cellDepth
      placements.push({
        position: new THREE.Vector3(x - centerOffset.x, 0, z - centerOffset.z),
        rotationY,
      })
    }
  }

  return placements
}
