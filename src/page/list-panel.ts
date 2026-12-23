/**
 * 列表页装配：建面板、起扫描、把结果喂进去。
 *
 * 装配层不判断页面类型，也不碰下载通道 —— 调用方已确认当前是列表页，
 * 这里只负责「组件 + 观察器」这一对的生命周期。
 */

import { tag } from '../core/brand';
import { readJson } from '../core/storage';
import { ListFilterPanelElement } from '../components/list-filter-panel';
import { defaultFilters, defaultListSlots } from './list-slot-contributions';
import { type ListFilter, watchModTiles } from './list-updates';

const FILTER_STORAGE_KEY = 'list-filters';

export interface ListPanelController {
  /** 换路由时调用：停掉观察器并摘掉面板，避免旧观察器继续扫描新页面的 DOM */
  stop(): void;
}

/**
 * 从页面标题里取游戏名。
 *
 * 列表页标题形如 `<游戏名> Mods - Nexus Mods`；拿不到就返回空串，
 * 面板会显示一个空徽章而不是编一个名字出来。
 */
export function gameNameFromTitle(title: string): string {
  const withoutSite = title.replace(/\s*[-–—]\s*Nexus Mods\s*$/i, '').trim();
  return withoutSite.replace(/\s+Mods$/i, '').trim();
}

export function mountListPanel(container: HTMLElement): ListPanelController {
  const panel = document.createElement(tag('list-filter-panel')) as ListFilterPanelElement;
  if (!(panel instanceof ListFilterPanelElement)) {
    // 组件没用值导入就会在这里现形：元素退化成 HTMLUnknownElement，面板静默空白
    throw new Error('list-filter-panel 未注册');
  }
  // 先恢复上次选中的筛选，再注册贡献者、挂进文档
  panel.setInitialFilters(new Set(readJson<ListFilter[]>(FILTER_STORAGE_KEY, defaultFilters())));
  for (const contribution of defaultListSlots()) panel.registerSlot(contribution);
  container.append(panel);
  panel.setGame(gameNameFromTitle(document.title));

  // 观察器先扫一次得到结果，再喂给所有槽位贡献者
  const stopWatching = watchModTiles((result) => panel.setResult(result));

  return {
    stop(): void {
      stopWatching();
      panel.remove();
    },
  };
}
