// 纯状态常量：浏览器与 Node 两侧都可安全导入，不依赖 node: 内置模块。
export const terminal = new Set(['complete', 'partial', 'empty', 'cancelled']);
