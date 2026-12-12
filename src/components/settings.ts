import { eventName, tag } from '../core/brand';
import { ref } from '../ui/tokens';
import { DEFAULT_SETTINGS, type Settings } from '../core/settings';

/**
 * 设置面板（自定义元素，标签名由 tag() 生成）。
 *
 * 分两组：aria2（外部下载器）与下载（本地行为）。分组用原生 fieldset/legend ——
 * 一是语义化、读屏软件能念出组名，二是不必自己造「组标题」的样式与结构。
 *
 * 表单控件全用原生 input：键盘操作、输入法、自动填充、无障碍语义都现成，
 * 自己重做一个「好看的输入框」通常只会丢掉这些。
 *
 * 组件只做三件事：回填、读值、把动作抛出去（保存 / 关闭 / 测试连接）。
 * 写存储与探测连通性都在外层，这样它不依赖 GM_* 也能在预览页里单独看效果。
 */

const SETTINGS_TEMPLATE = document.createElement('template');
SETTINGS_TEMPLATE.innerHTML = `
  <style>
    :host {
      display: flex;
      flex-direction: column;
      min-height: 0;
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
      padding: 12px ${ref('pad')};
      border-bottom: 1px solid ${ref('border')};
      background: linear-gradient(180deg, ${ref('bg-raised')}, ${ref('bg-panel')});
    }
    .title {
      font-size: ${ref('font-size-sm')};
      font-weight: 600;
      letter-spacing: 0.02em;
    }
    .close {
      padding: 3px 10px;
      border-radius: ${ref('radius-sm')};
      border: 1px solid ${ref('border-strong')};
      background: transparent;
      color: ${ref('text-muted')};
      font: inherit;
      font-size: ${ref('font-size-xs')};
      cursor: pointer;
    }
    .close:hover { color: ${ref('text')}; border-color: ${ref('accent')}; }

    form {
      flex: 1;
      min-height: 0;
      overflow: auto;
      padding: ${ref('pad')};
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    form::-webkit-scrollbar { width: 8px; }
    form::-webkit-scrollbar-thumb { background: ${ref('border-strong')}; border-radius: 999px; }

    /* 分组：贴一条左边线比加边框更轻，也不会和输入框边框打架 */
    fieldset {
      margin: 0;
      padding: 0 0 0 12px;
      border: none;
      border-left: 2px solid ${ref('border')};
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    legend {
      padding: 0 0 0 2px;
      margin-left: -14px;
      font-size: ${ref('font-size-xs')};
      font-weight: 600;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: ${ref('accent')};
    }

    label {
      display: flex;
      flex-direction: column;
      gap: 5px;
      font-size: ${ref('font-size-xs')};
      color: ${ref('text-muted')};
    }
    input {
      width: 100%;
      box-sizing: border-box;
      height: 34px;
      padding: 0 10px;
      border-radius: ${ref('radius-md')};
      border: 1px solid ${ref('border-strong')};
      background: ${ref('bg-base')};
      color: ${ref('text')};
      font: inherit;
      font-size: ${ref('font-size-sm')};
      transition: border-color 0.14s ease, box-shadow 0.14s ease;
    }
    input:hover { border-color: ${ref('text-dim')}; }
    input:focus {
      outline: none;
      border-color: ${ref('accent')};
      box-shadow: 0 0 0 2px ${ref('accent-soft')};
    }
    input::placeholder { color: ${ref('text-dim')}; }

    /* 复选框行：label 默认竖排，这里要横排对齐 */
    label.check {
      flex-direction: row;
      align-items: center;
      gap: 6px;
      cursor: pointer;
    }
    label.check input { width: 14px; height: 14px; accent-color: ${ref('accent')}; }

    .hint {
      margin: 0;
      font-size: ${ref('font-size-xs')};
      color: ${ref('text-dim')};
      line-height: 1.5;
    }

    .row {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: ${ref('pad')};
    }

    .token-line {
      display: flex;
      align-items: flex-end;
      gap: ${ref('gap')};
    }
    .token-line label { flex: 1; min-width: 0; }
    .test {
      flex: none;
      height: 34px;
      padding: 0 12px;
      border-radius: ${ref('radius-md')};
      border: 1px solid ${ref('border-strong')};
      background: ${ref('bg-raised')};
      color: ${ref('text')};
      font: inherit;
      font-size: ${ref('font-size-xs')};
      white-space: nowrap;
      cursor: pointer;
    }
    .test:hover:not(:disabled) { border-color: ${ref('accent')}; }
    .test:disabled { opacity: 0.5; cursor: progress; }

    .test-result {
      margin: 0;
      font-size: ${ref('font-size-xs')};
      color: ${ref('text-muted')};
      min-height: 16px;
    }
    .test-result[data-tone="ok"] { color: ${ref('success')}; }
    .test-result[data-tone="error"] { color: ${ref('danger')}; }

    /* 回填按钮：一次性动作，样式与表单控件区分开 */
    .backfill {
      align-self: flex-start;
      height: 30px;
      padding: 0 12px;
      border-radius: ${ref('radius-md')};
      border: 1px solid ${ref('border-strong')};
      background: ${ref('bg-raised')};
      color: ${ref('text')};
      font: inherit;
      font-size: ${ref('font-size-xs')};
      cursor: pointer;
    }
    .backfill:hover { border-color: ${ref('accent')}; color: ${ref('accent-hover')}; }

    .actions {
      display: flex;
      justify-content: flex-end;
      gap: ${ref('gap-sm')};
      padding: 12px ${ref('pad')};
      border-top: 1px solid ${ref('border')};
      background: ${ref('bg-raised')};
    }
    .actions button {
      height: 32px;
      padding: 0 16px;
      border-radius: ${ref('radius-md')};
      border: 1px solid ${ref('border-strong')};
      background: ${ref('bg-panel')};
      color: ${ref('text')};
      font: inherit;
      font-size: ${ref('font-size-sm')};
      cursor: pointer;
      transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
    }
    .actions button:hover { border-color: ${ref('accent')}; }
    .actions .save {
      background: ${ref('accent')};
      border-color: ${ref('accent')};
      color: ${ref('on-accent')};
      font-weight: 600;
    }
    .actions .save:hover { background: ${ref('accent-hover')}; border-color: ${ref('accent-hover')}; }
  </style>

  <div class="head">
    <span class="title">设置</span>
    <button class="close" type="button">关闭</button>
  </div>

  <form part="form">
    <fieldset>
      <legend>aria2</legend>

      <label>
        RPC 地址
        <input class="aria2-url" type="url" placeholder="http://你的地址:6800/jsonrpc" autocomplete="off" />
      </label>
      <p class="hint">留空则不显示「→ aria2」按钮。地址要写全（含端口），一般是 6800。</p>

      <div class="token-line">
        <label>
          Token
          <input class="aria2-token" type="password" placeholder="没设 rpc-secret 就留空" autocomplete="off" />
        </label>
        <button class="test" type="button">测试连接</button>
      </div>
      <p class="test-result"></p>

      <label>
        归档根目录
        <input class="archive-root" type="text" placeholder="aria2 那台机器上的绝对路径" autocomplete="off" />
      </label>
      <p class="hint">aria2 收到的是它自己机器上的路径，所以必须写绝对路径；留空则用它自己的默认下载目录。</p>

      <div class="row">
        <label>
          单任务连接数
          <input class="connections" type="number" min="1" max="16" step="1" inputmode="numeric" />
        </label>
        <label>
          图片批量上限
          <input class="image-limit" type="number" min="1" max="50" step="1" inputmode="numeric" />
        </label>
      </div>

      <div class="row">
        <label>
          图片收集上限（0 = 不限）
          <input class="image-collect-limit" type="number" min="0" max="50" step="1" inputmode="numeric" />
        </label>
        <label>
          合集批量间隔（秒）
          <input class="collection-gap" type="number" min="1" max="60" step="1" inputmode="numeric" />
        </label>
      </div>
      <p class="hint">
        「收集上限」决定一个 mod 最多收多少张图，「批量上限」决定一次往 aria2 投多少张，两者互不影响。
        合集每个文件都要单独换一次下载直链，间隔太小容易被站点限流。
      </p>

      <label class="check">
        <input class="image-folder" type="checkbox" />
        图片单独放进 images 子目录
      </label>

      <button class="backfill" type="button">从 aria2 回填已下载</button>
      <p class="hint">把 aria2 历史里已完成、但本机没记录的文件补记为已下载。会扫最近 1000 条记录。</p>
    </fieldset>
  </form>

  <div class="actions">
    <button class="reset" type="button">恢复默认</button>
    <button class="save" type="button">保存</button>
  </div>
`;

