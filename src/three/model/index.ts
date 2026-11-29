/**
 * 模型模块统一出口
 * 本文件只做「聚合与转出」，不写任何加载 / 解析实现：
 * - 资源清单（加载哪些模型、每个模型怎么摆）：./config.ts
 * - 类型定义：./types.ts
 * - 加载实现：./loader.ts
 * 调用方统一从本入口引入，内部实现可单独替换而不影响外部
 */
export { modelList } from './config'
export { loadGLTFModels } from './loader'
export type { LoadProgress, ModelInsideRule, ModelItem, ModelLoadResult } from './types'

