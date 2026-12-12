import { describe, expect, it } from 'vitest';
import { type GqlTransport, fetchCollection } from '../src/page/gql';

/**
 * 合集清单解析。
 *
 * 响应结构照接口实测返回写：合集页那张表里没有 modId，清单只能从这里来，
 * 所以字段映射错一个，下载就会指到错的 mod 或错的版本。
 */

/** 真实响应（数量与页面「模组 7」一致；这里只留三条，字段原样） */
const REAL_RESPONSE = {
  collectionRevision: {
    modCount: 7,
    revisionNumber: 1,
    totalSize: 910370000,
    collection: { id: 566251, name: 'Just Body Physics', slug: 'vmsfa4' },
    modFiles: [
      {
        optional: false,
        fileId: 124617,
        file: {
          name: 'FNIS Behavior SE 7_6',
          sizeInBytes: '3749077',
          mod: { modId: 3038, name: 'Fores New Idles in Skyrim SE - FNIS SE', game: { id: '1704', name: 'Skyrim Special Edition' } },
        },
      },
      {
        optional: false,
        fileId: 489053,
        file: {
          name: "Caliente's Beautiful Bodies Enhancer CBBE - v2.0.3",
          sizeInBytes: '497918478',
          mod: { modId: 198, name: "Caliente's Beautiful Bodies Enhancer -CBBE-", game: { id: '1704', name: 'Skyrim Special Edition' } },
        },
      },
      {
        optional: true,
        fileId: 842905,
        file: {
          name: 'BodySlide and Outfit Studio - v6.2.0',
          sizeInBytes: '38859254',
          mod: { modId: 600100, name: 'BodySlide and Outfit Studio', game: { id: '1704', name: 'Skyrim Special Edition' } },
        },
      },
    ],
  },
};

function stubOf(response: unknown): GqlTransport {
  return async () => response;
}

describe('合集清单', () => {
  it('合集名、编号、mod 数量与总体积都从 revision 取', async () => {
    const detail = await fetchCollection(stubOf(REAL_RESPONSE), 'vmsfa4', 'skyrimspecialedition');
    expect(detail.collectionName).toBe('Just Body Physics');
    expect(detail.collectionSlug).toBe('vmsfa4');
    expect(detail.revisionNumber).toBe(1);
    expect(detail.modCount).toBe(7);
    expect(detail.totalSize).toBe(910370000);
  });

  it('每个文件带上自己的 modId，换直链时才不会指错 mod', async () => {
    const detail = await fetchCollection(stubOf(REAL_RESPONSE), 'vmsfa4', 'skyrimspecialedition');
    expect(detail.files.map((file) => [file.modId, file.fileId])).toEqual([
      [3038, '124617'],
      [198, '489053'],
      [600100, '842905'],
    ]);
  });

  it('游戏 id 与游戏名从文件里带出来，省掉再查一次游戏', async () => {
    const detail = await fetchCollection(stubOf(REAL_RESPONSE), 'vmsfa4', 'skyrimspecialedition');
    expect(detail.gameId).toBe('1704');
    expect(detail.gameName).toBe('Skyrim Special Edition');
  });

  it('可选文件标记保留下来，供界面标注', async () => {
    const detail = await fetchCollection(stubOf(REAL_RESPONSE), 'vmsfa4', 'skyrimspecialedition');
    expect(detail.files.map((file) => file.optional)).toEqual([false, false, true]);
  });

  it('缺 collection 时用 slug 兜底，不显示空名字', async () => {
    const detail = await fetchCollection(
      stubOf({ collectionRevision: { ...REAL_RESPONSE.collectionRevision, collection: null } }),
      'vmsfa4',
      'skyrimspecialedition',
    );
    expect(detail.collectionName).toBe('vmsfa4');
  });

  it('接口没给总体积时按各文件大小求和', async () => {
    const detail = await fetchCollection(
      stubOf({ collectionRevision: { ...REAL_RESPONSE.collectionRevision, totalSize: null } }),
      'vmsfa4',
      'skyrimspecialedition',
    );
    expect(detail.totalSize).toBe(3749077 + 497918478 + 38859254);
  });

  it('缺 modId 的条目跳过，不让它变成指错 mod 的下载', async () => {
    const detail = await fetchCollection(
      stubOf({
        collectionRevision: {
          ...REAL_RESPONSE.collectionRevision,
          modFiles: [
            { optional: false, fileId: 1, file: { name: 'x', sizeInBytes: '1', mod: { modId: null, name: 'Broken' } } },
            REAL_RESPONSE.collectionRevision.modFiles[0],
          ],
        },
      }),
      'vmsfa4',
      'skyrimspecialedition',
    );
    expect(detail.files.map((file) => file.fileId)).toEqual(['124617']);
  });

  it('一个文件都没有时抛错，而不是给出一份空清单', async () => {
    await expect(
      fetchCollection(
        stubOf({ collectionRevision: { ...REAL_RESPONSE.collectionRevision, modFiles: [] } }),
        'vmsfa4',
        'skyrimspecialedition',
      ),
    ).rejects.toThrow('合集里没有可下载的文件');
  });

  it('合集不存在时抛错', async () => {
    await expect(fetchCollection(stubOf({ collectionRevision: null }), 'vmsfa4', 'skyrimspecialedition')).rejects.toThrow(
      '未找到合集：vmsfa4',
    );
  });
});

