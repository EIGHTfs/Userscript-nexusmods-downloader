/**
 * 入口装配。
 *
 * 这一版只负责两件事：把自己起来的痕迹挂到 <html> 上（外部与测试据此判断脚本是否真跑起来），
 * 以及按页面类型决定要不要继续。UI 组件与下载通道在后续批次接进来。
 */
import { rootAttr } from './core/brand';

/**
 * 标记「脚本已启动」。
 *
 * 用属性而不是全局变量：油猴沙箱与页面上下文可能不是同一个 window，
 * 挂到 DOM 上两边都看得见，也不会污染全局名字。
 */
function markBooted(): void {
  document.documentElement.setAttribute(rootAttr('booted'), '1');
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', markBooted, { once: true });
} else {
  markBooted();
}
