import { eventName, tag } from '../core/brand';
import { formatBytes, progressGradient } from '../core/format';
import { ref } from '../ui/tokens';
import { type FileRowElement, type FileRowInfo } from './file-row';
import './file-row';

/**
 * 下载面板。
 *
 * 布局由**外部**通过 `layout` 属性决定，组件内部不判断窗口尺寸、不用媒体查询、
 * 不监听 resize：同一份组件在横竖屏下只靠 CSS 选择器切换结构，改布局不需要重渲染。
 *
 *   layout="portrait"（默认）  纵向：头部 → 工具条 → 状态 → 总进度 → 文件列表
 *   layout="landscape"         横向：左侧信息栏（头部/工具条/状态/总进度）+ 右侧文件列表
 *
 * 组件是纯消费者：只负责显示与派发事件，下载、存储、权限都在外层。
 */

/** 账号身份档位；配色由 CSS 按 data-role 取，组件不关心具体颜色 */
export type AccountRole = 'member' | 'supporter' | 'premium' | 'author';

/** 组件接受的属性；目前只有布局，后续新增也集中在这里 */
export interface PanelProps {
  layout?: 'portrait' | 'landscape';
}

export interface PanelFile extends FileRowInfo {
  fileId: string;
}

export type ToolAction = 'refresh' | 'images' | 'images-aria2' | 'pair' | 'download-all';

/** 面板对外抛出的事件载荷 */
export interface PanelDownloadDetail {
  fileId: string;
  /**
   * 行内按钮的意图。
   *   browser / aria2 —— 发起下载
   *   pause —— 暂停这一行对应的任务（浏览器通道中断当前段 / aria2 任务暂停）
   *   stop  —— 停止这一行对应的任务（浏览器通道中断 / aria2 任务移除）
   */
  channel: 'browser' | 'aria2' | 'pause' | 'stop';
  row?: FileRowElement;
}

export interface PanelToolbarDetail {
  tool: ToolAction | 'settings';
}

export interface PanelStatusDetail {
  text: string;
  tone?: 'info' | 'ok' | 'error';
}

export interface TotalProgressState {
  /** 有没有正在下的任务；没有时整块隐藏 */
  active: boolean;
  loaded: number;
  total: number;
  speedLabel: string;
  sourceLabel: string;
}

/**
 * 错误提示停留多久自动消失。
 *
 * 网络抖一下就把红字永久挂在面板上，用户即使看到「已保存」也以为出了问题；
 * 但立刻消失又来不及读完原因，所以留几秒。
 */
const ERROR_LINGER_MS = 8000;

