// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsElement } from '../src/components/settings';
import { eventName, tag } from '../src/core/brand';

const SETTINGS_TAG = tag('settings');

const VALUES = {
  aria2Url: 'http://aria2.test:6800/jsonrpc',
  aria2Token: 'secret',
  archiveRoot: '/data/downloads/nexus',
  aria2Connections: 8,
  imageBatchLimit: 20,
  imageCollectLimit: 0,
  collectionGapSeconds: 5,
  imageFolder: true,
};

function createSettings(values = VALUES): SettingsElement {
  const element = document.createElement(SETTINGS_TAG) as SettingsElement;
  document.body.append(element);
  element.fill(values);
  return element;
}

function query<T extends Element>(host: HTMLElement, selector: string): T | null {
  return host.shadowRoot?.querySelector(selector) as T | null;
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('settings 组件', () => {
  it('已注册，标签名带统一前缀', () => {
    expect(SETTINGS_TAG).toContain('-');
    expect(customElements.get(SETTINGS_TAG)).toBe(SettingsElement);
  });

  it('fill 能回填现有配置', () => {
    const element = createSettings();
    expect(query<HTMLInputElement>(element, '.aria2-url')?.value).toBe(VALUES.aria2Url);
    expect(query<HTMLInputElement>(element, '.aria2-token')?.value).toBe(VALUES.aria2Token);
    expect(query<HTMLInputElement>(element, '.connections')?.value).toBe('8');
    expect(query<HTMLInputElement>(element, '.image-limit')?.value).toBe('20');
  });

  it('readDraft 去掉首尾空白，数值字段读成 number', () => {
    const element = createSettings({ ...VALUES, aria2Url: '  http://x:6800/jsonrpc  ', aria2Token: ' t ' });
    const draft = element.readDraft();
    expect(draft.aria2Url).toBe('http://x:6800/jsonrpc');
    expect(draft.aria2Token).toBe('t');
    expect(draft.aria2Connections).toBe(8);
  });

  it('点保存派发事件并带出表单值（事件能穿出 shadow）', () => {
    const element = createSettings();
    const listener = vi.fn();
    document.addEventListener(eventName('settings-save'), listener);

    query<HTMLButtonElement>(element, '.save')?.click();

    expect(listener).toHaveBeenCalledTimes(1);
    const received = listener.mock.calls[0][0] as CustomEvent<{ aria2Url: string }>;
    expect(received.detail.aria2Url).toBe(VALUES.aria2Url);
  });

  it('点关闭派发关闭事件，不触发保存', () => {
    const element = createSettings();
    const closed = vi.fn();
    const saved = vi.fn();
    document.addEventListener(eventName('settings-close'), closed);
    document.addEventListener(eventName('settings-save'), saved);

    query<HTMLButtonElement>(element, '.close')?.click();

    expect(closed).toHaveBeenCalledTimes(1);
    expect(saved).not.toHaveBeenCalled();
  });

  it('恢复默认把地址与 token 清空、数值回到 8 / 20', () => {
    const element = createSettings();
    query<HTMLButtonElement>(element, '.reset')?.click();

    const draft = element.readDraft();
    expect(draft.aria2Url).toBe('');
    expect(draft.aria2Token).toBe('');
    expect(draft.aria2Connections).toBe(8);
    expect(draft.imageBatchLimit).toBe(20);
  });

  it('从文档移除后点击不再派发事件', () => {
    const element = createSettings();
    const listener = vi.fn();
    document.addEventListener(eventName('settings-save'), listener);
    const button = query<HTMLButtonElement>(element, '.save');
    element.remove();
    button?.click();
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('归档根目录', () => {
  it('回填后能原样读回（aria2 要绝对路径，不能被截断或改写）', () => {
    const element = createSettings();
    const draft = element.readDraft();
    expect(draft.archiveRoot).toBe('/data/downloads/nexus');
  });

  it('恢复默认会把归档根目录清空', () => {
    const element = createSettings();
    const reset = query<HTMLButtonElement>(element, '.reset');
    reset?.click();
    expect(element.readDraft().archiveRoot).toBe('');
  });

  it('空值不会变成字符串 "undefined"', () => {
    const element = createSettings({ ...VALUES, archiveRoot: '' });
    expect(element.readDraft().archiveRoot).toBe('');
  });
});
