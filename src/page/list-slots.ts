/**
 * 列表页面板的「插槽」契约。
 *
 * 面板只认识槽位，不认识具体控件：翻页、筛选、排序、工具按钮都作为
 * 独立的「贡献者」声明自己进哪个槽。这样加一个新控件不用改面板组件，
 * 也避免面板随着功能越堆越胖、每个控件都去碰面板内部 DOM。
 *
 * 约定：
 *   - 贡献者只拿得到只读快照和回调，不接触面板的 shadowRoot
 *   - 每个贡献者自带 dispose()，换页时由面板统一清理，防止观察器/定时器残留
 */

import type { ListFilter, ListScanResult } from '../page/list-updates';

export type { ListFilter };

/** 可用的槽位；同一槽位可放多个贡献者，按注册顺序排列 */
export type PanelSlot = 'head-actions' | 'status' | 'filters' | 'list';

/** 传给贡献者的上下文，每次扫描结果变化时重新生成一份 */
export interface PanelSlotContext {
  /** 当前页扫描结果（含分页状态） */
  result: ListScanResult;
  /** 当前选中的筛选 */
  active: Set<ListFilter>;
  /** 更新筛选（就地重画列表，不重扫 DOM） */
  setFilters: (next: Set<ListFilter>) => void;
  /** 让站点翻到指定页 */
  goToPage: (page: number) => void;
}

/** 一个声明式接入的控件 */
export interface PanelSlotContribution {
  /** 属于哪个槽位 */
  slot: PanelSlot;
  /** 面板挂载时调一次，创建自己的 DOM 并放进 host */
  mount: (host: HTMLElement, ctx: PanelSlotContext) => void;
  /** 扫描结果或筛选变化时调；不传就不关心更新 */
  update?: (ctx: PanelSlotContext, host: HTMLElement) => void;
  /** 面板被换掉时调，清理自己的观察器/定时器 */
  dispose?: () => void;
}

/**
 * 把四个筛选维度换算成 chip 文案。
 * 放在公共处，面板和贡献者用同一份，避免两处字面量漂移。
 */
export const FILTER_LABELS: Record<ListFilter, string> = {
  downloaded: '已下载',
  notDownloaded: '未下载',
  updateAvailable: '可更新',
  adult: 'Adult',
};