const PANEL_TEMPLATE = document.createElement('template');
PANEL_TEMPLATE.innerHTML = `
  <style>
    :host {
      /* 必须自己参与父级的 flex 收缩：内容一多才不会把面板顶穿。
         写成 block 时高度由内容撑开，max-height 只能从外面裁掉，
         列表本身永远不会滚动 —— 文件一多面板就直接超出屏幕。 */
      display: flex;
      flex-direction: column;
      /* 作为面板容器的子项：允许被压缩，且压缩后自己裁掉溢出 */
      flex: 1 1 auto;
      min-height: 0;
      overflow: hidden;
      font: ${ref('font-body')};
      color: ${ref('text')};
    }
    :host([hidden]) { display: none; }
    [hidden] { display: none !important; }

    /* 竖屏（默认）：一路纵向排下来 */
    .layout {
      display: flex;
      flex-direction: column;
      /* 用 flex 而不是 height:100%：父级高度由 max-height 决定时百分比高度算不出来 */
      flex: 1;
      min-height: 0;
    }
    /* 信息区高度固定：收缩全部由列表承担，否则头部/工具条会被压扁 */
    .side { display: flex; flex-direction: column; flex: none; }
    .main { flex: 1; min-height: 0; display: flex; flex-direction: column; }

    /* 布局属性只作为入口保留：横竖屏不改结构，只影响可用高度（高度由视口与列表保底行数决定）。
       将来若要「横屏更密」这类差异化，在这里加选择器即可，不用动 JS。 */

    .head {
      display: flex;
      align-items: center;
      gap: ${ref('gap')};
      padding: 10px ${ref('pad')} 6px;
      background: linear-gradient(180deg, ${ref('bg-raised')}, ${ref('bg-panel')});
    }
    /* 顶部是两个徽章：mod 标题 + 用户名，样式同一套，都靠左排 */
    .summary {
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
    /* 账号胶囊：只是状态显示，不做成按钮，避免被当成可点 */
    .account {
      flex: none;
      max-width: 140px;
      padding: 1px 8px;
      border-radius: 4px;
      font-size: ${ref('font-size-xs')};
      color: ${ref('text-muted')};
      border: 1px solid ${ref('border')};
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    /* 身份四档配色：未登录保持中性；登录后按档位换前景/边框/底色 */
    .account[data-role="member"] {
      color: ${ref('role-member-fg')};
      border-color: ${ref('role-member-border')};
      background: ${ref('role-member-bg')};
    }
    .account[data-role="supporter"] {
      color: ${ref('role-supporter-fg')};
      border-color: ${ref('role-supporter-border')};
      background: ${ref('role-supporter-bg')};
    }
    .account[data-role="premium"] {
      color: ${ref('role-premium-fg')};
      border-color: ${ref('role-premium-border')};
      background: ${ref('role-premium-bg')};
    }
    .account[data-role="author"] {
      color: ${ref('role-author-fg')};
      border-color: ${ref('role-author-border')};
      background: ${ref('role-author-bg')};
    }

    .gear {
      flex: none;
      /* 齿轮推到最右：左边是两个徽章 */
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

    .toolbar {
      display: flex;
      align-items: center;
      gap: ${ref('gap-sm')};
      padding: 0 ${ref('pad')} 8px;
      border-bottom: 1px solid ${ref('border')};
      background: ${ref('bg-panel')};
      flex-wrap: wrap;
    }
    .toolbar button {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 3px 8px;
      border-radius: ${ref('radius-sm')};
      border: 1px solid ${ref('border-strong')};
      background: ${ref('bg-raised')};
      color: ${ref('text')};
      font: inherit;
      font-size: ${ref('font-size-xs')};
      white-space: nowrap;
      cursor: pointer;
    }
    .toolbar button:hover:not(:disabled) { background: ${ref('bg-hover')}; border-color: ${ref('accent')}; }
    .toolbar button:focus-visible { outline: 2px solid ${ref('accent')}; outline-offset: 1px; }
    .toolbar button:disabled { opacity: 0.4; cursor: not-allowed; }
    .toolbar svg { width: 13px; height: 13px; flex: none; }

    /* 目录授权状态：竖屏靠右收尾，横屏独占一行（栏太窄放不下） */
    .auth {
      margin-left: auto;
      font-size: ${ref('font-size-xs')};
      color: ${ref('text-dim')};
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
    }
    .auth[data-ok="yes"] { color: ${ref('success')}; }

    .status {
      padding: 4px ${ref('pad')};
      font-size: ${ref('font-size-xs')};
      color: ${ref('text-muted')};
      border-bottom: 1px solid ${ref('border')};
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .status:empty { display: none; }
    .status[data-tone="error"] { color: ${ref('danger')}; }
    .status[data-tone="ok"] { color: ${ref('success')}; }

    /* 总进度：多个文件同时下载时看整体，行内进度各自报自己的 */
    .total {
      display: grid;
      gap: 4px;
      padding: 8px ${ref('pad')};
      border-bottom: 1px solid ${ref('border')};
      background: ${ref('bg-row')};
    }
    .total[hidden] { display: none; }
    .total-bar {
      height: 6px;
      border-radius: 999px;
      background: ${ref('bg-raised')};
      overflow: hidden;
    }
    .total-bar > i {
      display: block;
      height: 100%;
      width: 0%;
      border-radius: 999px;
      transition: width 0.3s ease;
    }
    .total-text {
      display: flex;
      flex-wrap: wrap;
      gap: ${ref('gap-sm')};
      font-size: ${ref('font-size-xs')};
      color: ${ref('text-muted')};
      font-variant-numeric: tabular-nums;
      overflow: hidden;
    }
    .total-text .speed { color: ${ref('accent-hover')}; }
    .total-text > span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .list {
      flex: 1;
      /* 保底能完整看到 N 行：横屏竖向空间再紧也不压没，超出的靠滚动 */
      min-height: ${ref('list-min-height')};
      /* 上限：竖屏 5 行；横屏在下面覆盖成 3 行 */
      max-height: ${ref('list-max-height')};
      min-width: 0;
      overflow: auto;
      overscroll-behavior: contain;
    }
    /* 横屏竖向空间紧张：列表最多 3 行，面板整体高度随之被压下来 */
    :host([layout="landscape"]) .list { max-height: ${ref('list-max-height-landscape')}; }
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

  <div class="layout">
    <div class="side">
      <div class="head" part="head">
        <span class="summary"></span>
        <span class="account" part="account">未登录</span>
        <button class="gear" type="button" title="设置">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6 1.65 1.65 0 0 0 10 3.09V3a2 2 0 1 1 4 0v.09A1.65 1.65 0 0 0 15 4.6a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9c.14.5.55.86 1.06 1H21a2 2 0 1 1 0 4h-.09c-.51.14-.92.5-1.06 1Z" />
          </svg>
        </button>
      </div>

      <div class="toolbar" part="toolbar">
        <button type="button" data-tool="refresh" title="刷新文件列表">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="23 4 23 10 17 10" /><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
          </svg>
          刷新
        </button>
        <button type="button" data-tool="download-all" title="下载合集内全部文件" hidden>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" />
          </svg>
          <span class="download-all-label">全部下载</span>
        </button>
        <button type="button" data-tool="images" title="下载图片到 mod 目录">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="8.5" cy="8.5" r="1.5" /><polyline points="21 15 16 10 5 21" />
          </svg>
          图片
        </button>
        <button type="button" data-tool="images-aria2" title="图片整批交给 aria2" disabled>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <line x1="22" y1="2" x2="11" y2="13" /><polygon points="22 2 15 22 11 13 2 9 22 2" />
          </svg>
          图片→aria2
        </button>
        <button type="button" data-tool="pair" title="选择或重新授权归档目录">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
          </svg>
          选目录
        </button>
        <span class="auth" part="auth">未授权目录</span>
      </div>

      <div class="status" part="status"></div>

      <div class="total" part="total" hidden>
        <div class="total-bar"><i></i></div>
        <div class="total-text">
          <span class="loaded"></span>
          <span class="speed"></span>
          <span class="source"></span>
        </div>
      </div>
    </div>

    <div class="main">
      <div class="list" part="list"></div>
      <p class="empty" hidden>这个 mod 没有可下载的文件</p>
    </div>
  </div>
`;

