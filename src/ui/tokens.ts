/**
 * 设计令牌：颜色、圆角、间距、阴影、字号的唯一来源。
 *
 * 为什么要集中：这些值以前散在组件的 CSS 里，改一次主题得翻遍所有组件，
 * 而且同一个「强调色」会出现三四个略微不同的橙。现在组件里一律用 ref('accent')
 * 生成「变量引用 + fallback」的形式 —— 令牌值只写在这一个文件，
 * fallback 也从同一份常量来，不会出现「注释说是橙色、代码里是别的色」。
 *
 * 变量名由 PREFIX 拼出，换前缀时自动跟着变，所以这里刻意不把具体前缀写进注释
 * （注释不会跟着常量改，写了就会漂移）。
 *
 * 外部想换主题时不必改代码：在 :root 上覆盖同名 CSS 变量即可（installTokens 会把默认值写上去）。
 */
import { PREFIX } from '../core/brand';

export const TOKENS = {
  // —— 表面与边框：三层递进，靠明度差区分层级，不靠边框粗细 ——
  'bg-base': '#14141a',
  'bg-panel': '#1a1a22',
  'bg-row': '#1e1e27',
  'bg-raised': '#262631',
  'bg-hover': '#2b2b38',
  border: '#2e2e39',
  'border-strong': '#3d3d4b',

  // —— 文本 ——
  text: '#e9e7e4',
  'text-muted': '#8d8d9a',
  'text-dim': '#6d6d79',

  // —— 强调色：N 网品牌橙，收敛成一套 ——
  accent: '#d98b3a',
  'accent-hover': '#e8a350',
  'accent-soft': 'rgba(217, 139, 58, 0.16)',
  /** 橙底上的前景色，别用白色（对比度不够） */
  'on-accent': '#1a1206',

  // —— 语义色 ——
  success: '#52b788',
  warn: '#e5a54b',
  danger: '#e57373',

  // —— 尺寸：4 的倍数，视觉节奏统一 ——
  'radius-sm': '6px',
  'radius-md': '10px',
  'radius-lg': '14px',
  gap: '8px',
  'gap-sm': '6px',
  'pad': '12px',
  'panel-width': '440px',
  'panel-max-height': '72vh',
  'fab-size': '48px',

  // —— 阴影：面板要压住底下内容，球要浮起来 ——
  'shadow-panel': '0 18px 44px rgba(0, 0, 0, 0.58)',
  'shadow-fab': '0 6px 18px rgba(0, 0, 0, 0.45)',
  'shadow-fab-hover': '0 10px 26px rgba(0, 0, 0, 0.55)',

  // —— 字体 ——
  'font-body': '13px/1.5 system-ui, -apple-system, "Segoe UI", "Noto Sans SC", sans-serif',
  'font-size-sm': '12px',
  'font-size-xs': '11px',
} as const;

export type TokenName = keyof typeof TOKENS;

/** CSS 变量名，前缀与组件同源，换前缀时令牌一起走 */
export function cssVarName(name: TokenName): string {
  return `--${PREFIX}-${name}`;
}

/** 在 CSS 字符串里引用令牌：生成变量引用形式，fallback 与默认值同源 */
export function ref(name: TokenName): string {
  return `var(${cssVarName(name)}, ${TOKENS[name]})`;
}

/** 把默认值写到 :root，方便外部用同名变量整体换主题 */
export function installTokens(): void {
  const declarations = (Object.keys(TOKENS) as TokenName[])
    .map((name) => `${cssVarName(name)}: ${TOKENS[name]};`)
    .join('\n  ');
  const styleElement = document.createElement('style');
  styleElement.textContent = `:root {\n  ${declarations}\n}`;
  document.head.append(styleElement);
}
