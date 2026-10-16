import * as THREE from 'three'
import * as Cesium from 'cesium'

/**
 * GeoAnchor —— 地理锚点 / three ⇄ 地球坐标变换工具
 *
 * three 局部坐标系约定（右手系，Y 向上）：
 *   X = 东(east)   Y = 上(up)   Z = 南(-north)
 * Cesium ENU 局部系：
 *   X = 东(east)   Y = 北(north)   Z = 上(up)
 *
 * three -> ENU 换算：e = X、n = -Z、u = Y（距离再乘 scale）
 * ENU -> three 换算：X = e、Z = -n、Y = u
 *
 * 通过 Cesium.Transforms.eastNorthUpToFixedFrame(锚点) 在 ECEF 与 ENU 之间互转
 */
/** 具备 x / y / z 分量的坐标（兼容 THREE.Vector3 与 Cesium.Cartesian3） */
export interface Vector3Like {
  x: number
  y: number
  z: number
}

export interface GeoAnchorOptions {
  /** 锚点经度（度） */
  lng: number
  /** 锚点纬度（度） */
  lat: number
  /** 锚点海拔（米） */
  height?: number
  /** 缩放：three 单位 -> 米 */
  scale?: number
  /** 朝向偏移（度）：绕锚点 up 轴旋转，用于厂区朝向与底图对齐 */
  heading?: number
}

export class GeoAnchor {
  readonly lng: number
  readonly lat: number
  height: number
  readonly scale: number
  /** 朝向偏移（度）：让 three 世界绕锚点 up 轴旋转，用于模型朝向与底图对齐 */
  readonly heading: number

  /** 锚点的 ECEF 坐标 */
  private readonly centerEcef = new Cesium.Cartesian3()
  /** ENU(米) -> ECEF 变换矩阵（已含 heading 朝向偏移） */
  private readonly enuToFixed = new Cesium.Matrix4()
  /** ECEF -> ENU(米) 逆变换 */
  private readonly fixedToEnu = new Cesium.Matrix4()
  /** enuToFixed 的旋转部分（方向向量换算用） */
  private readonly rot = new Cesium.Matrix3()
  /** 旋转的逆（正交矩阵即转置） */
  private readonly rotInv = new Cesium.Matrix3()

  constructor(options: GeoAnchorOptions) {
    this.lng = options.lng
    this.lat = options.lat
    this.height = options.height ?? 0
    this.scale = options.scale ?? 1
    this.heading = options.heading ?? 0

    this.rebuild()
  }

  /** 构建 / 重建锚点矩阵（地形高度就绪后调用 setHeight 重建一次即可） */
  rebuild(): void {
    Cesium.Cartesian3.fromDegrees(
      this.lng,
      this.lat,
      this.height,
      Cesium.Ellipsoid.WGS84,
      this.centerEcef,
    )
    Cesium.Transforms.eastNorthUpToFixedFrame(
      this.centerEcef,
      Cesium.Ellipsoid.WGS84,
      this.enuToFixed,
    )

    // 朝向偏移：绕 ENU 的 up(z) 轴旋转 heading 度
    // 因 three 的 (X, Z) 正好对应 ENU 的 (east, north)，three 绕 Y 旋转等价于 ENU 绕 z 旋转，
    // 直接把旋转乘进 enuToFixed，正反变换（three ⇄ ECEF）会自动带上该偏移
    if (this.heading) {
      const rotZ = Cesium.Matrix4.fromRotationTranslation(
        Cesium.Matrix3.fromRotationZ(Cesium.Math.toRadians(this.heading)),
      )
      Cesium.Matrix4.multiply(this.enuToFixed, rotZ, this.enuToFixed)
    }

    Cesium.Matrix4.inverse(this.enuToFixed, this.fixedToEnu)
    Cesium.Matrix4.getMatrix3(this.enuToFixed, this.rot)
    Cesium.Matrix3.transpose(this.rot, this.rotInv)
  }

  /** 更新锚点海拔（地形采样完成后调用） */
  setHeight(height: number): void {
    this.height = height
    this.rebuild()
  }

  /** three 局部点 -> ECEF（out 不传时写入内部复用对象，勿长期持有） */
  threeToEcef(v3: Vector3Like, out = new Cesium.Cartesian3()): Cesium.Cartesian3 {
    const enu = scratchEnu
    enu.x = v3.x * this.scale // east
    enu.y = -v3.z * this.scale // north
    enu.z = v3.y * this.scale // up
    return Cesium.Matrix4.multiplyByPoint(this.enuToFixed, enu, out)
  }

  /** three 局部方向向量 -> ECEF 方向向量（out 不传时写入内部复用对象） */
  threeDirToEcef(v3: Vector3Like, out = new Cesium.Cartesian3()): Cesium.Cartesian3 {
    const enu = scratchEnu
    enu.x = v3.x
    enu.y = -v3.z
    enu.z = v3.y
    return Cesium.Matrix3.multiplyByVector(this.rot, enu, out)
  }

  /** ECEF 点 -> three 局部点（out 不传时写入内部复用对象） */
  ecefToThree(p: Cesium.Cartesian3, out = new THREE.Vector3()): THREE.Vector3 {
    const enu = scratchEnu
    Cesium.Matrix4.multiplyByPoint(this.fixedToEnu, p, enu)
    out.x = enu.x / this.scale
    out.y = enu.z / this.scale
    out.z = -enu.y / this.scale
    return out
  }

  /** ECEF 方向向量 -> three 局部方向向量（out 不传时写入内部复用对象） */
  ecefDirToThree(p: Cesium.Cartesian3, out = new THREE.Vector3()): THREE.Vector3 {
    const enu = scratchEnu
    Cesium.Matrix3.multiplyByVector(this.rotInv, p, enu)
    out.x = enu.x
    out.y = enu.z
    out.z = -enu.y
    return out
  }
}

/** ENU 中间结果复用对象（换算频繁，避免每帧分配） */
const scratchEnu = new Cesium.Cartesian3()
