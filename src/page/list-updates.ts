/**
 * 列表页「有更新」扫描。
 *
 * 判据完全交给站点：N 网自己会在卡片上画 Update available，语义是
 * 「自你上次下载之后这个 mod 有更新」。这里只把它已经算好的结论读出来汇总，
 * 不另外记下载台账、不自己拿时间比对——同一件事两处实现，迟早给出两种答案。
 *
 * 代价要说清：站点只认它自己记录过的下载。用本脚本直接写盘的文件 N 网不知道，
 * 那些 mod 不会有这个标记，这里也就汇总不到。
 *
 * 站点是客户端渲染，翻页、筛选、滚动加载都会整批换掉卡片，
 * 所以扫描必须可重入，DOM 变动后由调用方重新触发。
 */

import { parsePageContext } from './context';

/** 一张 mod 卡片 */
const MOD_TILE_SELECTOR = '[data-e2eid="mod-tile"]';
/** 卡片标题链接；href 末段就是 modId */
const TITLE_SELECTOR = '[data-e2eid="mod-tile-title"]';
/** 站点标记「有更新」 */
const UPDATE_SELECTOR = '[data-e2eid="mod-tile-update-available"]';
/** 站点标记「你下载过」 */
const DOWNLOADED_SELECTOR = '[data-e2eid="mod-tile-downloaded"]';
/** 最近更新时间。元素文本是相对时间且与 datetime 常不一致，只信 datetime 属性 */
const UPDATED_SELECTOR = '[data-e2eid="mod-tile-updated"] time[datetime]';
const CATEGORY_SELECTOR = '[data-e2eid="mod-tile-category"]';

/** DOM 变动后等这么久再扫：滚动加载是一串突发变动，逐个响应会白扫几十次 */
const RESCAN_DEBOUNCE_MS = 250;

export interface UpdateItem {
  modId: number;
  title: string;
  /** 站点给的最近更新时间（ISO 文本）；站点没给时为空串 */
  updatedAt: string;
  category: string;
  /** 绝对地址，点标题直接跳过去 */
  url: string;
}

export interface ListScanResult {
  /** 页面上共有多少张卡片 */
  total: number;
  /** 其中站点标记为「你下载过」的数量 */
  downloaded: number;
  /** 其中站点标记为「有更新」的，新的排前面 */
  updates: UpdateItem[];
}

function textOf(element: Element | null): string {
  return (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function absoluteUrl(href: string): string {
  if (!href) return '';
  try {
    return new URL(href, location.href).toString();
  } catch {
    return '';
  }
}

/** 从卡片链接里取 modId；判不出来就返回 0，调用方据此跳过该卡片 */
function readModId(href: string): number {
  const parsed = parsePageContext(absoluteUrl(href));
  return parsed && parsed.mode === 'detail' ? parsed.modId : 0;
}

/** 新的在前；没有更新时间的排最后，同时间按 modId 稳定排序 */
function byUpdatedDesc(left: UpdateItem, right: UpdateItem): number {
  if (left.updatedAt === right.updatedAt) return left.modId - right.modId;
  if (!left.updatedAt) return 1;
  if (!right.updatedAt) return -1;
  return left.updatedAt < right.updatedAt ? 1 : -1;
}

/**
 * 扫一遍当前 DOM 里的卡片。
 *
 * root 可传任意子树，测试里直接传解析出来的片段即可，不必挂到 document 上。
 */
export function scanModTiles(root: ParentNode = document): ListScanResult {
  const tiles = Array.from(root.querySelectorAll(MOD_TILE_SELECTOR));
  const updates: UpdateItem[] = [];
  let downloaded = 0;

  for (const tile of tiles) {
    if (tile.querySelector(DOWNLOADED_SELECTOR)) downloaded += 1;
    if (!tile.querySelector(UPDATE_SELECTOR)) continue;

    const anchor = tile.querySelector(TITLE_SELECTOR);
    const href = anchor?.getAttribute('href') ?? '';
    const modId = readModId(href);
    if (!modId) continue;

    updates.push({
      modId,
      title: textOf(anchor) || `Mod ${modId}`,
      updatedAt: tile.querySelector(UPDATED_SELECTOR)?.getAttribute('datetime') ?? '',
      category: textOf(tile.querySelector(CATEGORY_SELECTOR)),
      url: absoluteUrl(href),
    });
  }

  updates.sort(byUpdatedDesc);
  return { total: tiles.length, downloaded, updates };
}

/** 结果指纹：卡片数量与可更新项都没变时，调用方不必重画面板 */
export function signatureOf(result: ListScanResult): string {
  const modIds = result.updates.map((item) => `${item.modId}@${item.updatedAt}`).join(',');
  return `${result.total}|${result.downloaded}|${modIds}`;
}

export interface WatchOptions {
  /** 扫描起点，默认 document */
  root?: ParentNode;
  /** 首次是否立刻回调一次，默认 true */
  immediate?: boolean;
}

/**
 * 盯着卡片变化持续扫描。
 *
 * 只回传指纹变化的结果：面板自己在同一棵树上改 DOM 时不应触发重画，
 * 否则面板一画、观察器一响，就成了自激循环。
 *
 * 返回取消函数，换路由时调用方负责调用。
 */
export function watchListUpdates(
  onChange: (result: ListScanResult) => void,
  options: WatchOptions = {},
): () => void {
  const root = options.root ?? document;
  let lastSignature = '';

  const emit = (): void => {
    const result = scanModTiles(root);
    const signature = signatureOf(result);
    if (signature === lastSignature) return;
    lastSignature = signature;
    onChange(result);
  };

  if (options.immediate !== false) emit();

  let timer = 0;
  const observer = new MutationObserver(() => {
    window.clearTimeout(timer);
    timer = window.setTimeout(emit, RESCAN_DEBOUNCE_MS);
  });
  observer.observe(document.body, { childList: true, subtree: true });

  return () => {
    window.clearTimeout(timer);
    observer.disconnect();
  };
}
