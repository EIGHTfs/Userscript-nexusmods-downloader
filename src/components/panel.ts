import { eventName, tag } from '../core/brand';
import { ref } from '../ui/tokens';
import { type FileRowElement, type FileRowInfo } from './file-row';
import './file-row';

/**
 * 下载面板：顶部汇总 + 文件列表（自定义元素，标签名由 tag() 生成，注释里不写死具体名字）。
 *
 * 渲染策略：按 fileId 复用已有的行，只在文件集合真的变了时增删。
 * 整表重建会把正在动的进度条、焦点、滚动位置一起冲掉，而下载过程中
 * 文件集合其实是稳定的，变化的是每一行自己的进度。
 *
 * 仍然是纯消费者：行的下载事件原样转发出去（带上 fileId），
 * 谁来下、下成功算谁的，都不在这里决定。
 */

export interface PanelFile extends FileRowInfo {
  fileId: string;
}

const PANEL_TEMPLATE = document.createElement('template');
PANEL_TEMPLATE.innerHTML = `
  <style>
    :host {
      display: flex;
      flex-direction: column;
      min-height: 0;
      font: ${ref('font-body')};
      color: ${ref('text')};
    }
    :host([hidden]) { display: none; }
    /* 同上：给了 display 的元素不补这条，hidden 属性会失效 */
    [hidden] { display: none !important; }

    .head {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: ${ref('gap')};
      padding: ${ref('pad')};
      border-bottom: 1px solid ${ref('border')};
      background: linear-gradient(180deg, ${ref('bg-raised')}, ${ref('bg-panel')});
    }
    .summary {
      font-size: ${ref('font-size-sm')};
      color: ${ref('text')};
      font-variant-numeric: tabular-nums;
    }
    /* 状态行：下载进度、错误提示都写这里，一行就够，不再另开日志区 */
    .status {
      font-size: ${ref('font-size-xs')};
      color: ${ref('text-muted')};
      text-align: right;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .status[data-tone="error"] { color: ${ref('danger')}; }
    .status[data-tone="ok"] { color: ${ref('success')}; }

    .list {
      flex: 1;
      min-height: 0;
      overflow: auto;
      overscroll-behavior: contain;
    }
    /* shadow 内的滚动条自己管，否则深色面板上会出现一条扎眼的白条 */
    .list::-webkit-scrollbar { width: 8px; }
    .list::-webkit-scrollbar-thumb { background: ${ref('border-strong')}; border-radius: 999px; }
    .list::-webkit-scrollbar-track { background: transparent; }

    .empty {
      margin: 0;
      padding: 28px ${ref('pad')};
      text-align: center;
      color: ${ref('text-dim')};
      font-size: ${ref('font-size-sm')};
    }
    .empty[hidden] { display: none; }
  </style>
  <div class="head" part="head">
    <span class="summary"></span>
    <span class="status" part="status"></span>
  </div>
  <div class="list" part="list"></div>
  <p class="empty" hidden>这个 mod 没有可下载的文件</p>
`;

export class PanelElement extends HTMLElement {
  /** 目前没有需要反射成属性的状态，但显式声明空数组可以防止以后误加钩子被静默忽略 */
  static readonly observedAttributes: string[] = [];

  #list: HTMLElement | null = null;
  #empty: HTMLElement | null = null;
  #summary: HTMLElement | null = null;
  #status: HTMLElement | null = null;
  #rows = new Map<string, FileRowElement>();

  /** 行事件统一在面板这一层接住：行自己不知道 fileId，面板知道 */
  #handleRowDownload = (event: Event): void => {
    const detail = (event as CustomEvent<{ channel: 'browser' | 'aria2'; row: FileRowElement }>).detail;
    const fileId = detail?.row?.getAttribute('file-id') ?? '';
    event.stopPropagation();
    this.dispatchEvent(
      new CustomEvent(eventName('download'), {
        bubbles: true,
        composed: true,
        detail: { fileId, channel: detail?.channel ?? 'browser', row: detail?.row },
      }),
    );
  };

  /** 外部（例如保存设置后）想往状态行写一句话时走这里，不必持有面板实例 */
  #handleStatus = (event: Event): void => {
    const detail = (event as CustomEvent<{ text?: string; tone?: 'info' | 'ok' | 'error' }>).detail;
    if (!detail?.text) return;
    this.setStatus(detail.text, detail.tone ?? 'info');
  };

  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.append(PANEL_TEMPLATE.content.cloneNode(true));
    this.#list = root.querySelector('.list');
    this.#empty = root.querySelector('.empty');
    this.#summary = root.querySelector('.summary');
    this.#status = root.querySelector('.status');
  }

  connectedCallback(): void {
    this.addEventListener(eventName('file-download'), this.#handleRowDownload);
    this.addEventListener(eventName('status'), this.#handleStatus);
  }

  disconnectedCallback(): void {
    this.removeEventListener(eventName('file-download'), this.#handleRowDownload);
    this.removeEventListener(eventName('status'), this.#handleStatus);
  }

  /** 汇总行文案由外层给：这里不知道「浏览器几个、aria2 几个」这类业务口径 */
  setSummary(text: string): void {
    if (this.#summary) this.#summary.textContent = text;
  }

  /** 状态行同样由外层给：进度、错误、成功提示都写这里，传空串即清空 */
  setStatus(text: string, tone: 'info' | 'ok' | 'error' = 'info'): void {
    if (!this.#status) return;
    this.#status.textContent = text;
    // 用 data 属性控制颜色，避免外层去拼样式字符串
    if (tone === 'info') this.#status.removeAttribute('data-tone');
    else this.#status.setAttribute('data-tone', tone);
  }

  /** 按 fileId 增删行，已存在的行原地保留（进度与焦点不受影响） */
  setFiles(files: PanelFile[]): void {
    if (!this.#list) return;
    const keep = new Set(files.map((file) => file.fileId));

    for (const [fileId, row] of this.#rows) {
      if (keep.has(fileId)) continue;
      row.remove();
      this.#rows.delete(fileId);
    }

    for (const file of files) {
      let row = this.#rows.get(file.fileId);
      if (!row) {
        row = document.createElement(tag('file-row')) as FileRowElement;
        row.setAttribute('file-id', file.fileId);
        this.#rows.set(file.fileId, row);
        this.#list.append(row);
      }
      row.setInfo(file);
    }

    if (this.#empty) this.#empty.hidden = files.length > 0;
  }

  /** 给外层拿某一行用（下发进度时要按 fileId 找到对应行） */
  rowOf(fileId: string): FileRowElement | undefined {
    return this.#rows.get(fileId);
  }
}

if (!customElements.get(tag('panel'))) {
  customElements.define(tag('panel'), PanelElement);
}
