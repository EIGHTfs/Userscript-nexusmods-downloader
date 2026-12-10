import { eventName, tag } from '../core/brand';
import { ref } from '../ui/tokens';
import { type Settings } from '../core/settings';

/**
 * 设置面板（自定义元素，标签名由 tag() 生成）。
 *
 * 表单用原生 input 而不是自造控件：原生元素自带键盘操作、输入法、无障碍语义，
 * 自己重做一个「好看的输入框」通常只会丢掉这些。
 *
 * 组件只做两件事：填值、把值抛出去。写存储、探测 aria2 连通性都在外层，
 * 这样它不依赖 GM_* 也能在预览页里单独看效果。
 */

const SETTINGS_TEMPLATE = document.createElement('template');
SETTINGS_TEMPLATE.innerHTML = `
  <style>
    :host {
      display: flex;
      flex-direction: column;
      gap: ${ref('gap')};
      padding: ${ref('pad')};
      font: ${ref('font-body')};
      color: ${ref('text')};
      background: ${ref('bg-panel')};
    }
    :host([hidden]) { display: none; }
    [hidden] { display: none !important; }

    .head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: ${ref('gap')};
    }
    .title { font-size: ${ref('font-size-sm')}; color: ${ref('text')}; font-weight: 600; }

    label { display: grid; gap: 4px; font-size: ${ref('font-size-sm')}; color: ${ref('text-muted')}; }
    input {
      padding: 6px 8px;
      border-radius: ${ref('radius-sm')};
      border: 1px solid ${ref('border-strong')};
      background: ${ref('bg-raised')};
      color: ${ref('text')};
      font: inherit;
      font-size: ${ref('font-size-sm')};
    }
    input:focus-visible { outline: 2px solid ${ref('accent')}; outline-offset: 1px; }
    .row { display: grid; grid-template-columns: 1fr 1fr; gap: ${ref('gap')}; }
    .hint { font-size: ${ref('font-size-xs')}; color: ${ref('text-dim')}; }

    .actions { display: flex; gap: ${ref('gap-sm')}; justify-content: flex-end; }
    button {
      padding: 5px 12px;
      border-radius: ${ref('radius-sm')};
      border: 1px solid ${ref('border-strong')};
      background: ${ref('bg-raised')};
      color: ${ref('text')};
      font: inherit;
      font-size: ${ref('font-size-sm')};
      white-space: nowrap;
      cursor: pointer;
    }
    button:hover { background: ${ref('bg-hover')}; border-color: ${ref('accent')}; }
    button:focus-visible { outline: 2px solid ${ref('accent')}; outline-offset: 1px; }
    button.primary {
      color: ${ref('accent-hover')};
      background: ${ref('accent-soft')};
      border-color: ${ref('accent')};
    }
    button.primary:hover { background: ${ref('accent')}; color: ${ref('on-accent')}; }
  </style>
  <div class="head">
    <span class="title">设置</span>
    <button class="close" type="button" title="关闭设置">关闭</button>
  </div>

  <label>
    aria2 RPC 地址
    <input class="aria2-url" type="url" placeholder="http://192.168.1.10:6800/jsonrpc" autocomplete="off" />
  </label>
  <p class="hint">留空则不显示「→ aria2」按钮。局域网地址必须写全，端口一般是 6800。</p>

  <label>
    aria2 Token
    <input class="aria2-token" type="password" placeholder="与 aria2 --rpc-secret 一致，没设就留空" autocomplete="off" />
  </label>

  <div class="row">
    <label>
      单任务连接数
      <input class="connections" type="number" min="1" max="16" step="1" />
    </label>
    <label>
      图片批量上限
      <input class="image-limit" type="number" min="1" max="50" step="1" />
    </label>
  </div>

  <div class="actions">
    <button class="reset" type="button">恢复默认</button>
    <button class="save primary" type="button">保存</button>
  </div>
`;

/** 提交时抛出的值，键与 Settings 对齐，省得外层再翻译一遍 */
export type SettingsDraft = Pick<Settings, 'aria2Url' | 'aria2Token' | 'aria2Connections' | 'imageBatchLimit'>;

export class SettingsElement extends HTMLElement {
  static readonly observedAttributes: string[] = [];

  #url: HTMLInputElement | null = null;
  #token: HTMLInputElement | null = null;
  #connections: HTMLInputElement | null = null;
  #imageLimit: HTMLInputElement | null = null;

  #handleSave = (): void => {
    this.dispatchEvent(
      new CustomEvent<SettingsDraft>(eventName('settings-save'), {
        bubbles: true,
        composed: true,
        detail: this.readDraft(),
      }),
    );
  };

  #handleClose = (): void => {
    this.dispatchEvent(new CustomEvent(eventName('settings-close'), { bubbles: true, composed: true }));
  };

  #handleReset = (): void => {
    this.fill({ aria2Url: '', aria2Token: '', aria2Connections: 8, imageBatchLimit: 20 });
  };

  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.append(SETTINGS_TEMPLATE.content.cloneNode(true));
    this.#url = root.querySelector('.aria2-url');
    this.#token = root.querySelector('.aria2-token');
    this.#connections = root.querySelector('.connections');
    this.#imageLimit = root.querySelector('.image-limit');
  }

  connectedCallback(): void {
    this.shadowRoot?.querySelector('.save')?.addEventListener('click', this.#handleSave);
    this.shadowRoot?.querySelector('.close')?.addEventListener('click', this.#handleClose);
    this.shadowRoot?.querySelector('.reset')?.addEventListener('click', this.#handleReset);
  }

  disconnectedCallback(): void {
    this.shadowRoot?.querySelector('.save')?.removeEventListener('click', this.#handleSave);
    this.shadowRoot?.querySelector('.close')?.removeEventListener('click', this.#handleClose);
    this.shadowRoot?.querySelector('.reset')?.removeEventListener('click', this.#handleReset);
  }

  /** 用现有配置回填表单；值一律转成字符串，number 输入框也吃字符串 */
  fill(values: SettingsDraft): void {
    if (this.#url) this.#url.value = values.aria2Url ?? '';
    if (this.#token) this.#token.value = values.aria2Token ?? '';
    if (this.#connections) this.#connections.value = String(values.aria2Connections ?? '');
    if (this.#imageLimit) this.#imageLimit.value = String(values.imageBatchLimit ?? '');
  }

  /** 读表单；数值字段在这里只做「空则回退默认」，范围夹逼交给外层 normalizeInteger */
  readDraft(): SettingsDraft {
    return {
      aria2Url: (this.#url?.value ?? '').trim(),
      aria2Token: (this.#token?.value ?? '').trim(),
      aria2Connections: Number(this.#connections?.value || 0),
      imageBatchLimit: Number(this.#imageLimit?.value || 0),
    };
  }
}

if (!customElements.get(tag('settings'))) {
  customElements.define(tag('settings'), SettingsElement);
}
