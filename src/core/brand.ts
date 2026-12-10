/**
 * 前缀与命名：全项目**只有这一个地方**出现品牌前缀。
 *
 * 改前缀 = 只改下面这一行的字符串，其余地方一律通过 tag() / storageKey() /
 * eventName() 取，不允许写死字面量。`test/brand.test.ts` 会扫源码验证这一点——
 * 门禁存在的理由：旧版把 `nme-` 散在几十个选择器里，想换就得全仓替换，
 * 漏一处就会和别的脚本撞 id，那正是当初「两个脚本装在一起界面混作一团」的根因。
 *
 * 具体用什么前缀还没定，先占位 nmd（Nexus Mods Download）。定下来改这一行即可。
 */
export const PREFIX = 'nmd';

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

/** 挂在 html 上的属性名，用来给外部/测试判断「脚本起来了」 */
export function rootAttr(name: string): string {
  return `data-${PREFIX}-${name}`;
}
