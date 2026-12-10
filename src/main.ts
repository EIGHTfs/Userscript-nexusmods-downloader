/**
 * 入口装配。
 *
 * 只做三件事：注入占位样式、注册并按页面情况挂载悬浮球、留一个「脚本已启动」的痕迹。
 * 下载通道与业务逻辑由后续批次接进来；这里刻意保持极薄，避免它变成第二个大杂烩。
 */
import './components/dock';
import { eventName, rootAttr, tag } from './core/brand';
import { readJson, writeJson } from './core/storage';
import type { DockElement } from './components/dock';
import { mountDetailPanel } from './page/detail';
import { installGuardStyle } from './ui/guard-style';
import { installTokens } from './ui/tokens';

/** 悬浮球位置：存绝对坐标，跨刷新恢复；不存单位，避免不同屏幕密度下换算 */
const DOCK_POSITION_KEY = 'dock-position';
/** 拖动过程里位置一直在变，落盘要防抖，否则一次拖动写几十次存储 */
const POSITION_SAVE_DELAY_MS = 300;

interface DockPosition {
  left: number;
  top: number;
}

function isDockPosition(value: unknown): value is DockPosition {
  const record = value as DockPosition | null;
  return !!record && Number.isFinite(record.left) && Number.isFinite(record.top);
}

/** 页面类型：暂时只看是不是 N 网站点内，后续按视图（详情/列表）再细分 */
function isNexusModsPage(): boolean {
  return location.hostname === 'www.nexusmods.com';
}

/** 恢复用户上次拖到的位置；没存过就保持默认右下角 */
function restoreDockPosition(dock: DockElement): void {
  const saved = readJson<unknown>(DOCK_POSITION_KEY, null);
  if (isDockPosition(saved)) dock.setPosition(saved.left, saved.top);
}

/** 监听拖动结果并防抖落盘 */
function persistDockPosition(): void {
  let timer = 0;
  document.addEventListener(eventName('dock-move'), (event) => {
    const detail = (event as CustomEvent<DockPosition>).detail;
    if (!isDockPosition(detail)) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => writeJson(DOCK_POSITION_KEY, detail), POSITION_SAVE_DELAY_MS);
  });
}

async function mountDock(): Promise<void> {
  if (!isNexusModsPage()) return;
  if (document.querySelector(tag('dock'))) return;

  const dock = document.createElement(tag('dock')) as DockElement;
  restoreDockPosition(dock);
  document.body.append(dock);
  persistDockPosition();
  document.documentElement.setAttribute(rootAttr('booted'), '1');

  // 详情页才挂面板；其它页面悬浮球单独存在（后续合集/历史页各接各的模块）
  await mountDetailPanel(dock);
}

function boot(): void {
  installTokens();
  installGuardStyle();
  // 挂载是异步的（要取文件列表），但启动本身不该等它：出错也不影响悬浮球可用
  void mountDock();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
