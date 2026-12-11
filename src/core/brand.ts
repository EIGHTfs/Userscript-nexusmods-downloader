/**
 * 前缀与命名：全项目**只有这一个地方**出现品牌前缀。
 *
 * 改前缀 = 只改下面这一行的字符串，其余地方一律通过 tag() / storageKey() /
 * eventName() 取，不允许写死字面量。`test/brand.test.ts` 会扫源码验证这一点——
 * 前缀一旦散落在各处选择器里，换一次就得全仓替换，漏一处就会和别的脚本撞 id。
 *
 * 具体用什么前缀还没定，先占位 nmd（Nexus Mods Download）。定下来改这一行即可。
 */
export const PREFIX = 'nexus-dl';

/**
 * 用过的旧前缀。
 *
 * 改名时把旧值追加进来，门禁会禁止它们再出现在代码与注释里。
 * 为什么需要这份名单：门禁只能查「当前前缀」，而注释、测试标题、文档里
 * 残留的旧前缀不会被任何自动替换改到 —— 它们会安静地变成错误的文档。
 */
// 历史前缀：源码与注释里出现任何一个都会被门禁拦下（防残留）
export const RETIRED_PREFIXES = ['nmp', 'nmd'];

/** 自定义元素标签名：必须 kebab-case 且含连字符 */
export function tag(name: string): string {
  return `${PREFIX}-${name}`;
}

/** storage key：加上前缀防止和别的脚本抢同一份 GM 存储 */
export function storageKey(name: string): string {
  return `${PREFIX}.${name}`;
}

/** 跨 shadow 边界的事件名（派发时必须带 composed: true 才出得去） */
export function eventName(name: string): string {
  return `${PREFIX}-${name}`;
}

/**
 * 给浏览器 API 用的标识（目录选择器的 id、自定义 data 属性等）。
 * 与 tag() 同源但语义不同：这些不是元素标签名，读代码时不至于误解。
 */
export function scopedId(name: string): string {
  return `${PREFIX}-${name}`;
}

/** 挂在 html 上的属性名，用来给外部/测试判断「脚本起来了」 */
export function rootAttr(name: string): string {
  return `data-${PREFIX}-${name}`;
}
