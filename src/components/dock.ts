import { eventName, tag } from '../core/brand';
import { progressColor } from '../core/format';
import { clampToViewport, createDraggablePanel, type DraggablePanelHandle, type PanelForm, type Point } from '../ui/draggable-panel';
import { ref } from '../ui/tokens';

/**
 * 悬浮球 + 面板容器（自定义元素，标签名由 tag() 生成）。
 *
 * 两种形态：
 *   - 空闲：一个下载图标，点击开合面板
 *   - 有任务：变成环形进度 + 中心百分比，球下方显示总速度
 *
 * 拖动与位置记忆交给 `ui/draggable-panel`：那套逻辑与具体浮层无关，
 * 这里只提供尺寸与夹取规则（面板相对球向左/右长，有效区域和球不一样大）。
 *
 * 面板朝视口中心展开：靠右向左长、靠下向上长。写死方向必然有一半位置放不下。
 */

const DOCK_TEMPLATE = document.createElement('template');
DOCK_TEMPLATE.innerHTML = `
  <style>
    :host {
      position: fixed;
      right: 24px;
      bottom: 24px;
      z-index: 2147483000;
      font: ${ref('font-body')};
      color: ${ref('text')};
      /* 拖动时不要选中页面文字，也不要让浏览器把手势吃掉 */
      user-select: none;
      touch-action: none;
    }
    :host([hidden]) { display: none; }
    [hidden] { display: none !important; }
    :host(.is-dragging) { cursor: grabbing; }

    #fab {
      position: relative;
      width: ${ref('fab-size')};
      height: ${ref('fab-size')};
      padding: 0;
      border-radius: 50%;
      border: 1px solid ${ref('border-strong')};
      background: linear-gradient(150deg, ${ref('bg-raised')}, ${ref('bg-panel')} 70%);
      box-shadow: ${ref('shadow-fab')};
      cursor: grab;
      display: flex;
      align-items: center;
      justify-content: center;
      transition: transform 0.18s ease, box-shadow 0.18s ease, border-color 0.18s ease;
    }
    #fab:hover {
      transform: translateY(-2px);
      box-shadow: ${ref('shadow-fab-hover')};
      border-color: ${ref('accent')};
    }
    #fab:active { cursor: grabbing; transform: translateY(0); }
    #fab:focus-visible { outline: 2px solid ${ref('accent')}; outline-offset: 3px; }

    .glyph {
      width: 20px;
      height: 20px;
      color: ${ref('accent')};
      transition: color 0.18s ease, transform 0.18s ease;
    }
    #fab:hover .glyph { color: ${ref('accent-hover')}; }
    :host([open]) #fab { border-color: ${ref('accent')}; }
    :host([open]) .glyph { color: ${ref('accent-hover')}; transform: scale(0.86); }

    /* —— 下载态：环形进度 —— */
    .ring {
      position: absolute;
      inset: 2px;
      width: calc(100% - 4px);
      height: calc(100% - 4px);
      transform: rotate(-90deg);
      pointer-events: none;
    }
    .ring-track { stroke: ${ref('bg-raised')}; }
    .ring-bar {
      stroke: ${ref('accent')};
      stroke-dasharray: 100.5;
      stroke-dashoffset: 100.5;
      transition: stroke-dashoffset 0.35s ease;
      stroke-linecap: round;
    }
    /*
     * 下载中只在球中央显示速度。
     *
     * 百分比不再用文字表达：环形弧长本身就能看出大概进度，
     * 两行字挤在 64px 的球里反而都看不清。百分比仍写进 aria-label，读屏能听到。
     */
    .speed {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      white-space: nowrap;
      font-size: ${ref('font-size-sm')};
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      color: ${ref('accent-hover')};
      pointer-events: none;
    }
    .speed[hidden] { display: none; }

    /* —— 面板 —— */
    #panel {
      /*
       * 相对 dock 定位（不是 fixed）。
       *
       * 用 fixed 会踩一个坑：dock 拖动时带 transform，它立刻成为 fixed 元素的 containing block，
       * 面板的 left/top 会从「视口坐标」被当成「相对 dock 坐标」→ 拖起来的瞬间位置突变。
       * 改成 absolute 后，面板天然跟着 dock 走，拖动过程不需要任何额外换算。
       */
      position: absolute;
      /* 宽度取「设计宽度」与「视口减边距」的较小值：
         固定 440px 在窄屏（如 420px）上会直接溢出左边界 */
      width: min(${ref('panel-width')}, calc(100vw - 24px));
      /* 让 max-height 把边框算进去，否则实际高度会比上限多出 2px 顶出屏幕 */
      box-sizing: border-box;
      /* 上限 = 可见高度 −（球高 + 球与面板间距 + 底部边距）。
         面板贴着球向上长，这三段都要扣掉，否则顶部会顶出屏幕；
         同时这个上限要大于「固定区 + 保底两行」，列表才不会被压没。 */
      max-height: calc(100vh - ${ref('fab-size')} - 36px);
      max-height: calc(100dvh - ${ref('fab-size')} - 36px);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      border-radius: ${ref('radius-lg')};
      border: 1px solid ${ref('border-strong')};
      background: ${ref('bg-panel')};
      box-shadow: ${ref('shadow-panel')};
      /* 弹出用 transform + opacity：只走合成层，不触发整页重排 */
      opacity: 0;
      transform: translate3d(0, 6px, 0) scale(0.985);
      transform-origin: bottom right;
      transition: opacity 160ms ease, transform 160ms ease;
    }
    :host([open]) #panel {
      opacity: 1;
      transform: translate3d(0, 0, 0) scale(1);
    }
    /* 拖动中必须关掉过渡：面板每帧都要跟着球走，
       若还走 160ms 过渡就会一直落后于手，看起来像「鬼畜乱飘」 */
    :host(.is-dragging) #panel {
      transition: none;
    }
    #panel[hidden] { display: none; }

    /* 展开方向：由 draggable-panel 按「球相对视口中心」写入 data-open-dir，
       面板永远朝中心长，从任何位置展开都放得下 */

    #panel::-webkit-scrollbar { width: 8px; }
    #panel::-webkit-scrollbar-thumb { background: ${ref('border-strong')}; border-radius: 4px; }
    #panel::-webkit-scrollbar-track { background: transparent; }
  </style>
  <button id="fab" part="fab" type="button" data-drag-handle="self" aria-expanded="false" aria-controls="panel" aria-label="打开下载面板">
    <svg class="glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
    <svg class="ring" viewBox="0 0 36 36" aria-hidden="true" hidden>
      <circle class="ring-track" cx="18" cy="18" r="16" fill="none" stroke-width="2.5" />
      <circle class="ring-bar" cx="18" cy="18" r="16" fill="none" stroke-width="2.5" />
    </svg>
    <span class="speed" part="speed" hidden></span>
  </button>
  <div id="panel" part="panel" role="region" aria-label="下载面板" hidden>
    <slot></slot>
  </div>
`;