/** 提交时抛出的值，键与 Settings 对齐，省得外层再翻译一遍 */
export type SettingsDraft = Pick<
  Settings,
  | 'aria2Url'
  | 'aria2Token'
  | 'aria2Connections'
  | 'imageBatchLimit'
  | 'imageCollectLimit'
  | 'collectionGapSeconds'
  | 'archiveRoot'
  | 'imageFolder'
>;

export class SettingsElement extends HTMLElement {
  static readonly observedAttributes: string[] = [];

  #url: HTMLInputElement | null = null;
  #token: HTMLInputElement | null = null;
  #archiveRoot: HTMLInputElement | null = null;
  #connections: HTMLInputElement | null = null;
  #imageLimit: HTMLInputElement | null = null;
  #imageCollectLimit: HTMLInputElement | null = null;
  #collectionGap: HTMLInputElement | null = null;
  #imageFolder: HTMLInputElement | null = null;
  #testButton: HTMLButtonElement | null = null;
  #testResult: HTMLElement | null = null;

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
    this.fill({
      aria2Url: '',
      aria2Token: '',
      archiveRoot: '',
      aria2Connections: DEFAULT_SETTINGS.aria2Connections,
      imageBatchLimit: DEFAULT_SETTINGS.imageBatchLimit,
      imageCollectLimit: DEFAULT_SETTINGS.imageCollectLimit,
      collectionGapSeconds: DEFAULT_SETTINGS.collectionGapSeconds,
      imageFolder: DEFAULT_SETTINGS.imageFolder,
    });
    this.setTestResult('');
  };

  #handleBackfill = (): void => {
    this.dispatchEvent(new CustomEvent(eventName('settings-backfill'), { bubbles: true, composed: true }));
  };

  #handleTest = (): void => {
    this.dispatchEvent(
      new CustomEvent<SettingsDraft>(eventName('settings-test'), {
        bubbles: true,
        composed: true,
        detail: this.readDraft(),
      }),
    );
  };

  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.append(SETTINGS_TEMPLATE.content.cloneNode(true));
    this.#url = root.querySelector('.aria2-url');
    this.#token = root.querySelector('.aria2-token');
    this.#archiveRoot = root.querySelector('.archive-root');
    this.#connections = root.querySelector('.connections');
    this.#imageLimit = root.querySelector('.image-limit');
    this.#imageCollectLimit = root.querySelector('.image-collect-limit');
    this.#collectionGap = root.querySelector('.collection-gap');
    this.#imageFolder = root.querySelector('.image-folder');
    this.#testButton = root.querySelector('.test');
    this.#testResult = root.querySelector('.test-result');
  }

  connectedCallback(): void {
    this.shadowRoot?.querySelector('.save')?.addEventListener('click', this.#handleSave);
    this.shadowRoot?.querySelector('.close')?.addEventListener('click', this.#handleClose);
    this.shadowRoot?.querySelector('.reset')?.addEventListener('click', this.#handleReset);
    this.#testButton?.addEventListener('click', this.#handleTest);
    this.shadowRoot?.querySelector('.backfill')?.addEventListener('click', this.#handleBackfill);
  }

  disconnectedCallback(): void {
    this.shadowRoot?.querySelector('.save')?.removeEventListener('click', this.#handleSave);
    this.shadowRoot?.querySelector('.close')?.removeEventListener('click', this.#handleClose);
    this.shadowRoot?.querySelector('.reset')?.removeEventListener('click', this.#handleReset);
    this.#testButton?.removeEventListener('click', this.#handleTest);
    this.shadowRoot?.querySelector('.backfill')?.removeEventListener('click', this.#handleBackfill);
  }

  /** 用现有配置回填表单；值一律转成字符串，number 输入框也吃字符串 */
  fill(values: SettingsDraft): void {
    if (this.#url) this.#url.value = values.aria2Url ?? '';
    if (this.#token) this.#token.value = values.aria2Token ?? '';
    if (this.#archiveRoot) this.#archiveRoot.value = values.archiveRoot ?? '';
    if (this.#connections) this.#connections.value = String(values.aria2Connections ?? '');
    if (this.#imageLimit) this.#imageLimit.value = String(values.imageBatchLimit ?? '');
    if (this.#imageCollectLimit) this.#imageCollectLimit.value = String(values.imageCollectLimit ?? '');
    if (this.#collectionGap) this.#collectionGap.value = String(values.collectionGapSeconds ?? '');
    if (this.#imageFolder) this.#imageFolder.checked = values.imageFolder !== false;
  }

  /** 读表单；数值字段只做「空则回退默认」，范围夹逼交给外层 normalizeInteger */
  readDraft(): SettingsDraft {
    return {
      aria2Url: (this.#url?.value ?? '').trim(),
      aria2Token: (this.#token?.value ?? '').trim(),
      archiveRoot: (this.#archiveRoot?.value ?? '').trim(),
      aria2Connections: Number(this.#connections?.value || 0),
      imageBatchLimit: Number(this.#imageLimit?.value || 0),
      imageCollectLimit: Number(this.#imageCollectLimit?.value || 0),
      collectionGapSeconds: Number(this.#collectionGap?.value || 0),
      imageFolder: Boolean(this.#imageFolder?.checked),
    };
  }

  /** 测试连接的结果由外层回填；tone 只影响颜色，不参与逻辑 */
  setTestResult(text: string, tone: 'info' | 'ok' | 'error' = 'info'): void {
    if (!this.#testResult) return;
    this.#testResult.textContent = text;
    if (tone === 'info') this.#testResult.removeAttribute('data-tone');
    else this.#testResult.setAttribute('data-tone', tone);
  }

  /** 测试期间禁用按钮，避免连点排队 */
  setTesting(testing: boolean): void {
    if (!this.#testButton) return;
    this.#testButton.disabled = testing;
    this.#testButton.textContent = testing ? '测试中…' : '测试连接';
  }
}

if (!customElements.get(tag('settings'))) {
  customElements.define(tag('settings'), SettingsElement);
}
