// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type ListFilter,
  filterItems,
  scanModTiles,
  signatureOf,
  watchModTiles,
} from '../src/page/list-updates';
import { gameNameFromTitle } from '../src/page/list-panel';

/**
 * 列表页卡片扫描，按站点真实结构写。
 *
 * 真实片段（离线存档里取的，删掉图标与图片，其余属性原样）：
 *
 *   <div class="group/mod-tile …" data-e2eid="mod-tile">
 *     <a data-e2eid="mod-tile-title" href="https://www.nexusmods.com/<domain>/mods/906">标题</a>
 *     <p data-e2eid="mod-tile-updated"><span><time datetime="2025-11-06T09:55:03.000Z">1 year ago</time></span></p>
 *     <span data-e2eid="mod-tile-update-available">Update available</span>
 *     <p data-e2eid="mod-tile-downloaded"><span class="sr-only">Downloaded </span></p>
 *     <span class="text-body-sm text-danger-strong"><span>Adult</span></span>
 *   </div>
 *
 * 钉住三件事：
 *   ① 三个标记都只认站点 DOM，不自己拿时间比或猜
 *   ② 更新时间只认 datetime 属性：元素文本是相对时间，实测与 datetime 不对应
 *   ③ 扫描记录全部卡片，筛选留给面板层做
 */

interface TileSpec {
  modId: number;
  title: string;
  updatedAt: string;
  updatedText?: string;
  updateAvailable?: boolean;
  downloaded?: boolean;
  adult?: boolean;
}

function tile(spec: TileSpec): string {
  const updateBlock = spec.updateAvailable
    ? `<div class="absolute top-2.5 left-2.5"><span data-e2eid="mod-tile-update-available">Update available</span></div>`
    : '';
  const downloadedMarker = spec.downloaded
    ? `<p data-e2eid="mod-tile-downloaded"><span class="sr-only">Downloaded </span></p>`
    : '';
  // Adult 在真实站点是红字 span（class 含 text-danger-strong）
  const adultBlock = spec.adult
    ? `<span class="text-body-sm text-danger-strong"><span>Adult</span></span>`
    : '';

  return `<div class="group/mod-tile flex min-h-108 flex-col rounded bg-surface-mid" data-e2eid="mod-tile">
    <div class="relative">
      <a href="https://www.nexusmods.com/samplegame/mods/${spec.modId}"><div class="group/image flex aspect-video"></div></a>
      ${updateBlock}
    </div>
    <div class="flex grow flex-col px-3 pt-3 pb-5">
      <div class="space-y-1.5 pb-2">
        <a class="nxm-link" data-e2eid="mod-tile-title" href="https://www.nexusmods.com/samplegame/mods/${spec.modId}">${spec.title}</a>
      </div>
      <div class="flex flex-col space-y-0.5 py-2">
        <a class="nxm-link" data-e2eid="mod-tile-category" href="https://www.nexusmods.com/games/samplegame/mods?categoryName=Outfits">Outfits</a>
        ${adultBlock}
      </div>
      <div class="flex flex-col gap-x-4 gap-y-1 py-2">
        <p class="text-body-sm" data-e2eid="mod-tile-updated"><span><time datetime="${spec.updatedAt}">${spec.updatedText ?? '1 year ago'}</time></span></p>
        <p class="text-body-sm" data-e2eid="mod-tile-uploaded"><span><time datetime="2024-05-04T20:13:29.000Z">05 May 2024</time></span></p>
      </div>
      ${downloadedMarker}
    </div>
  </div>`;
}