/** 环形进度周长：2π × r(16) ≈ 100.53 */
const RING_CIRCUMFERENCE = 100.5;
/** 面板宽高在未渲染时的兜底值，只用于夹取计算 */
const FALLBACK_PANEL_WIDTH = 440;
const FALLBACK_PANEL_HEIGHT = 320;

export class DockElement extends HTMLElement {
  static readonly observedAttributes = ['open', 'mode', 'percent', 'speed'];

  #fab: HTMLButtonElement | null = null;
  #panel: HTMLElement | null = null;
  #glyph: SVGElement | null = null;
  #ring: SVGElement | null = null;
  #ringBar: SVGElement | null = null;
  #speedText: HTMLElement | null = null;
  #lastNotified: boolean | null = null;
  #dragger: DraggablePanelHandle | null = null;
  /** 当前位置（锚点 = 收起态球的位置）；由外部恢复或拖动更新 */
  #currentPos: Point | null = null;

  /**
   * 面板定位：贴着球展开，同时整体夹在视口内。
   *
   * 不用 CSS 相对球定位（right: 0 那套）：窄屏上面板几乎和视口一样宽，
   * 球稍偏左就会把面板推出屏幕左边（实测 420px 视口下溢出 15px）。
   * 这里先按球算一个理想位置，再整体夹回视口。
   */
  #placePanel(): void {
    const shell = this.#panel;
    const fab = this.#fab;
    if (!shell || !fab || shell.hidden) return;

    // dock 此刻没有 transform（只在松手/开合/窗口变化时调用），rect 就是真实位置
    const dockRect = this.getBoundingClientRect();
    const fabRect = fab.getBoundingClientRect();
    const width = shell.offsetWidth;
    const height = shell.offsetHeight;
    const margin = 12;
    const gap = 12;

    // 先在「视口坐标」里算出面板该在哪
    const idealLeft = fabRect.right - width;
    const viewLeft = Math.min(Math.max(margin, idealLeft), Math.max(margin, window.innerWidth - width - margin));

