/**
 * 列表页的「有更新」面板。
 *
 * 只做一件事：把站点已经标在卡片上的 Update available 汇总成一份清单。
 * 不重画卡片角标、不自己判断版本 —— 站点角标在卡片左上角已经有了，
 * 再画一个只会让人分不清哪个是站点给的。
 *
 * 组件是纯消费者：扫描结果由外层传进来，点击交给浏览器原生跳转。
 */

import { eventName, tag } from '../core/brand';
import { ref } from '../ui/tokens';
import type { ListScanResult, UpdateItem } from '../page/list-updates';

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
      gap: 8px;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }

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
  <div class="list" id="list"></div>
  <div class="empty" id="empty" hidden></div>
`;

/** 「更新于 2025-11-06T09:55:03.000Z」只留日期部分，时分秒对判断有没有更新没意义 */
function datePart(iso: string): string {
  return iso ? iso.slice(0, 10) : '';
}

export class UpdatePanelElement extends HTMLElement {
  #game: HTMLElement | null = null;
  #count: HTMLElement | null = null;
  #status: HTMLElement | null = null;
  #list: HTMLElement | null = null;
  #empty: HTMLElement | null = null;
  /** 挂载前设置的值先存这里：createElement 之后、append 之前拿不到 shadow 里的节点 */
  #gameName = '';

  connectedCallback(): void {
    if (this.shadowRoot) return;
    const root = this.attachShadow({ mode: 'open' });
    root.append(UPDATE_TEMPLATE.content.cloneNode(true));
    this.#game = root.querySelector('#game');
    this.#count = root.querySelector('#count');
    this.#status = root.querySelector('#status');
    this.#list = root.querySelector('#list');
    this.#empty = root.querySelector('#empty');
    if (this.#gameName) this.setGame(this.#gameName);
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

  /** 卡片数量每变一次就重画：可更新项、已下载数、总数都可能一起变 */
  setResult(result: ListScanResult): void {
    const updates = result.updates;
    if (this.#count) {
      this.#count.textContent = updates.length ? `${updates.length} 个可更新` : '无需更新';
      this.#count.dataset.tone = updates.length ? 'alert' : 'calm';
    }
    if (this.#status) {
      this.#status.textContent = result.total
        ? `本页 ${result.total} 个 mod，其中 ${result.downloaded} 个你下载过`
        : '这一页还没读到 mod 卡片';
    }
    if (!this.#list || !this.#empty) return;

    this.#list.replaceChildren();
    this.#list.hidden = updates.length === 0;
    this.#empty.hidden = updates.length > 0;
    this.#empty.textContent = result.total
      ? '本页没有站点标记为「有更新」的 mod'
      : '往下滚动或翻页后再看';

    for (const update of updates) this.#list.append(this.#itemOf(update));
  }

  #itemOf(update: UpdateItem): HTMLAnchorElement {
    const anchor = document.createElement('a');
    anchor.className = 'item';
    anchor.href = update.url;
    anchor.title = update.title;
    // 用户点标题是「想看看这个 mod 的详情」，不该把当前列表页冲掉。
    // 用户手势触发的 <a target="_blank"> 不会被弹窗拦截，不需要动用 GM_openInTab；
    // 保留 href 让右键「新标签页打开」与复制地址照常可用。
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';

    const title = document.createElement('span');
    title.className = 'item-title';
    title.textContent = update.title;
    anchor.append(title);

    const meta = document.createElement('span');
    meta.className = 'item-meta';
    const updated = datePart(update.updatedAt);
    meta.textContent = [updated ? `更新于 ${updated}` : '更新时间未知', update.category]
      .filter(Boolean)
      .join(' · ');
    anchor.append(meta);

    return anchor;
  }
}

if (!customElements.get(tag('update-panel'))) {
  customElements.define(tag('update-panel'), UpdatePanelElement);
}
