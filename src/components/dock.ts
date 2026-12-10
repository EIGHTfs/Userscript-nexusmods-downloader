import { eventName, tag } from '../core/brand';

/**
 * `<nmp-dock>`：悬浮球 + 面板容器。
 *
 * 只负责「开合状态」，不碰任何业务数据 —— 面板内容由外层塞进 slot，
 * 点击只派发事件、改自己的 `open` 属性。这样它既能被这个脚本用，
 * 换个壳也能直接用，不需要了解下载逻辑。
 *
 * 状态放在**属性**上而不是私有字段：`open` 需要能被外部脚本和 CSS 看到
 * （`:host([open])` 直接控制样式），也便于刷新后由外层恢复。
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
      font: 13px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
      /* 宿主页面主题穿透 shadow 边界，跟随站点色；拿不到就用默认值 */
      color: var(--nmd-text, #e8e6e3);
    }
    /* 组件内部给 :host 设了 display 的话，必须补这条，否则 hidden 属性会失效 */
    :host([hidden]) { display: none; }

    #fab {
      width: 48px;
      height: 48px;
      border-radius: 50%;
      border: 1px solid var(--nmd-border, #3a3a42);
      background: var(--nmd-surface, #1b1b20);
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
      transition: transform 0.15s ease, background 0.15s ease;
    }
    #fab:hover { transform: translateY(-1px); }
    #fab:focus-visible { outline: 2px solid var(--nmd-accent, #da8e35); outline-offset: 2px; }
    #fab span {
      width: 18px;
      height: 18px;
      border-radius: 4px;
      background: var(--nmd-accent, #da8e35);
    }

    #panel {
      position: absolute;
      right: 0;
      bottom: 60px;
      width: var(--nmd-panel-width, 360px);
      max-height: var(--nmd-panel-max-height, 70vh);
      overflow: auto;
      border-radius: 12px;
      border: 1px solid var(--nmd-border, #3a3a42);
      background: var(--nmd-surface, #1b1b20);
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5);
    }
  </style>
  <button id="fab" part="fab" type="button" aria-expanded="false" aria-controls="panel" aria-label="打开下载面板">
    <span aria-hidden="true"></span>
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
