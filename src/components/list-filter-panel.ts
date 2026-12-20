/**
 * 列表页的 mod 筛选面板。
 *
 * 把站点已经标在卡片上的「已下载 / 有更新 / Adult」读出来，做成四个可点 chip：
 * 多选取并集，一个都不选显示全部。筛选条件直接存在面板上，点完立刻重画，
 * 不用进设置页；选中状态持久化，下次打开沿用。
 *
 * 组件是纯消费者：扫描结果由外层传进来，点击交给浏览器原生跳转（新标签页）。
 */

import { eventName, tag } from '../core/brand';
import { readJson, writeJson } from '../core/storage';
import { ref } from '../ui/tokens';
import { type ListFilter, type ListScanResult, type ModTile, filterItems } from '../page/list-updates';

/** 四种筛选的默认选择：保持原行为，打开面板只看「有更新」的 */
const DEFAULT_FILTERS: ListFilter[] = ['updateAvailable'];

/** 筛选选择的存储键（走 core/storage 适配层，跨刷新保留） */
const FILTER_STORAGE_KEY = 'list-filters';

const UPDATE_TEMPLATE = document.createElement('template');
UPDATE_TEMPLATE.innerHTML = `
  <style>
    :host {
      /* 与下载面板同一套收缩规则：内容多了不能把外面的容器顶穿，溢出由列表自己滚 */
      display: flex;
      flex-direction: column;
      flex: 1 1 auto;
      min-height: 0;
      overflow: hidden;
      font: ${ref('font-body')};
      color: ${ref('text')};
    }
    :host([hidden]) { display: none; }
    [hidden] { display: none !important; }

    .head {
      display: flex;
      align-items: center;
      gap: ${ref('gap')};
      padding: 10px ${ref('pad')} 6px;
      background: linear-gradient(180deg, ${ref('bg-raised')}, ${ref('bg-panel')});
      flex: none;
    }
    .badge {
      flex: 0 1 auto;
      min-width: 0;
      padding: 1px 8px;
      border-radius: 4px;
      font-size: ${ref('font-size-xs')};
      color: ${ref('text')};
      border: 1px solid ${ref('border-strong')};
      background: ${ref('bg-raised')};
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    /* 有可更新项时才用强调色，没有时保持中性，避免整块面板都在喊 */
    .badge[data-tone="alert"] {
      color: ${ref('accent')};
      border-color: ${ref('accent')};
      background: ${ref('accent-soft')};
    }
    .gear {
      flex: none;
      margin-left: auto;
      width: 24px;
      height: 24px;
      padding: 0;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border-radius: ${ref('radius-sm')};
      border: 1px solid transparent;
      background: transparent;
      color: ${ref('text-muted')};
      cursor: pointer;
    }
    .gear:hover { color: ${ref('accent-hover')}; border-color: ${ref('border-strong')}; }
    .gear:focus-visible { outline: 2px solid ${ref('accent')}; outline-offset: 1px; }

    .status {
      flex: none;
      padding: 0 ${ref('pad')} 8px;
      font-size: ${ref('font-size-xs')};
      color: ${ref('text-muted')};
      border-bottom: 1px solid ${ref('border')};
      background: ${ref('bg-panel')};
    }

    /* 筛选条：四个 chip 平级，多选=并集，窄屏自动换行 */
    .filters {
      flex: none;
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
      padding: 7px ${ref('pad')};
      border-bottom: 1px solid ${ref('border')};
      background: ${ref('bg-panel')};
    }
    .chip {
      flex: 0 0 auto;
      padding: 2px 7px;
      border-radius: 10px;
      border: 1px solid ${ref('border-strong')};
      background: transparent;
      color: ${ref('text-muted')};
      font: inherit;
      font-size: ${ref('font-size-xs')};
      line-height: 1.5;
      cursor: pointer;
    }
    .chip:hover { border-color: ${ref('accent')}; color: ${ref('text')}; }
    .chip:focus-visible { outline: 2px solid ${ref('accent')}; outline-offset: 1px; }
    /* 选中态：橙描边 + 浅橙底，与面板其它强调色一致 */
    .chip[aria-pressed="true"] {
      color: ${ref('accent')};
      border-color: ${ref('accent')};
      background: ${ref('accent-soft')};
    }
    .chip-count { opacity: 0.75; margin-left: 3px; }

    .list {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      padding: 6px ${ref('pad')} ${ref('pad')};
      display: flex;
      flex-direction: column;
      gap: ${ref('gap-sm')};
      background: ${ref('bg-panel')};
    }
    .list::-webkit-scrollbar { width: 8px; }
    .list::-webkit-scrollbar-thumb { background: ${ref('border-strong')}; border-radius: 4px; }
    .list::-webkit-scrollbar-track { background: transparent; }

    .item {
      display: flex;
      flex-direction: column;
      gap: 2px;
      padding: 6px 8px;
      border-radius: ${ref('radius-sm')};
      border: 1px solid ${ref('border')};
      background: ${ref('bg-row')};
      color: ${ref('text')};
      text-decoration: none;
    }
    .item:hover { background: ${ref('bg-hover')}; border-color: ${ref('accent')}; }
    .item:focus-visible { outline: 2px solid ${ref('accent')}; outline-offset: 1px; }
    .item-title {
      font-size: ${ref('font-size-sm')};
      line-height: 1.35;
      overflow: hidden;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      word-break: break-word;
    }
    .item-meta {
      font-size: ${ref('font-size-xs')};
      color: ${ref('text-muted')};
      display: flex;
      align-items: center;
      gap: 8px;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }
    .meta-text { overflow: hidden; text-overflow: ellipsis; }
    /* 三个标记用颜色区分，比纯文本一眼就能扫出来 */
    .flag {
      flex: none;
      padding: 0 5px;
      border-radius: 4px;
      border: 1px solid currentColor;
      font-size: 0.92em;
      line-height: 1.5;
    }
    .flag[data-kind="downloaded"] { color: ${ref('success')}; }
    .flag[data-kind="update"] { color: ${ref('accent')}; }
    .flag[data-kind="adult"] { color: ${ref('danger')}; }

    .empty {
      flex: 1 1 auto;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: ${ref('pad')};
      font-size: ${ref('font-size-sm')};
      color: ${ref('text-muted')};
      text-align: center;
      background: ${ref('bg-panel')};
    }
  </style>
  <div class="head">
    <span class="badge" id="game"></span>
    <span class="badge" id="count"></span>
    <button class="gear" id="gear" type="button" aria-label="打开设置" title="设置">
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.09a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.09a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
      </svg>
    </button>
  </div>
  <div class="status" id="status"></div>
  <div class="filters" id="filters" role="group" aria-label="筛选 mod">
    <button class="chip" type="button" data-filter="downloaded" aria-pressed="false">已下载<span class="chip-count"></span></button>
    <button class="chip" type="button" data-filter="notDownloaded" aria-pressed="false">未下载<span class="chip-count"></span></button>
    <button class="chip" type="button" data-filter="updateAvailable" aria-pressed="false">可更新<span class="chip-count"></span></button>
    <button class="chip" type="button" data-filter="adult" aria-pressed="false">Adult<span class="chip-count"></span></button>
  </div>
  <div class="list" id="list"></div>
  <div class="empty" id="empty" hidden></div>
`;

