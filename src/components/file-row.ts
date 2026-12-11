import { eventName, tag } from '../core/brand';
import { progressGradient } from '../core/format';
import { ref } from '../ui/tokens';

/**
 * 单个文件一行：标题、版本/体积、两个下载按钮、行内进度、已下载徽章
 * （自定义元素，标签名由 tag() 生成，注释里不写死具体名字）。
 *
 * 为什么不干脆在面板里拼字符串：进度是每秒都在变的东西，
 * 拼字符串就得整表重渲（还会丢焦点）；做成组件后只动自己这一行的一份 DOM。
 *
 * 组件仍是**纯消费者**：点按钮只派发事件，不自己发请求、不自己写存储，
 * 通道选择与状态机都在外层，便于单独测试与替换。
 */

/** 行状态：面板只用这几种，避免各处自己发明字符串 */
export type FileRowState = 'idle' | 'queued' | 'downloading' | 'done' | 'error';

const ROW_TEMPLATE = document.createElement('template');
ROW_TEMPLATE.innerHTML = `
  <style>
    :host {
      display: grid;
      grid-template-columns: 1fr auto;
      gap: ${ref('gap-sm')} ${ref('pad')};
      padding: 10px ${ref('pad')};
      border-bottom: 1px solid ${ref('border')};
      font: ${ref('font-body')};
      color: ${ref('text')};
      transition: background 0.14s ease;
    }
    :host([hidden]) { display: none; }
    /* 组件里只要给元素设了 display（badge 是 inline-flex、progress 是 grid），
       [hidden] 就不再隐藏它 —— 统一补一条兜底，以后新增元素也不用逐个记得 */
    [hidden] { display: none !important; }
    :host(:hover) { background: ${ref('bg-row')}; }
    /* 已下载的整行压暗，扫一眼就知道不用再下 */
    :host([state="done"]) > div { opacity: 0.6; }
    :host([state="done"]:hover) { background: transparent; }

    .title { display: flex; align-items: center; gap: ${ref('gap-sm')}; min-width: 0; }
    .name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-weight: 500;
    }
    /* 分类标签（MAIN / OPTIONAL / ARCHIVED）：方角小标签，弱化存在感，
       只用来快速区分「主文件/可选/归档」 */
    .category {
      flex: none;
      padding: 0 5px;
      border-radius: 3px;
      border: 1px solid ${ref('border-strong')};
      font-size: 10px;
      line-height: 15px;
      letter-spacing: 0.04em;
      color: ${ref('text-dim')};
      text-transform: uppercase;
    }
    /* 已下载：圆角矩形（不是全圆胶囊），与分类标签同一视觉体系 */
    .badge {
      flex: none;
      display: inline-flex;
      align-items: center;
      gap: 3px;
      padding: 0 6px;
      border-radius: 4px;
      font-size: ${ref('font-size-xs')};
      line-height: 17px;
      letter-spacing: 0.02em;
      color: ${ref('on-accent')};
      background: ${ref('accent')};
    }
    /* 版本与体积必须分开站：挤在一起会读成「v118.0MB」这种假版本号 */
    /* 主体允许被压缩：否则名称的省略号永远不触发，按钮组会被挤出容器裁掉 */
    .main { flex: 1; min-width: 0; }
    .meta {
      display: flex;
      gap: ${ref('gap')};
      color: ${ref('text-muted')};
      font-size: ${ref('font-size-sm')};
    }
    .meta .version { color: ${ref('text-dim')}; }

    .progress { grid-column: 1 / -1; display: grid; grid-template-columns: 1fr auto; gap: ${ref('gap')}; align-items: center; }
    .bar {
      height: 5px;
      border-radius: 999px;
      background: ${ref('bg-raised')};
      overflow: hidden;
    }
    .bar > i {
      display: block;
      height: 100%;
      width: 0%;
      border-radius: 999px;
      background: linear-gradient(90deg, ${ref('accent')}, ${ref('accent-hover')});
      transition: width 0.3s ease;
    }
    :host([state="error"]) .bar > i { background: ${ref('danger')}; }
    :host([state="done"]) .bar > i { background: ${ref('success')}; }
    .pct {
      font-size: ${ref('font-size-xs')};
      color: ${ref('text-muted')};
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
    }

    .actions { display: flex; flex: none; gap: ${ref('gap-sm')}; align-items: center; }
    button {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 5px 11px;
      border-radius: ${ref('radius-sm')};
      border: 1px solid ${ref('border-strong')};
      background: ${ref('bg-raised')};
      color: ${ref('text')};
      font: inherit;
      font-size: ${ref('font-size-sm')};
      /* 面板一变窄按钮就会折成两行，按钮文案不该换行 */
      white-space: nowrap;
      cursor: pointer;
      transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
    }
    /* 图标跟着按钮文字色走：主按钮 hover 变深底时图标自动转成对比色 */
    button svg {
      flex: none;
      width: 14px;
      height: 14px;
    }
    .badge svg {
      width: 11px;
      height: 11px;
    }
    button:hover:not(:disabled) { background: ${ref('bg-hover')}; border-color: ${ref('accent')}; }
    button:focus-visible { outline: 2px solid ${ref('accent')}; outline-offset: 1px; }
    button:disabled { opacity: 0.4; cursor: not-allowed; }

    /* 主按钮：橙色描边 + 淡橙底，和次要按钮拉开层级 */
    .download:not(:disabled) {
      color: ${ref('accent-hover')};
      background: ${ref('accent-soft')};
      border-color: ${ref('accent')};
    }
    .download:hover:not(:disabled) { background: ${ref('accent')}; color: ${ref('on-accent')}; }
  </style>
  <div class="main" part="main">
    <div class="title"><span class="name"></span><span class="category" hidden></span><span class="badge" hidden><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>已下载</span></div>
    <div class="meta"><span class="version"></span><span class="size"></span></div>
  </div>
  <div class="actions" part="actions">
    <button class="download" type="button">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
        <polyline points="7 10 12 15 17 10" />
        <line x1="12" y1="15" x2="12" y2="3" />
      </svg>
      <span>一键下载</span>
    </button>
    <button class="aria2" type="button">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <line x1="22" y1="2" x2="11" y2="13" />
        <polygon points="22 2 15 22 11 13 2 9 22 2" />
      </svg>
      <span>aria2</span>
    </button>
  </div>
  <div class="progress" part="progress" hidden>
    <div class="bar"><i></i></div>
    <span class="pct"></span>
  </div>
`;

