import { eventName, tag } from '../core/brand';
import { ref } from '../ui/tokens';

/**
 * `<nmp-file-row>`：单个文件一行 —— 标题、版本/体积、两个下载按钮、行内进度、已下载徽章。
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
    .badge {
      flex: none;
      padding: 1px 7px;
      border-radius: 999px;
      font-size: ${ref('font-size-xs')};
      line-height: 16px;
      letter-spacing: 0.02em;
      color: ${ref('on-accent')};
      background: ${ref('accent')};
    }
    /* 版本与体积必须分开站：挤在一起会读成「v118.0MB」这种假版本号 */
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

    .actions { display: flex; gap: ${ref('gap-sm')}; align-items: center; }
    button {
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
  <div part="main">
    <div class="title"><span class="name"></span><span class="badge" hidden>已下载</span></div>
    <div class="meta"><span class="version"></span><span class="size"></span></div>
  </div>
  <div class="actions" part="actions">
    <button class="download" type="button">一键下载</button>
    <button class="aria2" type="button">→ aria2</button>
  </div>
  <div class="progress" part="progress" hidden>
    <div class="bar"><i></i></div>
    <span class="pct"></span>
  </div>
`;

export interface FileRowInfo {
  name: string;
  version?: string;
  sizeLabel?: string;
  downloaded?: boolean;
  /** 没填 aria2 地址时把 aria2 按钮藏起来，而不是留个点了会报错的按钮 */
  aria2Enabled?: boolean;
}

export class FileRowElement extends HTMLElement {
  static readonly observedAttributes = ['state', 'name', 'version', 'size'];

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
    this.setAttribute('state', info.downloaded ? 'done' : 'idle');
    if (this.#aria2Button) this.#aria2Button.hidden = info.aria2Enabled === false;
  }

  /** 进度：percent 为 null 表示总大小还没探到，只显示文案不显示比例 */
  setProgress(percent: number | null, label: string): void {
    if (!this.#progressBox) return;
    this.#progressBox.hidden = this.getAttribute('state') !== 'downloading';
    if (this.#bar) {
      const clamped = percent === null ? 100 : Math.max(0, Math.min(100, percent));
      this.#bar.style.width = `${clamped}%`;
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
    if (this.#aria2Button) this.#aria2Button.disabled = busy;
  }
}

if (!customElements.get(tag('file-row'))) {
  customElements.define(tag('file-row'), FileRowElement);
}
