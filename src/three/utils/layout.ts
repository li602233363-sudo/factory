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

/** 把模型摆进目标模型（车间）每一份实例内部所需的参数 */
export interface InteriorPlacementOptions {
  /** 目标模型（车间）的每一份实例摆放 */
  buildings: GridPlacement[]
  /** 目标模型单份实例未旋转时的占地尺寸（x 向宽、z 向深） */
  buildingFootprint: THREE.Vector2
  /** 目标模型自身包围盒中心（模型局部坐标） */
  buildingCenter: THREE.Vector3
  /** 内嵌模型未旋转时的占地尺寸（x 向宽、z 向深） */
  footprint: THREE.Vector2
  /** 内嵌模型自身包围盒中心（模型局部坐标） */
  center: THREE.Vector3
  /** 每个实例内部沿 x 方向的列数 */
  columns: number
  /** 每个实例内部沿 z 方向的行数 */
  rows: number
  /** 内墙留边：相对目标实例宽 / 深的比例，默认 0.05 */
  marginRatio?: number
}

/**
 * 把模型摆进目标模型（车间）的每一份实例内部
 * - 每份实例内部按 columns × rows 均匀铺开，朝向跟随目标实例（车间转 90° 时一起转）
 * - 每份实例四周按 marginRatio 向内收一圈，保证内嵌模型不穿墙、也留出通道
 * - 返回的 position.y 恒为 0，落地高度仍由调用方统一处理（与 createGridPlacements 一致）
 */
export function createInteriorPlacements(options: InteriorPlacementOptions): GridPlacement[] {
  const {
    buildings,
    buildingFootprint,
    buildingCenter,
    footprint,
    center,
    columns,
    rows,
    marginRatio = 0.05,
  } = options

  // 留边比例做一次收敛，避免传入异常值时可用范围变成负数
  const margin = Math.min(Math.max(marginRatio, 0), 0.49)

  // 车间内部可用范围：向内收一圈，避免内嵌模型穿进墙体
  const usableWidth = buildingFootprint.x * (1 - margin * 2)
  const usableDepth = buildingFootprint.y * (1 - margin * 2)
  const cellWidth = usableWidth / columns
  const cellDepth = usableDepth / rows

  // 内嵌模型放不进单元格时尝试转 90°（判定方式与 createGridPlacements 保持一致）
  let localRotation = 0
  if (footprint.x > cellWidth || footprint.y > cellDepth) {
    if (footprint.y <= cellWidth && footprint.x <= cellDepth) {
      localRotation = Math.PI / 2
    } else {
      console.warn(
        `[layout] 车间内部单元格 ${cellWidth.toFixed(1)} × ${cellDepth.toFixed(1)} 放不下 ` +
          `${footprint.x.toFixed(1)} × ${footprint.y.toFixed(1)} 的模型，实例之间会重叠`,
      )
    }
  }

  const up = new THREE.Vector3(0, 1, 0)
  const offset = new THREE.Vector3()
  const placements: GridPlacement[] = []

  buildings.forEach(building => {
    // 车间实例的几何中心（世界坐标）= 实例原点 + 旋转后的模型中心
    const buildingCenterWorld = buildingCenter
      .clone()
      .applyAxisAngle(up, building.rotationY)
      .add(building.position)

    // 内嵌模型几何中心相对自身原点的偏移：朝向跟随车间，再叠加自身的 90° 旋转
    const centerOffset = center
      .clone()
      .applyAxisAngle(up, building.rotationY + localRotation)

    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        // 单元格中心：先算车间内部范围里的局部偏移，再按车间朝向转到世界坐标
        const x = (column + 0.5) * cellWidth - usableWidth / 2
        const z = (row + 0.5) * cellDepth - usableDepth / 2
        offset.set(x, 0, z).applyAxisAngle(up, building.rotationY)

        placements.push({
          position: buildingCenterWorld.clone().add(offset).sub(centerOffset),
          rotationY: building.rotationY + localRotation,
        })
      }
    }
  })

  return placements
}
