import type { ModelItem } from './types'

/**
 * 3D 模型资源清单
 * 只描述「要加载哪些模型、每个模型怎么摆放」，具体加载实现见 ./loader.ts
 */
export const modelList: ModelItem[] = [
  // 当前场景只摆厂房：士兵 / CNC 需要时再打开
  // {
  //   name: 'Soldier.glb',
  //   url: `${import.meta.env.BASE_URL}gltf/Soldier.glb`,
  // },
  {
    name: '机器',
    url: `${import.meta.env.BASE_URL}models/newCnc5.glb`,
    // 摆进每一间车间内部：5 列 × 4 行 = 每间 20 台，8 间共 160 台
    // 只加载 / 解析一次，160 台共用同一份几何体与材质（每个网格节点只产生 1 个
    // InstancedMesh，即 draw call 与显存占用不随台数增长）
    inside: { target: '车间', columns: 5, rows: 4 },
  },
  {
    name: '车间',
    url: `${import.meta.env.BASE_URL}models/chejian3.glb`,
    // 该 GLB 里房顶是与厂房分开的独立构件：下面三个 Group 是重叠的穹顶（房顶），
    // 整体位于地面以下（约 y = -824 ~ -631），加载后直接剔除，只保留厂房主体
    excludeNodes: [
      'Group-1315655-216-62',
      'Group-1315655-218-992',
      'Group-1315655-184-194',
    ],
    // 在厂区地面上按 4 列 × 2 行均匀铺 8 个厂房
    // 只下载 / 解析一次，8 份实例共用同一份几何体与材质
    grid: { columns: 4, rows: 2 },
  },
  // { name: 'CNC', url: `${import.meta.env.BASE_URL}models/cnc.glb` },
]
