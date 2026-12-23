// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { tag } from '../src/core/brand';
import { __resetMemoryStore, readJson } from '../src/core/storage';
import { ListFilterPanelElement } from '../src/components/list-filter-panel';
import { defaultFilters, defaultListSlots } from '../src/page/list-slot-contributions';
import type { ListFilter } from '../src/page/list-updates';

/**
 * 列表页筛选面板。
 *
 * 四个 chip 平级、多选取并集、一个都不选显示全部；默认只选「可更新」。
 * 筛选条件直接持久化，点完立刻重画，不用进设置页。
 */
const PANEL_TAG = tag('list-filter-panel');

const RESULT = {
  total: 3,
  items: [
    {
      modId: 1,
      title: 'Updated Adult Downloaded',
      updatedAt: '2025-11-06T09:55:03.000Z',
      category: 'Outfits',
      url: 'https://www.nexusmods.com/samplegame/mods/1',
      downloaded: true,
      updateAvailable: true,
      adult: true,
    },
    {
      modId: 2,
      title: 'Plain',
      updatedAt: '2025-01-01T00:00:00.000Z',
      category: 'Sounds',
      url: 'https://www.nexusmods.com/samplegame/mods/2',
      downloaded: false,
      updateAvailable: false,
      adult: false,
    },
    {
      modId: 3,
      title: 'Downloaded Only',
      updatedAt: '2025-02-01T00:00:00.000Z',
      category: 'Weapons',
      url: 'https://www.nexusmods.com/samplegame/mods/3',
      downloaded: true,
      updateAvailable: false,
      adult: false,
    },
  ],
  counts: { downloaded: 2, notDownloaded: 1, updateAvailable: 1, adult: 1 },
  page: { current: 15, total: 32, canPrev: true, canNext: true },
};

function createPanel(): ListFilterPanelElement {
  if (!customElements.get(PANEL_TAG)) {
    customElements.define(PANEL_TAG, ListFilterPanelElement);
  }
  const panel = document.createElement(PANEL_TAG) as ListFilterPanelElement;
  panel.setInitialFilters(new Set(readJson<ListFilter[]>('list-filters', defaultFilters())));
  for (const contribution of defaultListSlots()) panel.registerSlot(contribution);
  document.body.append(panel);
  panel.setResult(RESULT);
  return panel;
}

function shadow(panel: ListFilterPanelElement): ShadowRoot {
  return panel.shadowRoot as ShadowRoot;
}

function shownTitles(panel: ListFilterPanelElement): string[] {
  return Array.from(shadow(panel).querySelectorAll('a.item .item-title')).map(
    (node) => (node as HTMLElement).textContent ?? '',
  );
}

function chip(panel: ListFilterPanelElement, filter: string): HTMLButtonElement {
  return shadow(panel).querySelector(`button[data-filter="${filter}"]`) as HTMLButtonElement;
}

beforeEach(() => {
  document.body.innerHTML = '';
  __resetMemoryStore();
});

describe('筛选 chip', () => {
  it('四个 chip 平级显示，各自带本页数量', () => {
    const panel = createPanel();
    const buttons = shadow(panel).querySelectorAll('button[data-filter]');
    expect(buttons.length).toBe(4);
    expect(chip(panel, 'downloaded').querySelector('.chip-count')?.textContent).toBe('2');
    expect(chip(panel, 'notDownloaded').querySelector('.chip-count')?.textContent).toBe('1');
    expect(chip(panel, 'updateAvailable').querySelector('.chip-count')?.textContent).toBe('1');
    expect(chip(panel, 'adult').querySelector('.chip-count')?.textContent).toBe('1');
  });

  it('默认只选「可更新」，只显示命中的那一条', () => {
    const panel = createPanel();
    expect(chip(panel, 'updateAvailable').getAttribute('aria-pressed')).toBe('true');
    expect(chip(panel, 'downloaded').getAttribute('aria-pressed')).toBe('false');
    expect(shownTitles(panel)).toEqual(['Updated Adult Downloaded']);
    expect(shadow(panel).querySelector('#status')?.textContent).toContain('显示 1/3');
  });

  it('点 chip 切换选中态并按并集重画', () => {
    const panel = createPanel();
    chip(panel, 'downloaded').click();
    // 可更新(1) ∪ 已下载(3) = 两条
    expect(shownTitles(panel).sort()).toEqual(['Downloaded Only', 'Updated Adult Downloaded']);
    expect(chip(panel, 'downloaded').getAttribute('aria-pressed')).toBe('true');
  });

  it('全部取消后显示全部', () => {
    const panel = createPanel();
    chip(panel, 'updateAvailable').click();
    expect(shownTitles(panel).sort()).toEqual([
      'Downloaded Only',
      'Plain',
      'Updated Adult Downloaded',
    ]);
    expect(shadow(panel).querySelector('#status')?.textContent).toContain('显示全部 3 个');
  });

  it('筛选状态持久化，重建面板后沿用', () => {
    const first = createPanel();
    chip(first, 'updateAvailable').click();
    chip(first, 'adult').click();

    const second = createPanel();
    expect(chip(second, 'adult').getAttribute('aria-pressed')).toBe('true');
    expect(chip(second, 'updateAvailable').getAttribute('aria-pressed')).toBe('false');
  });
});

describe('标记徽章', () => {
  it('三种标记用彩色徽章显示，而不是混在文本里', () => {
    const panel = createPanel();
    chip(panel, 'updateAvailable').click(); // 显示全部
    const first = shadow(panel).querySelector('a.item') as HTMLAnchorElement;
    const flags = Array.from(first.querySelectorAll<HTMLElement>('.flag')).map((node) => ({
      kind: node.dataset.kind,
      text: node.textContent,
    }));
    // 第一条同时带三个标记
    expect(flags).toEqual([
      { kind: 'downloaded', text: '已下载' },
      { kind: 'update', text: '有更新' },
      { kind: 'adult', text: 'Adult' },
    ]);
    // 文本部分只留时间与分类，标记不再混在里面
    expect(first.querySelector('.meta-text')?.textContent).toBe('更新于 2025-11-06 · Outfits');
  });

  it('没标记的卡片不渲染徽章', () => {
    const panel = createPanel();
    chip(panel, 'updateAvailable').click(); // 显示全部
    const items = Array.from(shadow(panel).querySelectorAll('a.item'));
    const plain = items.find((item) => item.querySelector('.item-title')?.textContent === 'Plain');
    expect(plain?.querySelectorAll('.flag').length).toBe(0);
  });
});

describe('列表项链接', () => {
  it('在新标签打开，且不把 opener 传给新页面', () => {
    const panel = createPanel();
    chip(panel, 'updateAvailable').click(); // 显示全部
    const anchor = shadow(panel).querySelector('a.item') as HTMLAnchorElement;
    expect(anchor.href).toBe('https://www.nexusmods.com/samplegame/mods/1');
    expect(anchor.target).toBe('_blank');
    expect(anchor.rel).toContain('noopener');
    expect(anchor.rel).toContain('noreferrer');
  });
});
