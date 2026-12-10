/**
 * 入口装配。
 *
 * 只做三件事：注入占位样式、注册并按页面情况挂载悬浮球、留一个「脚本已启动」的痕迹。
 * 下载通道与业务逻辑由后续批次接进来；这里刻意保持极薄，避免它变成第二个大杂烩。
 */
import './components/dock';
import { rootAttr, tag } from './core/brand';
import { installGuardStyle } from './ui/guard-style';
import { installTokens } from './ui/tokens';

/** 页面类型：暂时只看是不是 N 网站点内，后续按视图（详情/列表）再细分 */
function isNexusModsPage(): boolean {
  return location.hostname === 'www.nexusmods.com';
}

function mountDock(): void {
  if (!isNexusModsPage()) return;
  if (document.querySelector(tag('dock'))) return;

  const dock = document.createElement(tag('dock'));
  document.body.append(dock);
  document.documentElement.setAttribute(rootAttr('booted'), '1');
}

function boot(): void {
  installTokens();
  installGuardStyle();
  mountDock();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
