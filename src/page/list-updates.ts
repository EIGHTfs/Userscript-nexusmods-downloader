/**
 * 列表页 mod 卡片扫描与筛选。
 *
 * 判据完全交给站点：N 网自己在卡片上画「已下载 / 有更新 / Adult」标记，
 * 这里只把它已经算好的结论读出来，不另外记下载台账、不自己拿时间比对 ——
 * 同一件事两处实现，迟早给出两种答案。
 *
 * 代价要说清：站点只认它自己记录过的下载。用本脚本直接写盘的文件 N 网不知道，
 * 那些 mod 不会有「已下载」标记，筛选时会被算进「未下载」。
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
/**
 * Adult 标记：站点是一个红字 span，class 里带 text-danger-strong。
 * 实测真实列表页：20 张卡里 19 张带这个标记，与页面观感一致。
 */
const ADULT_SELECTOR = '.text-danger-strong';

/** DOM 变动后等这么久再扫：滚动加载是一串突发变动，逐个响应会白扫几十次 */
const RESCAN_DEBOUNCE_MS = 250;

/** 一张 mod 卡片，以及站点给它的三个标记 */
export interface ModTile {
  modId: number;
  title: string;
  /** 站点给的最近更新时间（ISO 文本）；站点没给时为空串 */
  updatedAt: string;
  category: string;
  /** 绝对地址，点标题直接跳过去 */
  url: string;
  /** 三个筛选标记，都直接读站点 DOM */
  downloaded: boolean;
  updateAvailable: boolean;
  adult: boolean;
}

/** 四种筛选维度 */
export type ListFilter = 'downloaded' | 'notDownloaded' | 'updateAvailable' | 'adult';

/** 一次扫描的完整结果：全部卡片 + 各维度的数量 */
export interface ListScanResult {
  total: number;
  /** 页面上所有卡片（筛选在面板层做，这里只负责忠实记录） */
  items: ModTile[];
  counts: Record<ListFilter, number>;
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
function byUpdatedDesc(left: ModTile, right: ModTile): number {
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
  const items: ModTile[] = [];
  const counts: Record<ListFilter, number> = {
    downloaded: 0,
    notDownloaded: 0,
    updateAvailable: 0,
    adult: 0,
  };

  for (const tile of tiles) {
    const downloaded = Boolean(tile.querySelector(DOWNLOADED_SELECTOR));
    const updateAvailable = Boolean(tile.querySelector(UPDATE_SELECTOR));
    const adult = Boolean(tile.querySelector(ADULT_SELECTOR));
    if (downloaded) counts.downloaded += 1;
    else counts.notDownloaded += 1;
    if (updateAvailable) counts.updateAvailable += 1;
    if (adult) counts.adult += 1;

    const anchor = tile.querySelector(TITLE_SELECTOR);
    const href = anchor?.getAttribute('href') ?? '';
    const modId = readModId(href);
    if (!modId) continue;

    items.push({
      modId,
      title: textOf(anchor) || `Mod ${modId}`,
      updatedAt: tile.querySelector(UPDATED_SELECTOR)?.getAttribute('datetime') ?? '',
      category: textOf(tile.querySelector(CATEGORY_SELECTOR)),
      url: absoluteUrl(href),
      downloaded,
      updateAvailable,
      adult,
    });
  }

  // 有更新的排前面，同状态按更新时间从新到旧；这一顺序与筛选无关
  items.sort(byUpdatedDescWithUpdateFlag);
  return { total: tiles.length, items, counts };
}

/** 有更新的优先，其次按更新时间降序；缺时间的排最后 */
function byUpdatedDescWithUpdateFlag(left: ModTile, right: ModTile): number {
  if (left.updateAvailable !== right.updateAvailable) return left.updateAvailable ? -1 : 1;
  return byUpdatedDesc(left, right);
}

/** 按选中的筛选取并集；一个都没选就显示全部 */
export function filterItems(items: ModTile[], active: Set<ListFilter>): ModTile[] {
  if (!active.size) return items;
  return items.filter((item) =>
    [...active].some((filter) => {
      switch (filter) {
        case 'downloaded':
          return item.downloaded;
        case 'notDownloaded':
          return !item.downloaded;
        case 'updateAvailable':
          return item.updateAvailable;
        case 'adult':
          return item.adult;
      }
    }),
  );
}

/** 结果指纹：卡片数量与各维度数量都没变时，调用方不必重画面板 */
export function signatureOf(result: ListScanResult): string {
  const counts = Object.entries(result.counts)
    .map(([key, count]) => `${key}:${count}`)
    .join(',');
  const ids = result.items.map((item) => `${item.modId}@${item.updatedAt}`).join(',');
  return `${result.total}|${counts}|${ids}`;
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
export function watchModTiles(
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
