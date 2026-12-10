import { eventName, tag } from '../core/brand';
import { ref } from '../ui/tokens';

/**
 * 悬浮球 + 面板容器（自定义元素，标签名由 tag() 生成，注释里不写死具体名字）。
 *
 * 两种形态：
 *   - 空闲：一个下载图标，点击开合面板
 *   - 有任务：变成环形进度 + 中心百分比，球下方显示总速度（迅雷那种一眼看得见进度的样子）
 *
 * 还能整颗拖到任意位置：按下后移动超过阈值才算拖动，否则仍算一次点击。
 * 没有这个阈值，手一抖就会把「想开面板」变成「把球拖偏」。
 *
 * 状态一律走属性（open / mode / percent / speed），组件自己不做业务判断；
 * 位置由外层保存与恢复，组件只管拖、并派发 dock-move 事件。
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
      /* 周长 2πr，r=16 时约 100.5；用 dasharray/dashoffset 表现进度 */
      stroke-dasharray: 100.5;
      stroke-dashoffset: 100.5;
      transition: stroke-dashoffset 0.35s ease;
      stroke-linecap: round;
    }
    .pct {
      position: relative;
      font-size: ${ref('font-size-xs')};
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      color: ${ref('text')};
      pointer-events: none;
    }

    /* 速度挂在小球下方：球内塞不下又不想挤掉百分比 */
    .speed {
      position: absolute;
      left: 50%;
      top: calc(100% + 4px);
      transform: translateX(-50%);
      padding: 1px 6px;
      border-radius: 999px;
      white-space: nowrap;
      font-size: ${ref('font-size-xs')};
      font-variant-numeric: tabular-nums;
      color: ${ref('accent-hover')};
      background: ${ref('bg-panel')};
      border: 1px solid ${ref('border')};
      pointer-events: none;
    }

    #panel {
      position: absolute;
      right: 0;
      bottom: calc(${ref('fab-size')} + 12px);
      width: ${ref('panel-width')};
      max-height: ${ref('panel-max-height')};
      display: flex;
      flex-direction: column;
      overflow: hidden;
      border-radius: ${ref('radius-lg')};
      border: 1px solid ${ref('border-strong')};
      background: ${ref('bg-panel')};
      box-shadow: ${ref('shadow-panel')};
      animation: panel-in 0.14s ease-out;
    }
    #panel[hidden] { display: none; }
    @keyframes panel-in {
      from { opacity: 0; transform: translateY(6px); }
      to { opacity: 1; transform: translateY(0); }
    }

    #panel::-webkit-scrollbar { width: 8px; }
    #panel::-webkit-scrollbar-thumb { background: ${ref('border-strong')}; border-radius: 4px; }
    #panel::-webkit-scrollbar-track { background: transparent; }
  </style>
  <button id="fab" part="fab" type="button" aria-expanded="false" aria-controls="panel" aria-label="打开下载面板">
    <svg class="glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
    <svg class="ring" viewBox="0 0 36 36" aria-hidden="true" hidden>
      <circle class="ring-track" cx="18" cy="18" r="16" fill="none" stroke-width="2.5" />
      <circle class="ring-bar" cx="18" cy="18" r="16" fill="none" stroke-width="2.5" />
    </svg>
    <span class="pct" hidden></span>
  </button>
  <span class="speed" part="speed" hidden></span>
  <div id="panel" part="panel" role="region" aria-label="下载面板" hidden>
    <slot></slot>
  </div>
