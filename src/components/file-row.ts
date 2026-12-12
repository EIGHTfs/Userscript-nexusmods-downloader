import { eventName, tag } from '../core/brand';
import { progressGradient } from '../core/format';
import { ref } from '../ui/tokens';

/**
 * 单个文件行。
 *
 * 四段结构，从上到下：徽章 / 标题 / 进度条 / 操作。
 * 这样每段各占一行，长标题不会把按钮挤出去，进度条也不会挤在文字中间。
 * 行高固定（见 ROW_HEIGHT_PX），列表才能算出「保底两行」的高度。
 */

/** aria2 按钮的三种状态：不显示 / 连不上（置灰）/ 可用 */
export type Aria2State = 'hidden' | 'offline' | 'ready';

/** 下载状态：决定按钮文案、徽章与进度条是否可见 */
export type RowState = 'idle' | 'downloading' | 'done' | 'error';

export interface FileRowInfo {
  name: string;
  version?: string;
  /** 一段不带 v 前缀的说明文本（合集里放的是这个 mod 指定的文件名） */
  note?: string;
  sizeLabel?: string;
  downloaded?: boolean;
  aria2State?: Aria2State;
  /** 站点给的文件分类：MAIN / OPTIONAL / ARCHIVED 等，空则不显示 */
  category?: string;
}

const ROW_TEMPLATE = document.createElement('template');
ROW_TEMPLATE.innerHTML = `
  <style>
    :host {
      display: block;
      font: ${ref('font-body')};
      color: ${ref('text')};
      border-bottom: 1px solid ${ref('border')};
    }
    :host([hidden]) { display: none; }
    [hidden] { display: none !important; }
    :host(:last-child) { border-bottom: none; }

    /* 四段各占一行：徽章 / 标题 / 进度条 / 操作 */
    .row {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 8px ${ref('pad')};
    }

    /* 徽章行：分类与「已下载」各占一格；没有徽章时也保留高度，
       免得有无徽章的行高低不一，列表滚动时看着跳 */
    .badges {
      display: flex;
      align-items: center;
      gap: 4px;
      min-height: 15px;
    }
    .category {
      flex: none;
      padding: 0 5px;
      border-radius: 3px;
      border: 1px solid ${ref('border-strong')};
      font-size: 10px;
      line-height: 14px;
      letter-spacing: 0.04em;
      color: ${ref('text-dim')};
      text-transform: uppercase;
    }
    .badge {
      flex: none;
      display: inline-flex;
      align-items: center;
      gap: 3px;
      padding: 0 6px;
      border-radius: 4px;
      font-size: ${ref('font-size-xs')};
      line-height: 15px;
      color: ${ref('on-accent')};
      background: ${ref('accent')};
    }
    .badge svg { width: 10px; height: 10px; }

    /* 标题行：独占一行，长了就省略，不挤压其它段 */
    .name {
      font-weight: 500;
      line-height: 1.35;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    /* 进度条行：没有进度时整行隐藏（用 hidden，不占位） */
    .progress {
      display: flex;
      align-items: center;
      gap: ${ref('gap-sm')};
    }
    .progress[hidden] { display: none; }
    .bar {
      flex: 1;
      height: 5px;
      min-width: 0;
      border-radius: 999px;
      background: ${ref('bg-raised')};
      overflow: hidden;
    }
    .bar > i {
      display: block;
      height: 100%;
      width: 0%;
      border-radius: 999px;
      transition: width 0.25s ease;
    }
    .pct {
      flex: none;
      font-size: ${ref('font-size-xs')};
      color: ${ref('text-muted')};
      font-variant-numeric: tabular-nums;
    }

    /* 操作行：按钮靠右，宽度不参与压缩 */
    .actions {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: ${ref('gap-sm')};
      min-height: 26px;
    }
    .meta {
      margin-right: auto;
      font-size: ${ref('font-size-xs')};
      color: ${ref('text-dim')};
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
    }
    /* 版本与体积之间的分隔点，避免写进文本节点 */
    .size:not(:empty)::before { content: ' · '; }
    /* 说明文本比版本长得多（合集里是文件名），超长按容器宽度截断 */
    .note:not(:empty) { max-width: 14em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: inline-block; vertical-align: bottom; }
    .note:not(:empty)::before { content: '· '; }
    button {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex: none;
      padding: 3px 10px;
      border-radius: ${ref('radius-sm')};
      border: 1px solid ${ref('border-strong')};
      background: ${ref('bg-raised')};
      color: ${ref('text')};
      font: inherit;
      font-size: ${ref('font-size-xs')};
      white-space: nowrap;
      cursor: pointer;
    }
    button:hover:not(:disabled) { border-color: ${ref('accent')}; }
    button:focus-visible { outline: 2px solid ${ref('accent')}; outline-offset: 1px; }
    button:disabled { opacity: 0.45; cursor: not-allowed; }
    button svg { width: 13px; height: 13px; flex: none; }

    /* 一键下载：主操作，用强调色 */
    .download {
      border-color: ${ref('accent')};
      color: ${ref('accent-hover')};
    }
    :host([state="downloading"]) .download { opacity: 0.5; cursor: progress; }
    :host([state="done"]) .download { border-color: ${ref('border-strong')}; color: ${ref('text-muted')}; }
    :host([state="error"]) .download { border-color: ${ref('danger')}; color: ${ref('danger')}; }
  </style>

  <div class="row">
    <div class="badges">
      <span class="category" hidden></span>
      <span class="badge" hidden><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>已下载</span>
    </div>
    <div class="name"></div>

    <div class="name"></div>

    <div class="progress" hidden>
      <div class="bar"><i></i></div>
      <span class="pct"></span>
    </div>

    <div class="actions">
      <span class="meta"><span class="version"></span><span class="note"></span><span class="size"></span></span>
      <button class="download" type="button">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" />
        </svg>
        <span class="download-label">一键下载</span>
      </button>
      <button class="aria2" type="button" hidden>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <line x1="22" y1="2" x2="11" y2="13" /><polygon points="22 2 15 22 11 13 2 9 22 2" />
        </svg>
        <span>aria2</span>
      </button>
      <button class="pause" type="button" title="暂停这一行的任务" hidden>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <line x1="9" y1="5" x2="9" y2="19" /><line x1="15" y1="5" x2="15" y2="19" />
        </svg>
        <span>暂停</span>
      </button>
      <button class="stop" type="button" title="停止这一行的任务" hidden>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="6" y="6" width="12" height="12" rx="1" />
        </svg>
        <span>停止</span>
      </button>
    </div>
  </div>
`;