/** 「更新于 2025-11-06T09:55:03.000Z」只留日期部分，时分秒对判断有没有更新没意义 */
function datePart(iso: string): string {
  return iso ? iso.slice(0, 10) : '';
}

export class ListFilterPanelElement extends HTMLElement {
  #game: HTMLElement | null = null;
  #count: HTMLElement | null = null;
  #status: HTMLElement | null = null;
  #filters: HTMLElement | null = null;
  #list: HTMLElement | null = null;
  #empty: HTMLElement | null = null;
  /** 挂载前设置的值先存这里：createElement 之后、append 之前拿不到 shadow 里的节点 */
  #gameName = '';
  /** 当前选中的筛选；点 chip 就地改并持久化 */
  #active: Set<ListFilter>;
  /** 最近一次扫描结果：筛选变化时据此重画，不用重扫 DOM */
  #result: ListScanResult | null = null;

  constructor() {
    super();
    this.#active = new Set(readJson<ListFilter[]>(FILTER_STORAGE_KEY, DEFAULT_FILTERS));
  }

  connectedCallback(): void {
    if (this.shadowRoot) return;
    const root = this.attachShadow({ mode: 'open' });
    root.append(UPDATE_TEMPLATE.content.cloneNode(true));
    this.#game = root.querySelector('#game');
    this.#count = root.querySelector('#count');
    this.#status = root.querySelector('#status');
    this.#filters = root.querySelector('#filters');
    this.#list = root.querySelector('#list');
    this.#empty = root.querySelector('#empty');
    if (this.#gameName) this.setGame(this.#gameName);

    // 筛选条：点 chip 切换选中态并立即重画
    this.#filters?.addEventListener('click', (event) => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-filter]');
      if (!button) return;
      const filter = button.dataset.filter as ListFilter;
      if (this.#active.has(filter)) this.#active.delete(filter);
      else this.#active.add(filter);
      // 落库失败不该影响本次筛选：按钮照样生效
      writeJson(FILTER_STORAGE_KEY, [...this.#active]);
      this.#renderChips();
      this.#renderList();
    });
    this.#renderChips();
    root.querySelector('#gear')?.addEventListener('click', () => {
      // composed 必须为 true：事件要穿过 shadow 边界给悬浮球那一层处理
      this.dispatchEvent(
        new CustomEvent(eventName('toolbar'), { bubbles: true, composed: true, detail: { tool: 'settings' } }),
      );
    });
  }

  /** 游戏名；列表页可能拿不到，拿不到就留空，不显示占位文本 */
  setGame(name: string): void {
    this.#gameName = name;
    if (this.#game) this.#game.textContent = name;
  }

  /** 卡片数量每变一次就重画：四个 chip 的计数、当前筛选的结果都可能一起变 */
  setResult(result: ListScanResult): void {
    this.#result = result;
    this.#renderChips();
    this.#renderList();
  }

  /** 更新四个 chip 的选中态与计数 */
  #renderChips(): void {
    if (!this.#filters || !this.#result) return;
    for (const button of this.#filters.querySelectorAll<HTMLButtonElement>('button[data-filter]')) {
      const filter = button.dataset.filter as ListFilter;
      const selected = this.#active.has(filter);
      button.setAttribute('aria-pressed', String(selected));
      const count = button.querySelector('.chip-count');
      if (count) count.textContent = String(this.#result.counts[filter]);
    }
  }

  /** 按当前筛选重画列表与状态行 */
  #renderList(): void {
    const result = this.#result;
    if (!result || !this.#list || !this.#empty || !this.#count || !this.#status) return;

    const shown = filterItems(result.items, this.#active);
    this.#count.textContent = `${result.total} 个 mod`;
    this.#count.dataset.tone = 'calm';
    this.#status.textContent =
      this.#active.size === 0
        ? `显示全部 ${shown.length} 个 · 点标题在新标签打开`
        : `显示 ${shown.length}/${result.total} · 点标题在新标签打开`;

    this.#list.replaceChildren();
    this.#list.hidden = shown.length === 0;
    this.#empty.hidden = shown.length > 0;
    this.#empty.textContent = result.total
      ? '本页没有符合当前筛选的 mod'
      : '往下滚动或翻页后再看';

    for (const item of shown) this.#list.append(this.#itemOf(item));
  }

  #itemOf(item: ModTile): HTMLAnchorElement {
    const anchor = document.createElement('a');
    anchor.className = 'item';
    anchor.href = item.url;
    anchor.title = item.title;
    // 用户点标题是「想看看这个 mod 的详情」，不该把当前列表冲掉。
    // 用户手势触发的 <a target="_blank"> 不会被弹窗拦截，不需要动用 GM_openInTab；
    // 保留 href 让右键「新标签页打开」与复制地址照常可用。
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';

    const title = document.createElement('span');
    title.className = 'item-title';
    title.textContent = item.title;
    anchor.append(title);

    const meta = document.createElement('span');
    meta.className = 'item-meta';
    const updated = datePart(item.updatedAt);
    const metaText = document.createElement('span');
    metaText.className = 'meta-text';
    metaText.textContent = [updated ? `更新于 ${updated}` : '更新时间未知', item.category]
      .filter(Boolean)
      .join(' · ');
    meta.append(metaText);
    // 标记做成彩色徽章，扫一眼就能看出这张卡为什么被筛出来
    if (item.downloaded) meta.append(this.#flagOf('downloaded', '已下载'));
    if (item.updateAvailable) meta.append(this.#flagOf('update', '有更新'));
    if (item.adult) meta.append(this.#flagOf('adult', 'Adult'));
    anchor.append(meta);

    return anchor;
  }

  #flagOf(kind: 'downloaded' | 'update' | 'adult', label: string): HTMLSpanElement {
    const flag = document.createElement('span');
    flag.className = 'flag';
    flag.dataset.kind = kind;
    flag.textContent = label;
    return flag;
  }
}

if (!customElements.get(tag('list-filter-panel'))) {
  customElements.define(tag('list-filter-panel'), ListFilterPanelElement);
}