export class PanelElement extends HTMLElement {
  /**
   * 布局不在这里监听：`layout` 只由外部设置，切换完全走 CSS。
   * 这样改布局不会触发任何 JS 重渲染。
   */
  static readonly observedAttributes: string[] = [];

  #list: HTMLElement | null = null;
  #empty: HTMLElement | null = null;
  #summary: HTMLElement | null = null;
  #status: HTMLElement | null = null;
  /** 错误提示的自动清除定时器；新消息进来时先取消，避免把后来的内容清掉 */
  #statusTimer = 0;
  #account: HTMLElement | null = null;
  #auth: HTMLElement | null = null;
  #imagesAria2Button: HTMLButtonElement | null = null;
  #downloadAllButton: HTMLButtonElement | null = null;
  #total: HTMLElement | null = null;
  #totalBar: HTMLElement | null = null;
  #totalLoaded: HTMLElement | null = null;
  #totalSpeed: HTMLElement | null = null;
  #rows = new Map<string, FileRowElement>();

  /** 行事件统一在面板这一层接住：行自己不知道 fileId，面板知道 */
  #handleRowDownload = (event: Event): void => {
    const detail = (event as CustomEvent<PanelDownloadDetail>).detail;
    const fileId = detail?.row?.getAttribute('file-id') ?? '';
    event.stopPropagation();
    this.dispatchEvent(
      new CustomEvent<PanelDownloadDetail>(eventName('download'), {
        bubbles: true,
        composed: true,
        detail: { fileId, channel: detail?.channel ?? 'browser', row: detail?.row },
      }),
    );
  };

  /** 外部（例如保存设置后）想往状态行写一句话时走这里，不必持有面板实例 */
  #handleStatus = (event: Event): void => {
    const detail = (event as CustomEvent<PanelStatusDetail>).detail;
    if (!detail?.text) return;
    this.setStatus(detail.text, detail.tone ?? 'info');
  };

  /** 工具条点击：只上报动作，具体做什么由外层决定 */
  #handleToolbarClick = (event: Event): void => {
    const target = (event.target as HTMLElement | null)?.closest('button[data-tool]');
    const tool = target?.getAttribute('data-tool') as ToolAction | null;
    if (!tool) return;
    this.dispatchEvent(
      new CustomEvent<PanelToolbarDetail>(eventName('toolbar'), {
        bubbles: true,
        composed: true,
        detail: { tool },
      }),
    );
  };

  #handleGearClick = (): void => {
    this.dispatchEvent(
      new CustomEvent<PanelToolbarDetail>(eventName('toolbar'), {
        bubbles: true,
        composed: true,
        detail: { tool: 'settings' },
      }),
    );
  };

  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.append(PANEL_TEMPLATE.content.cloneNode(true));
    this.#list = root.querySelector('.list') as HTMLElement | null;
    this.#empty = root.querySelector('.empty') as HTMLElement | null;
    this.#summary = root.querySelector('.summary') as HTMLElement | null;
    this.#status = root.querySelector('.status') as HTMLElement | null;
    this.#account = root.querySelector('.account') as HTMLElement | null;
    this.#auth = root.querySelector('.auth') as HTMLElement | null;
    this.#imagesAria2Button = root.querySelector('button[data-tool="images-aria2"]') as HTMLButtonElement | null;
    this.#downloadAllButton = root.querySelector('button[data-tool="download-all"]') as HTMLButtonElement | null;
    this.#total = root.querySelector('.total') as HTMLElement | null;
    this.#totalBar = root.querySelector('.total-bar > i') as HTMLElement | null;
    this.#totalLoaded = root.querySelector('.total-text .loaded') as HTMLElement | null;
    this.#totalSpeed = root.querySelector('.total-text .speed') as HTMLElement | null;
  }

  connectedCallback(): void {
    this.addEventListener(eventName('file-download'), this.#handleRowDownload);
    this.addEventListener(eventName('status'), this.#handleStatus);
    (this.shadowRoot?.querySelector('.toolbar') as HTMLElement | null)?.addEventListener('click', this.#handleToolbarClick);
    (this.shadowRoot?.querySelector('.gear') as HTMLButtonElement | null)?.addEventListener('click', this.#handleGearClick);
  }

  disconnectedCallback(): void {
    // 组件离场后不该还有定时器在改它的 DOM
    if (this.#statusTimer) {
      clearTimeout(this.#statusTimer);
      this.#statusTimer = 0;
    }
    this.removeEventListener(eventName('file-download'), this.#handleRowDownload);
    this.removeEventListener(eventName('status'), this.#handleStatus);
    (this.shadowRoot?.querySelector('.toolbar') as HTMLElement | null)?.removeEventListener('click', this.#handleToolbarClick);
    (this.shadowRoot?.querySelector('.gear') as HTMLButtonElement | null)?.removeEventListener('click', this.#handleGearClick);
  }

  /** 布局由外部设置；这里只做属性写入，不触发任何重渲染 */
  setLayout(layout: NonNullable<PanelProps['layout']>): void {
    this.setAttribute('layout', layout);
  }

  get layout(): NonNullable<PanelProps['layout']> {
    return this.getAttribute('layout') === 'landscape' ? 'landscape' : 'portrait';
  }

  /** 汇总行文案由外层给：这里不知道「浏览器几个、aria2 几个」这类业务口径 */
  setSummary(text: string): void {
    if (this.#summary) this.#summary.textContent = text;
  }

  /** 状态行同样由外层给：进度、错误、成功提示都写这里，传空串即清空 */
  /** 读当前状态文字：整批下载据此判断「上一个是不是失败了」，失败连着几次就停 */
  statusText(): string {
    return this.#status?.textContent ?? '';
  }

  setStatus(text: string, tone: 'info' | 'ok' | 'error' = 'info'): void {
    if (!this.#status) return;
    this.#status.textContent = text;
    // 用 data 属性控制颜色，避免外层去拼样式字符串
    if (tone === 'info') this.#status.removeAttribute('data-tone');
    else this.#status.setAttribute('data-tone', tone);

    // 任何新消息都先取消上一次的自动清除
    if (this.#statusTimer) {
      clearTimeout(this.#statusTimer);
      this.#statusTimer = 0;
    }
    // 错误提示不长期驻留：网络恢复后用户没有任何操作，红字却一直挂着会误导
    if (text && tone === 'error') {
      this.#statusTimer = window.setTimeout(() => {
        this.#statusTimer = 0;
        // 只在仍是同一条错误时清空，别把期间产生的新消息一起抹掉
        if (this.#status?.textContent === text) this.setStatus('');
      }, ERROR_LINGER_MS);
    }
  }

  /** 当前登录账号与身份；空名字显示「未登录」，让用户一眼知道是不是没登录导致取不到文件 */
  /**
   * 藏掉账号徽章。
   *
   * 合集页不查账号（它要的是合集清单，与谁登录无关），留着空徽章只会显示成
   * 「未登录」——那是一句与当前页面无关、还可能说错的话。
   */
  setAccountHidden(hidden: boolean): void {
    if (this.#account) this.#account.hidden = hidden;
  }

  setAccount(name: string, role: AccountRole = 'member'): void {
    if (!this.#account) return;
    const text = String(name ?? '').trim();
    this.#account.textContent = text || '未登录';
    if (text) {
      this.#account.setAttribute('data-login', 'yes');
      // 档位决定配色，具体颜色在 CSS 里
      this.#account.setAttribute('data-role', role);
    } else {
      this.#account.removeAttribute('data-login');
      this.#account.removeAttribute('data-role');
    }
  }

  /**
   * 归档能力状态，四种：
   *   fsa + 已授权 —— 可直接下载
   *   fsa + 有旧句柄但权限失效 —— 提示「重新授权」（浏览器重启后常见，点一次轻确认即可恢复）
   *   fsa + 从未选过 —— 提示「未授权目录」
   *   gm / none —— 探测不到目录能力时的降级通道，如实说明文件落在哪
   */
  setAuthState(state: {
    authorized?: boolean;
    expired?: boolean;
    folder?: string;
    channel?: 'fsa' | 'gm' | 'none';
  }): void {
    if (!this.#auth) return;
    const channel = state.channel ?? 'fsa';

    if (channel === 'none') {
      this.#auth.textContent = '此环境不支持归档目录';
      this.#auth.removeAttribute('data-ok');
      return;
    }
    if (channel === 'gm') {
      this.#auth.textContent = state.folder ? `下载到：${state.folder}/` : '下载到浏览器下载目录';
      this.#auth.setAttribute('data-ok', 'yes');
      return;
    }
    if (state.authorized) {
      this.#auth.textContent = state.folder ? `已授权：${state.folder}` : '已授权目录';
      this.#auth.setAttribute('data-ok', 'yes');
      return;
    }
    if (state.expired) {
      this.#auth.textContent = state.folder ? `需重新授权：${state.folder}` : '需重新授权目录';
      this.#auth.removeAttribute('data-ok');
      return;
    }
    this.#auth.textContent = '未授权目录';
    this.#auth.removeAttribute('data-ok');
  }

  /** aria2 可用性决定「图片→aria2」是否可点；文件行上的按钮状态由行自己管 */
  setAria2Ready(ready: boolean): void {
    if (this.#imagesAria2Button) this.#imagesAria2Button.disabled = !ready;
  }

  /**
   * 合集页的「全部下载」入口；label 传 null 表示当前页面不提供整批下载（详情页就是如此）。
   * 文本里带上数量，用户点之前就知道这一下要下多少个文件。
   */
  setDownloadAll(label: string | null, disabled = false): void {
    if (!this.#downloadAllButton) return;
    this.#downloadAllButton.hidden = !label;
    this.#downloadAllButton.disabled = !label || disabled;
    const text = this.#downloadAllButton.querySelector('.download-all-label');
    if (text && label) text.textContent = label;
  }

  /** 总进度：多个文件同时下时看整体；没有进行中的任务时整块隐藏 */
  setTotal(state: TotalProgressState): void {
    if (!this.#total) return;
    this.#total.hidden = !state.active;
    if (!state.active) return;

    const percent = state.total > 0 ? Math.min(100, (state.loaded / state.total) * 100) : 0;
    if (this.#totalBar) {
      this.#totalBar.style.width = `${percent}%`;
      this.#totalBar.style.background = progressGradient(percent);
    }
    if (this.#totalLoaded) {
      const size = state.total > 0 ? `${formatBytes(state.loaded)} / ${formatBytes(state.total)}` : formatBytes(state.loaded);
      this.#totalLoaded.textContent = state.sourceLabel ? `${state.sourceLabel} · ${size}` : size;
    }
    if (this.#totalSpeed) this.#totalSpeed.textContent = state.speedLabel;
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