export class FileRowElement extends HTMLElement {
  static readonly observedAttributes = ['state', 'name', 'version', 'note', 'size', 'aria2-state', 'category', 'paused'];

  #name: HTMLElement | null = null;
  #version: HTMLElement | null = null;
  #note: HTMLElement | null = null;
  #size: HTMLElement | null = null;
  #category: HTMLElement | null = null;
  #badge: HTMLElement | null = null;
  #progress: HTMLElement | null = null;
  #bar: HTMLElement | null = null;
  #percent: HTMLElement | null = null;
  #download: HTMLButtonElement | null = null;
  #downloadLabel: HTMLElement | null = null;
  #aria2: HTMLButtonElement | null = null;
  #pause: HTMLButtonElement | null = null;
  #stop: HTMLButtonElement | null = null;

  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.append(ROW_TEMPLATE.content.cloneNode(true));
    this.#name = root.querySelector('.name') as HTMLElement | null;
    this.#version = root.querySelector('.version') as HTMLElement | null;
    this.#note = root.querySelector('.note') as HTMLElement | null;
    this.#size = root.querySelector('.size') as HTMLElement | null;
    this.#category = root.querySelector('.category') as HTMLElement | null;
    this.#badge = root.querySelector('.badge') as HTMLElement | null;
    this.#progress = root.querySelector('.progress') as HTMLElement | null;
    this.#bar = root.querySelector('.bar > i') as HTMLElement | null;
    this.#percent = root.querySelector('.pct') as HTMLElement | null;
    this.#download = root.querySelector('button.download') as HTMLButtonElement | null;
    this.#downloadLabel = root.querySelector('.download-label') as HTMLElement | null;
    this.#aria2 = root.querySelector('button.aria2') as HTMLButtonElement | null;
    this.#pause = root.querySelector('button.pause') as HTMLButtonElement | null;
    this.#stop = root.querySelector('button.stop') as HTMLButtonElement | null;
  }

  #handleDownload = (): void => {
    this.dispatchEvent(
      new CustomEvent(eventName('file-download'), {
        bubbles: true,
        composed: true,
        detail: { channel: 'browser', row: this },
      }),
    );
  };

  #handleAria2 = (): void => {
    this.dispatchEvent(
      new CustomEvent(eventName('file-download'), {
        bubbles: true,
        composed: true,
        detail: { channel: 'aria2', row: this },
      }),
    );
  };

  /** 暂停/停止只作用于这一行对应的任务，与发起下载走同一条上报路径 */
  #handlePause = (): void => {
    this.dispatchEvent(
      new CustomEvent(eventName('file-download'), {
        bubbles: true,
        composed: true,
        detail: { channel: 'pause', row: this },
      }),
    );
  };

  #handleStop = (): void => {
    this.dispatchEvent(
      new CustomEvent(eventName('file-download'), {
        bubbles: true,
        composed: true,
        detail: { channel: 'stop', row: this },
      }),
    );
  };

  connectedCallback(): void {
    this.#download?.addEventListener('click', this.#handleDownload);
    this.#aria2?.addEventListener('click', this.#handleAria2);
    this.#pause?.addEventListener('click', this.#handlePause);
    this.#stop?.addEventListener('click', this.#handleStop);
    this.#render();
  }

  disconnectedCallback(): void {
    this.#download?.removeEventListener('click', this.#handleDownload);
    this.#aria2?.removeEventListener('click', this.#handleAria2);
    this.#pause?.removeEventListener('click', this.#handlePause);
    this.#stop?.removeEventListener('click', this.#handleStop);
  }

  attributeChangedCallback(): void {
    this.#render();
  }

  /** 一次填完基础信息；进度这类高频变化走方法，避免每帧写一轮属性 */
  setInfo(info: FileRowInfo): void {
    this.setAttribute('name', info.name);
    this.setAttribute('version', info.version ?? '');
    this.setAttribute('note', info.note ?? '');
    this.setAttribute('size', info.sizeLabel ?? '');
    this.setAttribute('aria2-state', info.aria2State ?? 'hidden');
    if (info.category) this.setAttribute('category', info.category);
    else this.removeAttribute('category');

    // 正在下载的行不许被重渲染打回 idle：
    // 面板会因为「刷新列表」「探测结果回来」「窗口尺寸变化后重排」等原因重新渲染，
    // 一旦把状态覆盖掉，行内进度条会当场消失。
    // 但如果这次明确说「已下载」，那就是真的下完了，允许切到 done。
    if (this.getAttribute('state') !== 'downloading' || info.downloaded) {
      this.setAttribute('state', info.downloaded ? 'done' : 'idle');
    }
  }

  /** 进度：percent 为 null 表示总大小还没探到，只显示文案不显示比例 */
  setProgress(percent: number | null, label: string): void {
    if (!this.#progress) return;
    // 主动显示而不是「看状态决定」：状态可能被重渲染改掉，
    // 而进度是这一行正在发生的事实，不该被别处的刷新顺手抹掉
    this.#progress.hidden = false;
    if (this.#bar) {
      const clamped = percent === null ? 100 : Math.max(0, Math.min(100, percent));
      this.#bar.style.width = `${clamped}%`;
      // 条的颜色跟着百分比走：红→黄→绿，余光一扫就知道大概到哪了
      this.#bar.style.background = progressGradient(clamped);
    }
    if (this.#percent) this.#percent.textContent = label;
  }

  /** 下载完成后收起进度条（保留徽章与按钮） */
  #hideProgress(): void {
    if (this.#progress) this.#progress.hidden = true;
  }

  #render(): void {
    const state = (this.getAttribute('state') ?? 'idle') as RowState;
    const name = this.getAttribute('name') ?? '';
    const version = this.getAttribute('version') ?? '';
    const note = this.getAttribute('note') ?? '';
    const size = this.getAttribute('size') ?? '';
    const category = this.getAttribute('category') ?? '';
    const aria2State = (this.getAttribute('aria2-state') ?? 'hidden') as Aria2State;

    if (this.#name) this.#name.textContent = name;
    if (this.#version) this.#version.textContent = version ? `v${version}` : '';
    if (this.#note) this.#note.textContent = note;
    // 体积只放数值，前面的分隔点交给 CSS，避免文本节点里混进空格
    if (this.#size) this.#size.textContent = size;

    if (this.#category) {
      this.#category.hidden = !category;
      this.#category.textContent = category;
    }
    if (this.#badge) this.#badge.hidden = state !== 'done';

    // 下载中显式显示进度条；其余状态收起（进度条只表达「正在下」）
    if (state === 'downloading') {
      if (this.#progress) this.#progress.hidden = false;
    } else {
      this.#hideProgress();
    }

    if (this.#downloadLabel) {
      this.#downloadLabel.textContent = state === 'downloading' ? '下载中…' : state === 'error' ? '重试' : '一键下载';
    }
    // 下完就禁用：避免重复点触发第二次请求（要重下需先清掉已下载记录）
    if (this.#download) this.#download.disabled = state === 'downloading' || state === 'done';

    if (this.#aria2) {
      this.#aria2.hidden = aria2State === 'hidden';
      // 连不上时置灰并说明原因：让用户一眼看出是配置问题，而不是点了才报错
      this.#aria2.disabled = aria2State !== 'ready' || state === 'downloading';
      this.#aria2.title = aria2State === 'offline' ? 'aria2 连不上：请检查设置里的地址与 token' : '';
    }

    // 暂停/停止只在「这一行真的在跑」时出现：没在下的行给这两个按钮没有意义。
    // 暂停后行仍是 downloading（进度定格），按钮文案切成「继续」，否则用户没有恢复入口
    const running = state === 'downloading';
    const isPaused = this.hasAttribute('paused');
    if (this.#pause) {
      this.#pause.hidden = !running;
      const label = this.#pause.querySelector('span');
      if (label) label.textContent = isPaused ? '继续' : '暂停';
    }
    if (this.#stop) this.#stop.hidden = !running;
  }
}

if (!customElements.get(tag('file-row'))) {
  customElements.define(tag('file-row'), FileRowElement);
}
