// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { scanModTiles, signatureOf, watchListUpdates } from '../src/page/list-updates';
import { gameNameFromTitle } from '../src/page/list-panel';

/**
 * 列表页卡片扫描，按站点真实结构写。
 *
 * 真实片段（离线存档里取的，删掉图标与图片，其余属性原样）：
 *
 *   <div class="group/mod-tile …" data-e2eid="mod-tile">
 *     <a data-e2eid="mod-tile-title" href="https://www.nexusmods.com/<domain>/mods/906">标题</a>
 *     <p data-e2eid="mod-tile-updated"><span><time datetime="2025-11-06T09:55:03.000Z">1 year ago</time></span></p>
 *     <p data-e2eid="mod-tile-uploaded"><span><time datetime="2024-05-04T20:13:29.000Z">05 May 2024</time></span></p>
 *     <span class="sr-only">Updated since last downloaded </span>
 *     <span data-e2eid="mod-tile-update-available">Update available</span>
 *     <p data-e2eid="mod-tile-downloaded"><span class="sr-only">Downloaded </span></p>
 *   </div>
 *
 * 这里钉住两件事：
 *   ① 「有更新」只认站点标记，不拿时间自己比 —— 站点已经算好了自上次下载以来的变化
 *   ② 更新时间只认 datetime 属性：元素文本是相对时间，且实测与 datetime 并不对应
 */

interface TileSpec {
  modId: number;
  title: string;
  updatedAt: string;
  updatedText?: string;
  updateAvailable?: boolean;
  downloaded?: boolean;
}