/**
 * aria2 按钮的三种状态：
 *   hidden  —— 根本没配 aria2，不显示按钮（不让用户点了才知道）
 *   offline —— 配了但连不上：按钮留着但置灰，鼠标停留能看到原因
 *   ready   —— 可用
 */
export type Aria2State = 'hidden' | 'offline' | 'ready';

export interface FileRowInfo {
  name: string;
  version?: string;
  sizeLabel?: string;
  downloaded?: boolean;
  aria2State?: Aria2State;
  /** 站点给的文件分类：MAIN / OPTIONAL / ARCHIVED / OLD_VERSION 等，空则不显示 */
  category?: string;
}

export class FileRowElement extends HTMLElement {
  static readonly observedAttributes = ['state', 'name', 'version', 'size', 'aria2-state', 'category'];

  #name: HTMLElement | null = null;
  #version: HTMLElement | null = null;
  #size: HTMLElement | null = null;
  #badge: HTMLElement | null = null;
  #progressBox: HTMLElement | null = null;
  #bar: HTMLElement | null = null;
  #percent: HTMLElement | null = null;
  #downloadButton: HTMLButtonElement | null = null;
  #aria2Button: HTMLButtonElement | null = null;

  #handleDownload = (): void => {
    this.#emit('browser');
  };
  #handleAria2 = (): void => {
    this.#emit('aria2');
  };

  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.append(ROW_TEMPLATE.content.cloneNode(true));
    this.#name = root.querySelector('.name');
    this.#version = root.querySelector('.version');
    this.#size = root.querySelector('.size');
    this.#badge = root.querySelector('.badge');
    this.#progressBox = root.querySelector('.progress');
    this.#bar = root.querySelector('.bar > i');
    this.#percent = root.querySelector('.pct');
    this.#downloadButton = root.querySelector('button.download');
    this.#aria2Button = root.querySelector('button.aria2');
  }

  connectedCallback(): void {
    this.#downloadButton?.addEventListener('click', this.#handleDownload);
    this.#aria2Button?.addEventListener('click', this.#handleAria2);
    this.#render();
  }

  disconnectedCallback(): void {
    this.#downloadButton?.removeEventListener('click', this.#handleDownload);
    this.#aria2Button?.removeEventListener('click', this.#handleAria2);
  }

  attributeChangedCallback(): void {
    this.#render();
  }

  /** 一次填完基础信息；属性用来做初始渲染，进度这类高频变化走方法，避免每秒写一轮属性 */
  setInfo(info: FileRowInfo): void {
    this.setAttribute('name', info.name);
    this.setAttribute('version', info.version ?? '');
    this.setAttribute('size', info.sizeLabel ?? '');
    this.setAttribute('aria2-state', info.aria2State ?? 'hidden');

    // 正在下载的行不许被重渲染打回 idle：
    // 面板会因为「刷新列表」「探测结果回来」「窗口尺寸变化后重排」等原因重新渲染，
    // 一旦把状态覆盖掉，行内进度条会当场消失（用户看到的正是这个现象）。
    // 但如果这次明确说「已下载」，那就是真的下完了，允许切到 done。
    if (this.getAttribute('state') !== 'downloading' || info.downloaded) {
      this.setAttribute('state', info.downloaded ? 'done' : 'idle');
    }
  }

  /** 进度：percent 为 null 表示总大小还没探到，只显示文案不显示比例 */
  setProgress(percent: number | null, label: string): void {
    if (!this.#progressBox) return;
    // 主动显示而不是「看状态决定」：状态可能被重渲染改掉，
    // 而进度是这一行正在发生的事实，不该被别处的刷新顺手抹掉
    this.#progressBox.hidden = false;
    if (this.#bar) {
      const clamped = percent === null ? 100 : Math.max(0, Math.min(100, percent));
      this.#bar.style.width = `${clamped}%`;
      // 条的颜色跟着百分比走：红→黄→绿，余光一扫就知道大概到哪了
      this.#bar.style.background = progressGradient(clamped);
    }
    if (this.#percent) this.#percent.textContent = label;
  }

  #emit(channel: 'browser' | 'aria2'): void {
    this.dispatchEvent(
      new CustomEvent(eventName('file-download'), {
        bubbles: true,
        composed: true,
        detail: { channel, row: this },
      }),
    );
  }

  #render(): void {
    const state = (this.getAttribute('state') as FileRowState | null) ?? 'idle';
    if (this.#name) this.#name.textContent = this.getAttribute('name') ?? '';
    if (this.#version) {
      const version = this.getAttribute('version') ?? '';
      this.#version.textContent = version ? `v${version}` : '';
    }
    if (this.#size) this.#size.textContent = this.getAttribute('size') ?? '';
    if (this.#badge) this.#badge.hidden = state !== 'done';
    if (this.#progressBox) this.#progressBox.hidden = state !== 'downloading';

    const busy = state === 'downloading' || state === 'queued';
    if (this.#downloadButton) this.#downloadButton.disabled = busy || state === 'done';

    // aria2 三态：没配就藏起来；配了连不上就置灰并说明原因，而不是让人点了才报错
    const aria2State = (this.getAttribute('aria2-state') as Aria2State | null) ?? 'hidden';
    if (this.#aria2Button) {
      this.#aria2Button.hidden = aria2State === 'hidden';
      this.#aria2Button.disabled = busy || aria2State === 'offline';
      this.#aria2Button.title = aria2State === 'offline' ? 'aria2 连不上：检查设置里的地址与 token' : '';
    }
  }
}

if (!customElements.get(tag('file-row'))) {
  customElements.define(tag('file-row'), FileRowElement);
}