`;

/** 判定「这是拖动而不是点击」的位移阈值（像素）：低于它算手抖 */
const DRAG_THRESHOLD_PX = 4;
/** 环形进度周长：2π × r(16) ≈ 100.53 */
const RING_CIRCUMFERENCE = 100.5;

interface DragState {
  active: boolean;
  moved: boolean;
  pointerId: number;
  startX: number;
  startY: number;
  originLeft: number;
  originTop: number;
}

export class DockElement extends HTMLElement {
  static readonly observedAttributes = ['open', 'mode', 'percent', 'speed'];

  #fab: HTMLButtonElement | null = null;
  #panel: HTMLElement | null = null;
  #glyph: SVGElement | null = null;
  #ring: SVGElement | null = null;
  #ringBar: SVGElement | null = null;
  #percentText: HTMLElement | null = null;
  #speedText: HTMLElement | null = null;
  #lastNotified: boolean | null = null;
  #suppressClick = false;

  #drag: DragState = {
    active: false,
    moved: false,
    pointerId: 0,
    startX: 0,
    startY: 0,
    originLeft: 0,
    originTop: 0,
  };

  #handleClick = (): void => {
    // 拖动结束时浏览器还会补一次 click，这里吞掉，避免「拖完顺便把面板开关了」
    if (this.#suppressClick) {
      this.#suppressClick = false;
      return;
    }
    this.toggle();
  };

  #handlePointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    // composedPath 的第一个元素是事件真正发生的位置（穿透 shadow 边界），
    // 直接用 event.target 会被 retarget 成 host，分不清按的是球还是面板空白区
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    const target = (path[0] ?? event.target) as HTMLElement | null;
    // 表单控件与需要滚动的列表不参与拖动；
    // 面板内的按钮不拖（否则按不住），但悬浮球本身仍是按钮——它必须能拖
    if (target?.closest?.('input, select, textarea, a, .list')) return;
    if (target?.closest?.('button') && !target.closest('#fab')) return;

    const rect = this.getBoundingClientRect();
    this.#drag = {
      active: true,
      moved: false,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originLeft: rect.left,
      originTop: rect.top,
    };
    // 拖的是整个悬浮球容器（含面板），所以捕获设在 host 上
    this.setPointerCapture?.(event.pointerId);
  };

  /**
   * 视口尺寸变化后把悬浮球夹回屏幕内。
   *
   * 横屏拖到右侧、切回竖屏时右侧坐标会超出屏幕，球就跑到看不见的地方——
   * 用户视角就是「悬浮球不见了」。只有拖动过（有 left/top）才需要处理。
   */
  #handleViewportChange = (): void => {
    if (!this.style.left || !this.style.top) return;
    const left = Number.parseFloat(this.style.left) || 0;
    const top = Number.parseFloat(this.style.top) || 0;
    this.setPosition(left, top);
  };

  #handlePointerMove = (event: PointerEvent): void => {
    if (!this.#drag.active || event.pointerId !== this.#drag.pointerId) return;
    const deltaX = event.clientX - this.#drag.startX;
    const deltaY = event.clientY - this.#drag.startY;
    if (!this.#drag.moved && Math.abs(deltaX) + Math.abs(deltaY) < DRAG_THRESHOLD_PX) return;
    this.#drag.moved = true;
    this.setPosition(this.#drag.originLeft + deltaX, this.#drag.originTop + deltaY);
  };

  #handlePointerUp = (event: PointerEvent): void => {
    if (!this.#drag.active || event.pointerId !== this.#drag.pointerId) return;
    const moved = this.#drag.moved;
    this.#drag.active = false;
    this.releasePointerCapture?.(event.pointerId);
    if (!moved) return;

    this.#suppressClick = true;
    const rect = this.getBoundingClientRect();
    this.dispatchEvent(
      new CustomEvent(eventName('dock-move'), {
        bubbles: true,
        composed: true,
        detail: { left: Math.round(rect.left), top: Math.round(rect.top) },
      }),
    );
  };

  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.append(DOCK_TEMPLATE.content.cloneNode(true));
    this.#fab = root.querySelector('button');
    this.#panel = root.querySelector('#panel');
    this.#glyph = root.querySelector('.glyph');
    this.#ring = root.querySelector('.ring');
    this.#ringBar = root.querySelector('.ring-bar');
    this.#percentText = root.querySelector('.pct');
    this.#speedText = root.querySelector('.speed');
  }

  connectedCallback(): void {
    this.#fab?.addEventListener('click', this.#handleClick);
    // pointerdown 也挂在 host 上：统一用 composedPath 判别按在哪里
    this.addEventListener('pointerdown', this.#handlePointerDown as EventListener);
    this.addEventListener('pointermove', this.#handlePointerMove as EventListener);
    this.addEventListener('pointerup', this.#handlePointerUp as EventListener);
    this.addEventListener('pointercancel', this.#handlePointerUp as EventListener);
    window.addEventListener('resize', this.#handleViewportChange);
    window.addEventListener('orientationchange', this.#handleViewportChange);
    this.#sync();
  }

  disconnectedCallback(): void {
    this.#fab?.removeEventListener('click', this.#handleClick);
    this.removeEventListener('pointerdown', this.#handlePointerDown as EventListener);
    this.removeEventListener('pointermove', this.#handlePointerMove as EventListener);
    this.removeEventListener('pointerup', this.#handlePointerUp as EventListener);
    this.removeEventListener('pointercancel', this.#handlePointerUp as EventListener);
    window.removeEventListener('resize', this.#handleViewportChange);
    window.removeEventListener('orientationchange', this.#handleViewportChange);
  }

  attributeChangedCallback(): void {
    this.#sync();
  }

  get isOpen(): boolean {
    return this.hasAttribute('open');
  }

  set isOpen(next: boolean) {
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

  /** 拖到指定位置；连同上方的面板一起夹在屏幕内，避免面板溢出左/上边界 */
  setPosition(left: number, top: number): void {
    const fabSize = this.#fab?.offsetWidth || 48;
    // 面板是「右边缘对齐球」向左侧展开的：球太靠左时面板会溢出屏幕左边
    const panelWidth = this.#panel && !this.#panel.hidden ? this.#panel.offsetWidth || 0 : 0;
    const minLeft = Math.max(0, panelWidth - fabSize);
    const maxLeft = Math.max(minLeft, window.innerWidth - fabSize);
    const maxTop = Math.max(0, window.innerHeight - fabSize);

    const clampedLeft = Math.min(maxLeft, Math.max(minLeft, Math.round(left)));
    const clampedTop = Math.min(maxTop, Math.max(0, Math.round(top)));
    this.style.left = `${clampedLeft}px`;
    this.style.top = `${clampedTop}px`;
    this.style.right = 'auto';
    this.style.bottom = 'auto';
  }

  /** 回到默认的右下角 */
  resetPosition(): void {
    this.style.left = '';
    this.style.top = '';
    this.style.right = '';
    this.style.bottom = '';
  }

  #sync(): void {
    const isOpen = this.isOpen;
    const downloading = this.getAttribute('mode') === 'downloading';
    const percent = Math.max(0, Math.min(100, Number.parseInt(this.getAttribute('percent') ?? '0', 10) || 0));
    const speedLabel = this.getAttribute('speed') ?? '';

    if (this.#panel) this.#panel.hidden = !isOpen;
    if (this.#fab) this.#fab.setAttribute('aria-expanded', String(isOpen));

    // 空闲显示图标，下载中显示环 + 百分比：三个元素互斥，只留一个可见
    // 图标/进度环是 SVG 元素：SVG 不认 HTML 的 hidden 属性语义，但仍是普通属性，
    // 配合上面的 [hidden] 规则即可；不要用 .hidden 属性赋值（SVGElement 上根本没有这个属性）
    if (this.#glyph) this.#glyph.toggleAttribute('hidden', downloading);
    if (this.#ring) this.#ring.toggleAttribute('hidden', !downloading);
    if (this.#percentText) {
      this.#percentText.hidden = !downloading;
      this.#percentText.textContent = `${percent}%`;
    }
    if (this.#speedText) {
      this.#speedText.hidden = !downloading || !speedLabel;
      this.#speedText.textContent = speedLabel;
    }
    if (this.#ringBar) {
      this.#ringBar.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - percent / 100));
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
    // 面板开合后宽度变了，重新夹一次位置，避免展开时溢出屏幕左边界
    this.#handleViewportChange();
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
