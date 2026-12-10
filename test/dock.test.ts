// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DockElement } from '../src/components/dock';
import { eventName, tag } from '../src/core/brand';

const DOCK_TAG = tag('dock');

function createDock(): DockElement {
  const dock = document.createElement(DOCK_TAG) as DockElement;
  document.body.append(dock);
  return dock;
}

function fabOf(dock: DockElement): HTMLButtonElement {
  const fab = dock.shadowRoot?.querySelector('button');
  if (!fab) throw new Error('shadow 里没有悬浮球按钮');
  return fab;
}

function panelOf(dock: DockElement): HTMLElement {
  const panel = dock.shadowRoot?.querySelector('#panel') as HTMLElement | null;
  if (!panel) throw new Error('shadow 里没有面板容器');
  return panel;
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('nmp-dock 组件', () => {
  it('标签名是 kebab-case 且已注册', () => {
    expect(DOCK_TAG).toContain('-');
    expect(customElements.get(DOCK_TAG)).toBe(DockElement);
  });

  it('用 open 模式的 shadow root，外部脚本与测试都读得到', () => {
    const dock = createDock();
    expect(dock.shadowRoot).not.toBeNull();
    expect(dock.shadowRoot?.mode).toBe('open');
  });

  it('初始收起：面板隐藏、悬浮球 aria-expanded 为 false', () => {
    const dock = createDock();
    expect(dock.isOpen).toBe(false);
    expect(panelOf(dock).hidden).toBe(true);
    expect(fabOf(dock).getAttribute('aria-expanded')).toBe('false');
  });

  it('点悬浮球开合，并同步面板与无障碍状态', () => {
    const dock = createDock();
    fabOf(dock).click();

    expect(dock.isOpen).toBe(true);
    expect(panelOf(dock).hidden).toBe(false);
    expect(fabOf(dock).getAttribute('aria-expanded')).toBe('true');

    fabOf(dock).click();
    expect(dock.isOpen).toBe(false);
    expect(panelOf(dock).hidden).toBe(true);
  });

  it('派发的事件带 composed，能穿出 shadow 边界', () => {
    const dock = createDock();
    const listener = vi.fn();
    document.addEventListener(eventName('dock-toggle'), listener);

    dock.open();

    expect(listener).toHaveBeenCalledTimes(1);
    const received = listener.mock.calls[0][0] as CustomEvent<{ open: boolean }>;
    expect(received.composed).toBe(true);
    expect(received.detail).toEqual({ open: true });
  });

  it('状态没变化时不重复打扰外层（重复挂载/重复设置同值）', () => {
    const listener = vi.fn();
    document.addEventListener(eventName('dock-toggle'), listener);

    // 先挂监听再创建，才能接住挂载时那一次初始通知（收起状态）
    const dock = createDock();
    expect(listener).toHaveBeenCalledTimes(1);

    // 重复设置同一状态不该再响
    dock.close();
    dock.close();
    dock.isOpen = false;
    expect(listener).toHaveBeenCalledTimes(1);

    // 模拟 SPA 换页把同一个元素摘下再插回来：状态没变，就不该再通知
    dock.remove();
    document.body.append(dock);
    expect(listener).toHaveBeenCalledTimes(1);

    // 真正变化时才响第二次
    dock.open();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('从文档移除后不再响应点击（监听器已摘干净）', () => {
    const dock = createDock();
    const fab = fabOf(dock);
    dock.remove();
    fab.click();
    expect(dock.isOpen).toBe(false);
  });

  it('用属性表达开合，且不写 open="false"', () => {
    const dock = createDock();
    dock.open();
    expect(dock.hasAttribute('open')).toBe(true);
    dock.close();
    expect(dock.hasAttribute('open')).toBe(false);
    expect(dock.getAttribute('open')).toBeNull();
  });
});
