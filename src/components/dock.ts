import { eventName, tag } from '../core/brand';
import { ref } from '../ui/tokens';

/**
 * 悬浮球 + 面板容器（自定义元素，标签名由 tag() 生成，注释里不写死具体名字）。
 *
 * 只负责「开合状态」，不碰任何业务数据 —— 面板内容由外层塞进 slot，
 * 点击只派发事件、改自己的 `open` 属性。这样它既能被这个脚本用，
 * 换个壳也能直接用，不需要了解下载逻辑。
 *
 * 状态放在**属性**上而不是私有字段：`open` 需要能被外部脚本和 CSS 看到
 * （`:host([open])` 直接控制样式），也便于刷新后由外层恢复。
 *
 * 颜色尺寸全部走设计令牌，外部覆盖 :root 上的同名 CSS 变量即可换主题。
 */

/** 结构一次性建好，之后只改属性，不重建 shadow 树（重建会把焦点丢掉） */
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
    }
    /* 组件内部给 :host 设了 display 的话，必须补这条，否则 hidden 属性会失效 */
    :host([hidden]) { display: none; }
    /* 同上，作用于 shadow 内部元素：给了 display 的都得靠这条恢复 hidden 语义 */
    [hidden] { display: none !important; }

    #fab {
      width: ${ref('fab-size')};
      height: ${ref('fab-size')};
      padding: 0;
      border-radius: 50%;
      border: 1px solid ${ref('border-strong')};
      background: linear-gradient(150deg, ${ref('bg-raised')}, ${ref('bg-panel')} 70%);
      box-shadow: ${ref('shadow-fab')};
      cursor: pointer;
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
    #fab:active { transform: translateY(0); }
    #fab:focus-visible {
      outline: 2px solid ${ref('accent')};
      outline-offset: 3px;
    }

    /* 图标用内联 svg：跨 shadow 引用不了外部 sprite，内联还能跟 currentColor 走 */
    .glyph {
      width: 20px;
      height: 20px;
      color: ${ref('accent')};
      transition: color 0.18s ease, transform 0.18s ease;
    }
    #fab:hover .glyph { color: ${ref('accent-hover')}; }
    :host([open]) #fab { border-color: ${ref('accent')}; }
    /* 打开时图标收小一点，配合球体高亮表达「已展开」 */
    :host([open]) .glyph { color: ${ref('accent-hover')}; transform: scale(0.86); }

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
      /* 面板自己淡入一下，避免「啪」地出现；keyframes 名在 shadow 内是局部的，不会和页面撞 */
      animation: panel-in 0.14s ease-out;
    }
    #panel[hidden] { display: none; }
    @keyframes panel-in {
      from { opacity: 0; transform: translateY(6px); }
      to { opacity: 1; transform: translateY(0); }
    }

    /* shadow 内的滚动条也得自己管，否则在深色页面上是一条扎眼的白条 */
    #panel::-webkit-scrollbar { width: 8px; }
    #panel::-webkit-scrollbar-thumb {
      background: ${ref('border-strong')};
      border-radius: 4px;
    }
    #panel::-webkit-scrollbar-track { background: transparent; }

    :host([open]) #panel { display: flex; }
  </style>
  <button id="fab" part="fab" type="button" aria-expanded="false" aria-controls="panel" aria-label="打开下载面板">
    <svg class="glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  </button>
  <div id="panel" part="panel" role="region" aria-label="下载面板" hidden>
    <slot></slot>
  </div>
`;

export class DockElement extends HTMLElement {
  /** 只观察会改变外观与可访问性的属性；观察一切等于每次改动都白跑一次回调 */
  static readonly observedAttributes = ['open'];

  #fab: HTMLButtonElement | null = null;
  #panel: HTMLElement | null = null;
  #lastNotified: boolean | null = null;

  /** 箭头函数字段：引用稳定，重复挂载时 addEventListener 不会叠加 */
  #handleFabClick = (): void => {
    this.toggle();
  };

  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.append(DOCK_TEMPLATE.content.cloneNode(true));
    this.#fab = root.querySelector('button');
    this.#panel = root.querySelector('#panel');
  }

  /**
   * 可能被调用多次：SPA 换页会把元素摘下再插回。
   * 这里只做幂等的事（同一引用重复 add 会被平台去重），状态由 #sync 重算。
   */
  connectedCallback(): void {
    this.#fab?.addEventListener('click', this.#handleFabClick);
    this.#sync();
  }

  /** 移除时必须摘干净，否则换页后旧元素的监听器会一直指着已脱离文档的节点 */
  disconnectedCallback(): void {
    this.#fab?.removeEventListener('click', this.#handleFabClick);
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

  #sync(): void {
    const isOpen = this.isOpen;
    if (this.#panel) this.#panel.hidden = !isOpen;
    if (this.#fab) this.#fab.setAttribute('aria-expanded', String(isOpen));

    // 只在真的变化时通知外层：初始挂载与重复插入都会走这里，不该反复打扰消费者
    if (this.#lastNotified === isOpen) return;
    this.#lastNotified = isOpen;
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