/**
 * 合集媒体图。
 *
 * 实测两个合集的条数与页面「View all (N)」完全一致：
 *   Just Body Physics（Skyrim）→ 5
 *   Stardew Parade: Year One r21（Stardew Valley，322 个 mod）→ 6
 * media 是 union（CollectionImage / CollectionVideo），视频没有 url，要跳过。
 */
describe('合集媒体图', () => {
  const withMedia = (media: unknown[], tileUrl: string | null) => ({
    collectionRevision: {
      ...REAL_RESPONSE.collectionRevision,
      collection: {
        ...REAL_RESPONSE.collectionRevision.collection,
        media,
        tileImage: tileUrl ? { url: tileUrl } : null,
      },
    },
  });

  it('按接口顺序取原图，封面垫在最后', async () => {
    const detail = await fetchCollection(
      stubOf(
        withMedia(
          [
            { url: 'https://media.nexusmods.com/e/f/a.png', order: 'qzzzzz' },
            { url: 'https://media.nexusmods.com/3/7/b.webp', order: 'vhzzzz' },
          ],
          'https://media.nexusmods.com/8/3/cover.webp',
        ),
      ),
      'vmsfa4',
      'skyrimspecialedition',
    );
    expect(detail.imageUrls).toEqual([
      'https://media.nexusmods.com/e/f/a.png',
      'https://media.nexusmods.com/3/7/b.webp',
      'https://media.nexusmods.com/8/3/cover.webp',
    ]);
  });

  it('视频条目（union 里没有 url）被跳过', async () => {
    const detail = await fetchCollection(
      stubOf(
        withMedia(
          [{ url: 'https://media.nexusmods.com/e/f/a.png' }, { id: 'video-1', title: '预览视频' }, { url: '' }],
          null,
        ),
      ),
      'vmsfa4',
      'skyrimspecialedition',
    );
    expect(detail.imageUrls).toEqual(['https://media.nexusmods.com/e/f/a.png']);
  });

  it('没有媒体图时只留封面；连封面都没有就返回空数组', async () => {
    const onlyCover = await fetchCollection(
      stubOf(withMedia([], 'https://media.nexusmods.com/8/3/cover.webp')),
      'vmsfa4',
      'skyrimspecialedition',
    );
    expect(onlyCover.imageUrls).toHaveLength(1);

    const none = await fetchCollection(stubOf(withMedia([], null)), 'vmsfa4', 'skyrimspecialedition');
    expect(none.imageUrls).toEqual([]);
  });

  it('封面与媒体图重复时不重复计一次', async () => {
    const same = 'https://media.nexusmods.com/e/f/same.png';
    const detail = await fetchCollection(stubOf(withMedia([{ url: same }], same)), 'vmsfa4', 'skyrimspecialedition');
    expect(detail.imageUrls).toEqual([same]);
  });
});
