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

/** three 相机位置 / 前向的中间复用对象 */
const threePos = new Cesium.Cartesian3()
const threeDir = new Cesium.Cartesian3()
/** 相机 ECEF 位置处的 ENU 参考系及其逆 */
const localFrame = new Cesium.Matrix4()
const localInv = new Cesium.Matrix4()
const dirLocal = new Cesium.Cartesian3()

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

  // 在相机所在位置构建 ENU 参考系（严格按 Cesium heading 定义基准）
  Cesium.Transforms.eastNorthUpToFixedFrame(threePos, Cesium.Ellipsoid.WGS84, localFrame)
  Cesium.Matrix4.inverse(localFrame, localInv)
  Cesium.Matrix4.multiplyByPointAsVector(localInv, threeDir, dirLocal)

  // heading：北为 0，向东为正（atan2(e, n)）；pitch：水平 0，向上正、向下负
  const heading = Math.atan2(dirLocal.x, dirLocal.y)
  const horizontal = Math.hypot(dirLocal.x, dirLocal.y)
  const pitch = Math.atan2(dirLocal.z, horizontal)

  cesiumCamera.setView({
    destination: threePos,
    orientation: { heading, pitch, roll: 0 },
  })

  return cesiumCamera
}
