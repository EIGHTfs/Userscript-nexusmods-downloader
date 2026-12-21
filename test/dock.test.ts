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

describe('dock 组件', () => {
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

function shadowQuery<T extends Element>(host: HTMLElement, selector: string): T | null {
  return host.shadowRoot?.querySelector(selector) as T | null;
}

/** 模拟指针事件：happy-dom 没有完整的 PointerEvent，用普通事件补上组件要读的字段 */
function firePointer(target: Element, type: string, init: { clientX: number; clientY: number; pointerId?: number }): void {
  // composed 必须为真：真实 pointer 事件是 composed 的，能穿出 shadow 到 host；
  // 少了它，监听在 host 上的拖动逻辑永远收不到
  const event = new Event(type, { bubbles: true, cancelable: true, composed: true }) as Event & Record<string, unknown>;
  event.clientX = init.clientX;
  event.clientY = init.clientY;
  event.pointerId = init.pointerId ?? 1;
  event.button = 0;
  target.dispatchEvent(event);
}

describe('dock 拖动与下载态', () => {
  it('位移超过阈值算拖动：位置变化、派发 dock-move、不误触开关', () => {
    const dock = createDock();
    const fab = fabOf(dock);
    const moved = vi.fn();
    document.addEventListener(eventName('dock-move'), moved);

    firePointer(fab, 'pointerdown', { clientX: 100, clientY: 100 });
    firePointer(fab, 'pointermove', { clientX: 140, clientY: 160 });
    firePointer(fab, 'pointerup', { clientX: 140, clientY: 160 });

    expect(dock.style.left).not.toBe('');
    expect(moved).toHaveBeenCalledTimes(1);
    const detail = moved.mock.calls[0][0] as CustomEvent<{ left: number; top: number }>;
    expect(Number.isInteger(detail.detail.left)).toBe(true);
    // 拖动结束后浏览器补的 click 会被吞掉，不该把面板开关掉
    fab.click();
    expect(dock.isOpen).toBe(false);
  });

  it('位移小于阈值算点击：正常开合面板，不派发 dock-move', () => {
    const dock = createDock();
    const fab = fabOf(dock);
    const moved = vi.fn();
    document.addEventListener(eventName('dock-move'), moved);

    firePointer(fab, 'pointerdown', { clientX: 100, clientY: 100 });
    firePointer(fab, 'pointermove', { clientX: 101, clientY: 101 });
    firePointer(fab, 'pointerup', { clientX: 101, clientY: 101 });

    expect(moved).not.toHaveBeenCalled();
    expect(dock.isOpen).toBe(false);
    fab.click();
    expect(dock.isOpen).toBe(true);
  });

  it('拖出视口时夹回可视区域，不会把球拖丢', () => {
    const dock = createDock();
    dock.setPosition(-500, -500);
    expect(Number.parseInt(dock.style.left, 10)).toBe(0);
    expect(Number.parseInt(dock.style.top, 10)).toBe(0);

    dock.setPosition(window.innerWidth + 500, window.innerHeight + 500);
    expect(Number.parseInt(dock.style.left, 10)).toBeLessThanOrEqual(window.innerWidth);
    expect(Number.parseInt(dock.style.top, 10)).toBeLessThanOrEqual(window.innerHeight);
  });

  it('下载态：图标换成环形进度，球中央只显示速度', () => {
    const dock = createDock();
    dock.setDownloadState({ active: true, percent: 42, speedLabel: '1.2MB/s' });

    expect(shadowQuery(dock, '.glyph')?.hasAttribute('hidden')).toBe(true);
    expect(shadowQuery(dock, '.ring')?.hasAttribute('hidden')).toBe(false);
    // 百分比不再用文字表达：环形弧长本身就能看出进度，球里只留速度
    expect(shadowQuery(dock, '.pct')).toBeNull();
    expect(shadowQuery<HTMLElement>(dock, '.speed')?.textContent).toBe('1.2MB/s');
    expect(shadowQuery<HTMLElement>(dock, '.speed')?.hidden).toBe(false);
  });

  it('进度环的 dashoffset 跟着百分比走', () => {
    const dock = createDock();
    dock.setDownloadState({ active: true, percent: 0 });
    const bar = shadowQuery<SVGElement>(dock, '.ring-bar') as SVGElement & { style: CSSStyleDeclaration };
    expect(bar.style.strokeDashoffset).toBe('100.5');

    dock.setDownloadState({ active: true, percent: 50 });
    expect(bar.style.strokeDashoffset).toBe('50.25');

    dock.setDownloadState({ active: true, percent: 100 });
    expect(bar.style.strokeDashoffset).toBe('0');
  });

  it('任务结束后回到空闲图标，速度文字收起', () => {
    const dock = createDock();
    dock.setDownloadState({ active: true, percent: 80, speedLabel: '900KB/s' });
    dock.setDownloadState({ active: false });

    expect(shadowQuery(dock, '.glyph')?.hasAttribute('hidden')).toBe(false);
    expect(shadowQuery(dock, '.ring')?.hasAttribute('hidden')).toBe(true);
    expect(shadowQuery<HTMLElement>(dock, '.speed')?.hidden).toBe(true);
    expect(dock.getAttribute('mode')).toBe('idle');
  });

  it('百分比被归一：负数按 0、超过 100 按 100、小数取整', () => {
    const dock = createDock();
    dock.setDownloadState({ active: true, percent: -20 });
    expect(dock.getAttribute('percent')).toBe('0');
    dock.setDownloadState({ active: true, percent: 150 });
    expect(dock.getAttribute('percent')).toBe('100');
    dock.setDownloadState({ active: true, percent: 33.7 });
    expect(dock.getAttribute('percent')).toBe('34');
  });

  it('无障碍标签随状态变化，读屏也能知道在下载', () => {
    const dock = createDock();
    dock.setDownloadState({ active: true, percent: 42, speedLabel: '1.2MB/s' });
    expect(fabOf(dock).getAttribute('aria-label')).toContain('下载中 42%');
    expect(fabOf(dock).getAttribute('aria-label')).toContain('1.2MB/s');

    dock.setDownloadState({ active: false });
    expect(fabOf(dock).getAttribute('aria-label')).toBe('打开下载面板');
  });

  it('环形进度条随百分比变色，两端分别是红与绿', () => {
    const dock = createDock();
    dock.setDownloadState({ active: true, percent: 0 });
    const ring = dock.shadowRoot?.querySelector('.ring-bar') as SVGElement;
    const atZero = ring.style.stroke;
    // 0% 是红色（hue 0）
    expect(atZero).toContain('hsl(0');

    dock.setDownloadState({ active: true, percent: 100 });
    // 100% 是绿色（hue 120）
    expect(ring.style.stroke).toContain('hsl(120');
    expect(ring.style.stroke).not.toBe(atZero);
  });
});
