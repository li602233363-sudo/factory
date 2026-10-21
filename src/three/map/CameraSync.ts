import type * as THREE from 'three'
import * as Cesium from 'cesium'
import type { GeoAnchor } from './GeoAnchor'

/**
 * CameraSync —— three 相机 -> Cesium 相机 位姿镜像
 *
 * three 相机为操作主相机（OrbitControls），
 * Cesium 相机每帧被镜像为一致位姿，使底图与 three 场景严格贴合
 *
 * 步骤：
 *  1. three 相机世界位置 / 视线方向经 GeoAnchor 换算到 ECEF
 *  2. 在相机 ECEF 位置构建 ENU 参考系（Cesium heading 定义的基准），
 *     解出 heading / pitch（roll 恒 0 —— 轨道控制无滚转）
 */

/** 前向水平投影阈值：视线近乎垂直（万向锁）时，前向的水平分量退化，
 * 无法再从它稳健推导 heading，需改用相机的 right 向量 */
const HORIZ_EPS = 1e-4
/** 平滑过渡区间上界：前向水平投影 >= 该值则完全采用前向推导 */
const HORIZ_SMOOTH = 1e-2

/** three 相机位置 / 前向 / 右向的中间复用对象 */
const threePos = new Cesium.Cartesian3()
const threeDir = new Cesium.Cartesian3()
const threeRight = new Cesium.Cartesian3()
/** 相机 ECEF 位置处的 ENU 参考系及其逆 */
const localFrame = new Cesium.Matrix4()
const localInv = new Cesium.Matrix4()
const dirLocal = new Cesium.Cartesian3()
const rightLocal = new Cesium.Cartesian3()

/**
 * 在 [-π, π] 上做线性插值（角度按最短路劲走，避免 ±π 环绕导致跳变）
 */
function lerpAngle(a: number, b: number, t: number): number {
  const delta = Math.atan2(Math.sin(b - a), Math.cos(b - a))
  return a + delta * t
}

/**
 * 将 three 相机的当前位姿完整镜像到 Cesium 相机
 * @param cesiumCamera Cesium 相机
 * @param threeCamera  three 相机，需保证其 matrixWorld 已更新
 * @param anchor       地理锚点
 */
export function syncCesiumFromThree(
  cesiumCamera: Cesium.Camera,
  threeCamera: THREE.Camera,
  anchor: GeoAnchor,
): Cesium.Camera {
  const m = threeCamera.matrixWorld.elements

  // 位置：matrixWorld 平移部分 -> ECEF
  threePos.x = m[12]
  threePos.y = m[13]
  threePos.z = m[14]
  anchor.threeToEcef(threePos, threePos)

  // 视线方向：three 相机看向本地 -Z，世界前向 = -matrixWorld 第三列 -> ECEF
  threeDir.x = -m[8]
  threeDir.y = -m[9]
  threeDir.z = -m[10]
  anchor.threeDirToEcef(threeDir, threeDir)

  // 相机右向：three 本地 +X = matrixWorld 第一列 -> ECEF。
  // OrbitControls 保持 roll = 0，right 向量始终位于水平面，永不退化，
  // 用于视线近乎垂直（pitch ≈ ±90°）时稳定推导 heading，规避万向锁
  threeRight.x = m[0]
  threeRight.y = m[1]
  threeRight.z = m[2]
  anchor.threeDirToEcef(threeRight, threeRight)

  // 在相机所在位置构建 ENU 参考系（严格按 Cesium heading 定义基准）
  Cesium.Transforms.eastNorthUpToFixedFrame(threePos, Cesium.Ellipsoid.WGS84, localFrame)
  Cesium.Matrix4.inverse(localFrame, localInv)
  Cesium.Matrix4.multiplyByPointAsVector(localInv, threeDir, dirLocal)
  Cesium.Matrix4.multiplyByPointAsVector(localInv, threeRight, rightLocal)

  // heading：北为 0，向东为正（atan2(e, n)）；pitch：水平 0，向上正、向下负
  // pitch 直接用前向求解（仅依赖高度角，不存在万向锁）
  const horizontal = Math.hypot(dirLocal.x, dirLocal.y)
  const pitch = Math.atan2(dirLocal.z, horizontal)

  // heading 的两种推导：
  //  前向水平投影（常规视角，最直观也最稳定）
  //  相机 right 向量 -90°（right 恒在水平面，垂直视角时依然良态，与前向推导在同一
  //  常规区域结果一致——避免 atan2(0, 0) 退化导致底图在垂直视角时乱转/跳变）
  const headingFromForward = Math.atan2(dirLocal.x, dirLocal.y)
  const headingFromRight = Math.atan2(rightLocal.x, rightLocal.y) - Math.PI / 2

  // 前向水平投影越大越可信；越小（越接近垂直）越依赖 right 推导。
  // 在 [HORIZ_EPS, HORIZ_SMOOTH] 内线性混合，保证切换过程连续无跳变
  const t = Math.min(1, Math.max(0, (horizontal - HORIZ_EPS) / (HORIZ_SMOOTH - HORIZ_EPS)))
  const heading = lerpAngle(headingFromRight, headingFromForward, t)

  cesiumCamera.setView({
    destination: threePos,
    orientation: { heading, pitch, roll: 0 },
  })

  return cesiumCamera
}