function tile(spec: TileSpec): string {
  const updateBlock = spec.updateAvailable
    ? `<div class="absolute top-2.5 left-2.5 z-10 rounded bg-neutral-50 px-1.5 py-1 shadow-md"><span>
         <p class="text-body-sm flex items-center gap-x-1">
           <span class="sr-only">Updated since last downloaded </span>
           <span data-e2eid="mod-tile-update-available">Update available</span>
         </p>
       </span></div>`
    : '';
  const downloadedBlock = spec.downloaded
    ? `<p class="text-title-sm"><span class="sr-only">Downloaded </span></p>`
    : '';
  const downloadedMarker = spec.downloaded
    ? `<p data-e2eid="mod-tile-downloaded"><span class="sr-only">Downloaded </span></p>`
    : '';

  return `<div class="group/mod-tile flex min-h-108 flex-col rounded bg-surface-mid" data-e2eid="mod-tile">
    <div class="relative">
      <a href="https://www.nexusmods.com/samplegame/mods/${spec.modId}"><div class="group/image flex aspect-video"></div></a>
      ${updateBlock}${downloadedBlock}
    </div>
    <div class="flex grow flex-col px-3 pt-3 pb-5">
      <div class="space-y-1.5 pb-2">
        <a class="nxm-link" data-e2eid="mod-tile-title" href="https://www.nexusmods.com/samplegame/mods/${spec.modId}">${spec.title}</a>
      </div>
      <div class="flex flex-col space-y-0.5 py-2">
        <a class="nxm-link" data-e2eid="mod-tile-category" href="https://www.nexusmods.com/games/samplegame/mods?categoryName=Outfits">Outfits</a>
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
  it('只把站点标记了「有更新」的卡片算进更新列表', () => {
    renderTiles([
      { modId: 159, title: 'Sample Updated Outfit', updatedAt: '2025-11-06T09:55:03.000Z', updateAvailable: true },
      { modId: 906, title: 'Sample Downloaded Armor', updatedAt: '2024-05-04T20:13:29.000Z', downloaded: true },
    ]);

    const result = scanModTiles();
    expect(result.total).toBe(2);
    expect(result.downloaded).toBe(1);
    expect(result.updates.map((item) => item.modId)).toEqual([159]);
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

    const [update] = scanModTiles().updates;
    expect(update.updatedAt).toBe('2025-11-06T09:55:03.000Z');
    expect(update.updatedAt).not.toBe('1 year ago');
  });

  it('多个更新按更新时间从新到旧排，缺时间的排最后', () => {
    renderTiles([
      { modId: 1204, title: 'Older', updatedAt: '2024-01-02T00:00:00.000Z', updateAvailable: true },
      { modId: 159, title: 'Newest', updatedAt: '2025-11-06T09:55:03.000Z', updateAvailable: true },
    ]);
    document.body.insertAdjacentHTML('beforeend', tile({
      modId: 77,
      title: 'No Time',
      updatedAt: '',
      updateAvailable: true,
    }));

    expect(scanModTiles().updates.map((item) => item.modId)).toEqual([159, 1204, 77]);
  });

  it('标题、分类、跳转地址都按卡片取', () => {
    renderTiles([
      { modId: 159, title: 'Sample Updated Outfit', updatedAt: '2025-11-06T09:55:03.000Z', updateAvailable: true },
    ]);

    const [update] = scanModTiles().updates;
    expect(update.title).toBe('Sample Updated Outfit');
    expect(update.category).toBe('Outfits');
    expect(update.url).toBe('https://www.nexusmods.com/samplegame/mods/159');
  });

  it('判不出 modId 的卡片不计入更新，但仍算进卡片总数', () => {
    document.body.innerHTML = `<div class="mods-grid">
      <div data-e2eid="mod-tile">
        <span data-e2eid="mod-tile-update-available">Update available</span>
        <a data-e2eid="mod-tile-title" href="">没有链接的标题</a>
      </div>
    </div>`;

    const result = scanModTiles();
    expect(result.total).toBe(1);
    expect(result.updates).toEqual([]);
  });

  it('页面上没有卡片时返回空结果而不是抛错', () => {
    document.body.innerHTML = '<div class="mods-grid"></div>';
    expect(scanModTiles()).toEqual({ total: 0, downloaded: 0, updates: [] });
  });
});

describe('结果指纹', () => {
  it('卡片数量、已下载数、更新项任一变化都换指纹', () => {
    renderTiles([
      { modId: 159, title: 'Sample Updated Outfit', updatedAt: '2025-11-06T09:55:03.000Z', updateAvailable: true },
    ]);
    const before = signatureOf(scanModTiles());

    renderTiles([
      { modId: 159, title: 'Sample Updated Outfit', updatedAt: '2025-12-01T00:00:00.000Z', updateAvailable: true },
    ]);
    expect(signatureOf(scanModTiles())).not.toBe(before);
  });

  it('同样的卡片重复扫描指纹相同', () => {
    renderTiles([
      { modId: 159, title: 'Sample Updated Outfit', updatedAt: '2025-11-06T09:55:03.000Z', updateAvailable: true },
    ]);
    expect(signatureOf(scanModTiles())).toBe(signatureOf(scanModTiles()));
  });
});

describe('持续观察', () => {
  it('首次立即回调一次，DOM 变化后再回调', async () => {
    vi.useFakeTimers();
    renderTiles([
      { modId: 159, title: 'Sample Updated Outfit', updatedAt: '2025-11-06T09:55:03.000Z', updateAvailable: true },
    ]);

    const seen: number[] = [];
    const stop = watchListUpdates((result) => seen.push(result.total));
    expect(seen).toEqual([1]);

    // 新卡片进来：should 触发一次重扫
    document.body.insertAdjacentHTML(
      'beforeend',
      tile({ modId: 906, title: 'Sample Downloaded Armor', updatedAt: '2024-05-04T20:13:29.000Z', downloaded: true }),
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
    const stop = watchListUpdates((result) => seen.push(result.total));
    stop();

    document.body.insertAdjacentHTML(
      'beforeend',
      tile({ modId: 159, title: 'Late Tile', updatedAt: '2025-11-06T09:55:03.000Z', updateAvailable: true }),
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