    const openDown = fabRect.top < window.innerHeight / 2;
    const idealTop = openDown ? fabRect.bottom + gap : fabRect.top - gap - height;
    const viewTop = Math.min(Math.max(margin, idealTop), Math.max(margin, window.innerHeight - height - margin));

    // 面板是 relative-to-dock 的绝对定位：换算成相对坐标
    shell.style.left = `${Math.round(viewLeft - dockRect.left)}px`;
    shell.style.top = `${Math.round(viewTop - dockRect.top)}px`;
    shell.dataset.openDir = openDown ? 'down' : 'up';
  }

  /** 视口变化（含横竖屏切换）时重算面板位置 */
  #handleResize = (): void => {
    this.#placePanel();
  };

  /** 当前是拖动后的点击尾巴就忽略：拖动松手时浏览器会补发一次 click */
  #lastDragEndAt = 0;

  /**
   * 松手后重算面板位置。
   *
   * 拖动期间**不要**给面板额外设 transform：dock 拖动时带 transform，
   * 它本身就成了 fixed 面板的 containing block，面板会自动跟着走；
   * 再叠一份 transform 会让位移翻倍（表现为「鬼畜乱飘」）。
   */
  #handleDragEnd = (): void => {
    this.#lastDragEndAt = Date.now();
    // 跟随期间可能残留过 transform，这里清掉，交给 #placePanel 精确落位
    if (this.#panel) this.#panel.style.transform = '';
    this.#placePanel();
  };

  /**
   * 点面板外面收起。
   *
   * 面板占屏面积不小，没有这个交互时用户要专门去点球才能关。
   * 用捕获阶段监听：页面自己的点击处理可能 stopPropagation，冒泡阶段会收不到。
   */
  #handleOutsidePointerDown = (event: PointerEvent): void => {
    if (!this.isOpen) return;
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    // 点在浮层内部（含球、面板）时不做处理：球自己会 toggle，面板内部要能正常操作
    if (path.includes(this)) return;
    this.close();
  };

  #handleClick = (): void => {
    if (Date.now() - this.#lastDragEndAt < 300) return;
    this.toggle();
  };

  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.append(DOCK_TEMPLATE.content.cloneNode(true));
    this.#fab = root.querySelector('button');
    this.#panel = root.querySelector('#panel') as HTMLElement | null;
    this.#glyph = root.querySelector('.glyph') as SVGElement | null;
    this.#ring = root.querySelector('.ring') as SVGElement | null;
    this.#ringBar = root.querySelector('.ring-bar') as SVGElement | null;
    this.#speedText = root.querySelector('.speed') as HTMLElement | null;
  }

  connectedCallback(): void {
    this.#fab?.addEventListener('click', this.#handleClick);
    // 球与面板空白区都能拖；面板内的按钮/列表/输入框由 noDragSelector 排除
    this.#dragger = createDraggablePanel({
      root: this,
      // 球任意方向都拖；面板里装着可滚动列表，只认水平手势，垂直手势留给列表滚动
      handles: [
        this.#fab ? { element: this.#fab, axis: 'free' as const } : null,
        this.#panel ? { element: this.#panel, axis: 'horizontal' as const } : null,
      ],
      sizeOf: (form) => this.#boxOf(form),
      form: () => (this.isOpen ? 'expanded' : 'collapsed'),
      readPosition: () => this.#currentPos,
      writePosition: (pos) => {
        this.#currentPos = pos;
        this.dispatchEvent(new CustomEvent<Point>(eventName('dock-move'), { bubbles: true, composed: true, detail: pos }));
      },
      clamp: (pos) => this.#clamp(pos),
      onDragEnd: () => this.#handleDragEnd(),
    });
    this.#dragger.restore();
    // 捕获阶段：页面自己的点击处理可能 stopPropagation
    document.addEventListener('pointerdown', this.#handleOutsidePointerDown, true);
    window.addEventListener('resize', this.#handleResize);
    this.#sync();
  }

  disconnectedCallback(): void {
    this.#fab?.removeEventListener('click', this.#handleClick);
    document.removeEventListener('pointerdown', this.#handleOutsidePointerDown, true);
    window.removeEventListener('resize', this.#handleResize);
    this.#dragger?.dispose();
    this.#dragger = null;
  }

  attributeChangedCallback(): void {
    this.#sync();
  }

  get isOpen(): boolean {
    return this.hasAttribute('open');
  }

  set isOpen(next: boolean) {
    // boolean 属性用「存在即真」表达，绝不写 open="false"
    this.toggleAttribute('open', Boolean(next));
  }

  open(): void {
    this.isOpen = true;
  }

  close(): void {
    this.isOpen = false;
  }

  toggle(): void {
    this.isOpen = !this.isOpen;
  }

  /**
   * 下载态：一次给齐「有没有任务、总进度、总速度」。
   * 传 active=false 就回到空闲图标，不用逐个字段清空。
   */
  setDownloadState(state: { active: boolean; percent?: number; speedLabel?: string }): void {
    this.setAttribute('mode', state.active ? 'downloading' : 'idle');
    this.setAttribute('percent', String(Math.max(0, Math.min(100, Math.round(state.percent ?? 0)))));
    this.setAttribute('speed', state.active ? (state.speedLabel ?? '') : '');
  }

  /** 恢复到指定位置（外部读库后调用）；越界会被夹回来 */
  setPosition(left: number, top: number): void {
    this.#currentPos = { left, top };
    this.#dragger?.restore();
  }

  /** 回到默认的右下角（清除内联定位，交给 CSS） */
  resetPosition(): void {
    this.#currentPos = null;
    this.style.left = '';
    this.style.top = '';
    this.style.right = '';
    this.style.bottom = '';
    this.#dragger?.restore();
  }

  /** 某个形态下的有效盒子（用于夹取） */
  #boxOf(form: PanelForm): { width: number; height: number } {
    const fabSize = this.#fab?.offsetWidth || 64;
    if (form === 'collapsed') return { width: fabSize, height: fabSize };
    return {
      width: this.#panel?.offsetWidth || FALLBACK_PANEL_WIDTH,
      height: this.#panel?.offsetHeight || FALLBACK_PANEL_HEIGHT,
    };
  }

  /**
   * 夹取规则：只夹球本身。
   *
   * 不要按「展开时扣掉面板宽度」来夹 —— 那样球会被锁在屏幕右半边，
   * 表现为「展开后往左拖不动」。面板是朝视口中心展开的（见 draggable-panel 的
   * computeOpenDirection），球在左边时面板朝右长，本来就不会溢出。
   */
  #clamp(pos: Point): Point {
    return clampToViewport(pos, this.#boxOf('collapsed'));
  }

  #sync(): void {
    const isOpen = this.isOpen;
    const downloading = this.getAttribute('mode') === 'downloading';
    const percent = Math.max(0, Math.min(100, Number.parseInt(this.getAttribute('percent') ?? '0', 10) || 0));
    const speedLabel = this.getAttribute('speed') ?? '';

    if (this.#panel) this.#panel.hidden = !isOpen;
    if (this.#fab) this.#fab.setAttribute('aria-expanded', String(isOpen));

    // 空闲显示图标，下载中显示环 + 中央速度：三者互斥，只留一个可见
    if (this.#glyph) this.#glyph.toggleAttribute('hidden', downloading);
    if (this.#ring) this.#ring.toggleAttribute('hidden', !downloading);
    if (this.#speedText) {
      this.#speedText.hidden = !downloading || !speedLabel;
      this.#speedText.textContent = speedLabel;
    }
    if (this.#ringBar) {
      this.#ringBar.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - percent / 100));
      // 与面板进度条共用色相：0% 红 → 100% 绿，余光扫一眼就知道大概进度
      this.#ringBar.style.stroke = progressColor(percent);
    }
    if (this.#fab) {
      this.#fab.setAttribute(
        'aria-label',
        downloading ? `下载中 ${percent}%${speedLabel ? `，速度 ${speedLabel}` : ''}，点击查看详情` : '打开下载面板',
      );
    }

    // 只在真的变化时通知外层：初始挂载与重复插入都会走这里，不该反复打扰消费者
    if (this.#lastNotified === isOpen) return;
    this.#lastNotified = isOpen;
    // 开合后有效盒子变了（球 ↔ 面板），重新定位一次并按新形态判断展开方向
    this.#dragger?.placeForForm(isOpen ? 'expanded' : 'collapsed');
    // 面板位置由 JS 算（贴球 + 夹回视口），开合与视口变化时都要重算
    this.#placePanel();
    this.dispatchEvent(
      new CustomEvent(eventName('dock-toggle'), {
        bubbles: true,
        // composed 必须为真，事件才出得了 shadow 边界
        composed: true,
        detail: { open: isOpen },
      }),
    );
  }
}

if (!customElements.get(tag('dock'))) {
  customElements.define(tag('dock'), DockElement);
}