function renderTiles(specs: TileSpec[]): void {
  document.body.innerHTML = `<div class="mods-grid">${specs.map(tile).join('')}</div>`;
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('卡片扫描', () => {
  it('记录全部卡片与四个维度的数量', () => {
    renderTiles([
      { modId: 159, title: 'Updated Adult Downloaded', updatedAt: '2025-11-06T09:55:03.000Z', updateAvailable: true, downloaded: true, adult: true },
      { modId: 906, title: 'Plain', updatedAt: '2024-05-04T20:13:29.000Z' },
    ]);

    const result = scanModTiles();
    expect(result.total).toBe(2);
    expect(result.items).toHaveLength(2);
    expect(result.counts).toEqual({
      downloaded: 1,
      notDownloaded: 1,
      updateAvailable: 1,
      adult: 1,
    });
    const first = result.items[0];
    expect(first.updateAvailable).toBe(true);
    expect(first.downloaded).toBe(true);
    expect(first.adult).toBe(true);
    expect(result.items[1].adult).toBe(false);
  });

  it('更新时间取 datetime 属性，不取元素文本', () => {
    renderTiles([
      {
        modId: 159,
        title: 'Sample Updated Outfit',
        updatedAt: '2025-11-06T09:55:03.000Z',
        updatedText: '1 year ago',
        updateAvailable: true,
      },
    ]);

    const [item] = scanModTiles().items;
    expect(item.updatedAt).toBe('2025-11-06T09:55:03.000Z');
    expect(item.updatedAt).not.toBe('1 year ago');
  });

  it('有更新的排前面；同为有更新时按时间从新到旧，缺时间排最后', () => {
    renderTiles([
      { modId: 1204, title: 'Older Update', updatedAt: '2024-01-02T00:00:00.000Z', updateAvailable: true },
      { modId: 159, title: 'Newest Update', updatedAt: '2025-11-06T09:55:03.000Z', updateAvailable: true },
      { modId: 906, title: 'Plain Latest', updatedAt: '2026-01-01T00:00:00.000Z' },
    ]);
    expect(scanModTiles().items.map((item) => item.modId)).toEqual([159, 1204, 906]);
  });

  it('标题、分类、跳转地址都按卡片取', () => {
    renderTiles([
      { modId: 159, title: 'Sample Updated Outfit', updatedAt: '2025-11-06T09:55:03.000Z', updateAvailable: true },
    ]);

    const [item] = scanModTiles().items;
    expect(item.title).toBe('Sample Updated Outfit');
    expect(item.category).toBe('Outfits');
    expect(item.url).toBe('https://www.nexusmods.com/samplegame/mods/159');
  });

  it('判不出 modId 的卡片不计入 items，但仍算进卡片总数', () => {
    document.body.innerHTML = `<div class="mods-grid">
      <div data-e2eid="mod-tile">
        <a data-e2eid="mod-tile-title" href="">没有链接的标题</a>
      </div>
    </div>`;

    const result = scanModTiles();
    expect(result.total).toBe(1);
    expect(result.items).toEqual([]);
  });

  it('页面上没有卡片时返回空结果而不是抛错', () => {
    document.body.innerHTML = '<div class="mods-grid"></div>';
    const result = scanModTiles();
    expect(result.total).toBe(0);
    expect(result.items).toEqual([]);
    expect(result.counts).toEqual({ downloaded: 0, notDownloaded: 0, updateAvailable: 0, adult: 0 });
  });
});

describe('筛选（多选 = 并集）', () => {
  const specs: TileSpec[] = [
    { modId: 1, title: 'A', updatedAt: '2025-01-01', downloaded: true, adult: true },
    { modId: 2, title: 'B', updatedAt: '2025-01-02', updateAvailable: true, adult: true },
    { modId: 3, title: 'C', updatedAt: '2025-01-03', downloaded: true },
  ];

  function ids(active: ListFilter[]): number[] {
    return filterItems(scanModTiles().items, new Set(active))
      .map((item) => item.modId)
      .sort((left, right) => left - right);
  }

  beforeEach(() => renderTiles(specs));

  it('单个筛选只返回命中的卡片', () => {
    expect(ids(['downloaded'])).toEqual([1, 3]);
    expect(ids(['notDownloaded'])).toEqual([2]);
    expect(ids(['updateAvailable'])).toEqual([2]);
    expect(ids(['adult'])).toEqual([1, 2]);
  });

  it('多选取并集', () => {
    expect(ids(['notDownloaded', 'adult'])).toEqual([1, 2]);
    expect(ids(['updateAvailable', 'downloaded'])).toEqual([1, 2, 3]);
  });

  it('一个都不选就显示全部', () => {
    expect(ids([])).toEqual([1, 2, 3]);
  });
});

describe('结果指纹', () => {
  it('任一维度数量变化都换指纹', () => {
    renderTiles([
      { modId: 159, title: 'Sample', updatedAt: '2025-11-06T09:55:03.000Z', updateAvailable: true },
    ]);
    const before = signatureOf(scanModTiles());

    renderTiles([
      { modId: 159, title: 'Sample', updatedAt: '2025-11-06T09:55:03.000Z', downloaded: true },
    ]);
    expect(signatureOf(scanModTiles())).not.toBe(before);
  });

  it('同样的卡片重复扫描指纹相同', () => {
    renderTiles([
      { modId: 159, title: 'Sample', updatedAt: '2025-11-06T09:55:03.000Z', updateAvailable: true },
    ]);
    expect(signatureOf(scanModTiles())).toBe(signatureOf(scanModTiles()));
  });
});

describe('持续观察', () => {
  it('首次立即回调一次，DOM 变化后再回调', async () => {
    vi.useFakeTimers();
    renderTiles([
      { modId: 159, title: 'Sample', updatedAt: '2025-11-06T09:55:03.000Z', updateAvailable: true },
    ]);

    const seen: number[] = [];
    const stop = watchModTiles((result) => seen.push(result.total));
    expect(seen).toEqual([1]);

    document.body.insertAdjacentHTML(
      'beforeend',
      tile({ modId: 906, title: 'Another', updatedAt: '2024-05-04T20:13:29.000Z', downloaded: true }),
    );
    await vi.advanceTimersByTimeAsync(400);
    expect(seen).toEqual([1, 2]);

    stop();
    vi.useRealTimers();
  });

  it('取消后不再回调', async () => {
    vi.useFakeTimers();
    renderTiles([]);

    const seen: number[] = [];
    const stop = watchModTiles((result) => seen.push(result.total));
    stop();

    document.body.insertAdjacentHTML(
      'beforeend',
      tile({ modId: 159, title: 'Late', updatedAt: '2025-11-06T09:55:03.000Z', updateAvailable: true }),
    );
    await vi.advanceTimersByTimeAsync(400);
    expect(seen).toEqual([0]);

    vi.useRealTimers();
  });
});

describe('列表页标题取游戏名', () => {
  it('去掉站点后缀与结尾的 Mods', () => {
    expect(gameNameFromTitle('Sample Game Mods - Nexus Mods')).toBe('Sample Game');
    expect(gameNameFromTitle('Snowbreak: Containment Zone Mods - Nexus Mods')).toBe(
      'Snowbreak: Containment Zone',
    );
  });

  it('没有站点后缀也去掉结尾的 Mods', () => {
    expect(gameNameFromTitle('Sample Game Mods')).toBe('Sample Game');
  });

  it('空标题返回空串，不编名字', () => {
    expect(gameNameFromTitle('')).toBe('');
  });
});
