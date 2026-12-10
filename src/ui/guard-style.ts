import { PREFIX, tag } from '../core/brand';

/**
 * 组件未升级完成时的占位样式。
 *
 * 为什么需要：脚本在 document-start 注入，元素先进 DOM、类后注册，
 * 这中间会有一瞬间「元素在但没样式」。做法是先把不可见的元素藏起来（用
 * visibility：它会一并把内容移出 tab 顺序与无障碍树，opacity 不会），
 * 再挂一个 2 秒后的兜底动画强制显示 —— 万一脚本加载失败，内容也不会被永久隐藏。
 */
const REVEAL_KEYFRAMES = `${PREFIX}-defined-reveal`;

/** 只作用于本脚本自己的元素，不动整个 body：一个非关键小组件不该拖住整页绘制 */
const GUARD_CSS = `
  ${tag('dock')}:not(:defined) {
    visibility: hidden;
    animation: ${REVEAL_KEYFRAMES} 0.2s 2s forwards;
  }
  @keyframes ${REVEAL_KEYFRAMES} {
    to { visibility: visible; }
  }
`;

export function installGuardStyle(): void {
  const styleElement = document.createElement('style');
  styleElement.textContent = GUARD_CSS;
  document.head.append(styleElement);
}
