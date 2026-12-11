// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetMemoryStore } from '../src/core/storage';
import { PanelElement } from '../src/components/panel';
import { tag } from '../src/core/brand';
import { mountDetailPanel } from '../src/page/detail';

/**
 * 集成冒烟：从 mountDetailPanel 往下真跑一遍装配。
 *
 * 为什么需要这一层：组件单测里测试自己 import 了组件，所以「页面层忘了副作用导入、
 * 自定义元素根本没注册」这种错它抓不到 —— 而那正是让整块面板消失的原因。
 * 这里只从页面层入口调用，注册与否由它对不对得上升级后的元素实例来证明。
 */

const DETAIL_HREF = 'https://www.nexusmods.com/snowbreakcontainmentzone/mods/906';

const FILES = [
  { fileId: '2091', name: 'Mods', version: '1', sizeInBytes: 18 * 1024 * 1024 },
  { fileId: '2092', name: 'Character', version: '1.1', sizeInBytes: 149 * 1024 },
];

function makeTransport(files: unknown[] = FILES, options: { fail?: boolean } = {}) {
  return vi.fn(async (_query: string, _variables: Record<string, unknown>, operationName: string) => {
    if (options.fail && operationName === 'GameByDomain') throw new Error('接口挂了');
    if (operationName === 'GameByDomain') return { game: { id: '5577', name: 'Snowbreak: Containment Zone' } };
    if (operationName === 'ModName') return { mod: { name: 'Test Mod' } };
    return { modFiles: files };
  });
}

function makeContainer(): HTMLElement {
  const dock = document.createElement('div');
  document.body.append(dock);
  return dock;
}

beforeEach(() => {
  document.body.innerHTML = '';
  __resetMemoryStore();
});

describe('详情页装配', () => {
  it('挂载后容器里出现的是「已升级」的面板元素，不是空壳标签', async () => {
    const dock = makeContainer();
    const controller = await mountDetailPanel(dock, {
      href: DETAIL_HREF,
      gqlTransport: makeTransport(),
    });

    const panel = dock.querySelector(tag('panel'));
    expect(controller).not.toBeNull();
    expect(panel).not.toBeNull();
    // 这条是这个用例的核心：只写 import type 时这里会拿到 HTMLUnknownElement
    expect(panel).toBeInstanceOf(PanelElement);
  });

  it('面板里渲染出对应数量的文件行，且行也是已升级的元素', async () => {
    const dock = makeContainer();
    const controller = await mountDetailPanel(dock, { href: DETAIL_HREF, gqlTransport: makeTransport() });

    // 行在面板的 shadowRoot 里，不在容器的 light DOM
    const rows = controller?.panel.shadowRoot?.querySelectorAll(tag('file-row')) ?? [];
    expect(rows).toHaveLength(FILES.length);
    expect(rows[0].shadowRoot).not.toBeNull();
    expect(rows[0].shadowRoot?.querySelector('.name')?.textContent).toBe('Mods');
  });

  it('顶部显示 mod 标题徽章（不是统计文本）', async () => {
    const dock = makeContainer();
    const controller = await mountDetailPanel(dock, { href: DETAIL_HREF, gqlTransport: makeTransport() });
    const summary = controller?.panel.shadowRoot?.querySelector('.summary');
    expect(summary?.textContent).toBe('Test Mod');
  });

  it('统计信息保留在 stats() 里但不显示在界面', async () => {
    const dock = makeContainer();
    const controller = await mountDetailPanel(dock, { href: DETAIL_HREF, gqlTransport: makeTransport() });
    const stats = controller?.stats();

    expect(stats?.total).toBe(2);
    expect(stats?.modName).toBe('Test Mod');
    // 界面上不该再出现「2 个文件」这类统计文本
    const summary = controller?.panel.shadowRoot?.querySelector('.summary');
    expect(summary?.textContent).not.toContain('个文件');
  });

  it('不是详情页时返回 null 且什么都不挂', async () => {
    const dock = makeContainer();
    const controller = await mountDetailPanel(dock, {
      href: 'https://www.nexusmods.com/snowbreakcontainmentzone/mods',
      gqlTransport: makeTransport(),
    });
    expect(controller).toBeNull();
    expect(dock.querySelector(tag('panel'))).toBeNull();
  });

  it('接口失败时面板仍然在，并把失败原因写到状态行（不静默消失）', async () => {
    const dock = makeContainer();
    const controller = await mountDetailPanel(dock, {
      href: DETAIL_HREF,
      gqlTransport: makeTransport(FILES, { fail: true }),
    });

    expect(controller).not.toBeNull();
    expect(dock.querySelector(tag('panel'))).toBeInstanceOf(PanelElement);
    const status = controller?.panel.shadowRoot?.querySelector('.status');
    expect(status?.textContent).toContain('接口挂了');
  });

  it('aria2 未配置时行里不出现 aria2 按钮', async () => {
    const dock = makeContainer();
    const controller = await mountDetailPanel(dock, { href: DETAIL_HREF, gqlTransport: makeTransport() });
    const row = controller?.panel.shadowRoot?.querySelector(tag('file-row')) as HTMLElement | null;
    const aria2Button = row?.shadowRoot?.querySelector('button.aria2') as HTMLButtonElement | null;
    expect(aria2Button).not.toBeNull();
    expect(aria2Button?.hidden).toBe(true);
  });
});
