import { describe, expect, it, vi } from 'vitest';
import { isModDetailPage, parsePageContext } from '../src/page/context';
import {
  MOD_FILES_QUERY,
  createGqlTransport,
  fetchModFiles,
  normalizeModFiles,
} from '../src/page/gql';

describe('页面上下文', () => {
  it('识别详情页的两种 URL 形态', () => {
    expect(parsePageContext('https://www.nexusmods.com/snowbreakcontainmentzone/mods/906')).toMatchObject({
      mode: 'detail',
      domain: 'snowbreakcontainmentzone',
      modId: 906,
    });
    expect(parsePageContext('https://www.nexusmods.com/games/snowbreakcontainmentzone/mods/906')).toMatchObject({
      mode: 'detail',
      domain: 'snowbreakcontainmentzone',
      modId: 906,
    });
  });

  it('带尾巴路径也认（文件页、tab 都能落到同一个 mod）', () => {
    expect(parsePageContext('https://www.nexusmods.com/snowbreakcontainmentzone/mods/906?tab=files')).toMatchObject({
      mode: 'detail',
      modId: 906,
    });
    expect(parsePageContext('https://www.nexusmods.com/snowbreakcontainmentzone/mods/906/images')).toMatchObject({
      mode: 'detail',
      modId: 906,
    });
  });

  it('合集页与列表页分别识别', () => {
    expect(
      parsePageContext('https://www.nexusmods.com/games/snowbreakcontainmentzone/collections/abc123'),
    ).toMatchObject({ mode: 'collection', collectionSlug: 'abc123' });
    expect(parsePageContext('https://www.nexusmods.com/snowbreakcontainmentzone/mods')).toMatchObject({
      mode: 'list',
      domain: 'snowbreakcontainmentzone',
    });
  });

  it('搜索页与其它页面分开，避免在无关页面上误挂面板', () => {
    expect(parsePageContext('https://www.nexusmods.com/search/?keyword=abc')?.mode).toBe('search');
    expect(parsePageContext('https://www.nexusmods.com/')?.mode).toBe('other');
  });

  it('非 N 网站点返回 null，构造不出上下文的输入也返回 null', () => {
    expect(parsePageContext('https://example.com/snowbreakcontainmentzone/mods/906')).toBeNull();
    expect(parsePageContext('不是 URL')).toBeNull();
  });

  it('modId 非法时不当作详情页（否则会拿 0 去查文件）', () => {
    // 仍然是 N 网站点内的页面，所以归为 other 而不是 null：
    // null 表示「不是本站」，other 表示「本站但不需要处理」，两者语义不同
    const context = parsePageContext('https://www.nexusmods.com/snowbreakcontainmentzone/mods/abc');
    expect(context?.mode).toBe('other');
    expect(isModDetailPage(context)).toBe(false);
  });

  it('站点实际使用的两种地址都能认出来', () => {
    // 列表页：新式路径 + 排序与翻页参数
    expect(
      parsePageContext('https://www.nexusmods.com/games/snowbreakcontainmentzone/mods?sort=updatedAt&page=10'),
    ).toMatchObject({ mode: 'list', domain: 'snowbreakcontainmentzone' });

    // 合集页：末尾带 /mods 标签段，合集标识在中间
    expect(
      parsePageContext('https://www.nexusmods.com/games/skyrimspecialedition/collections/vmsfa4/mods'),
    ).toMatchObject({ mode: 'collection', domain: 'skyrimspecialedition', collectionSlug: 'vmsfa4' });
  });

  it('合集页不会被当成详情页或列表页', () => {
    const context = parsePageContext(
      'https://www.nexusmods.com/games/skyrimspecialedition/collections/vmsfa4/mods',
    );
    expect(context?.mode).toBe('collection');
    expect(isModDetailPage(context)).toBe(false);
  });

  it('只有详情页才需要挂面板', () => {
    expect(isModDetailPage(parsePageContext('https://www.nexusmods.com/x/mods/1'))).toBe(true);
    expect(isModDetailPage(parsePageContext('https://www.nexusmods.com/x/mods'))).toBe(false);
    expect(isModDetailPage(null)).toBe(false);
  });

  it('本地回环按 ?mode= 声明页面类型（端到端自测通道）', () => {
    expect(parsePageContext('http://127.0.0.1:5173/list-e2e.html?mode=list&domain=samplegame')).toMatchObject({
      mode: 'list',
      domain: 'samplegame',
    });
    expect(
      parsePageContext('http://127.0.0.1:5173/x.html?mode=collection&domain=samplegame&slug=vmsfa4'),
    ).toMatchObject({ mode: 'collection', domain: 'samplegame', collectionSlug: 'vmsfa4' });
    // 没声明就是 other：本地随便一个页面不该被当成站内列表页去扫卡片
    expect(parsePageContext('http://127.0.0.1:5173/index.html')).toMatchObject({ mode: 'other' });
  });
});

describe('文件列表归一化', () => {
  it('字符串数字转 number，缺 fileId 的条目丢弃', () => {
    const files = normalizeModFiles([
      { fileId: '2092', name: 'Mods', version: '1', sizeInBytes: '18874368', category: 'MAIN', primary: 1 },
      { name: '没有 id' },
      null,
    ]);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({
      fileId: '2092',
      name: 'Mods',
      version: '1',
      sizeInBytes: 18874368,
      category: 'MAIN',
      primary: true,
    });
  });

  it('非数组输入返回空，不抛错', () => {
    expect(normalizeModFiles(null)).toEqual([]);
    expect(normalizeModFiles({})).toEqual([]);
  });
});

describe('取文件列表', () => {
  it('用 ModFiles operationName 并带上 mod/游戏标识', async () => {
    const transport = vi.fn(async () => ({ modFiles: [{ fileId: '1', name: 'a', version: '1', sizeInBytes: 10 }] }));
    const files = await fetchModFiles(transport, 906, '5577');

    expect(transport).toHaveBeenCalledTimes(1);
    const [query, variables, operationName] = transport.mock.calls[0] as unknown as [string, Record<string, string>, string];
    expect(query).toBe(MOD_FILES_QUERY);
    expect(variables).toEqual({ modId: '906', gameId: '5577' });
    expect(operationName).toBe('ModFiles');
    expect(files[0].fileId).toBe('1');
  });

  it('缺 mod 或游戏标识时直接报错，不发请求', async () => {
    const transport = vi.fn();
    await expect(fetchModFiles(transport, 0, '5577')).rejects.toThrow(/缺少/);
    expect(transport).not.toHaveBeenCalled();
  });

  it('HTTP 失败与 GraphQL errors 都要转成可读错误', async () => {
    const makeResponse = (init: { ok: boolean; status: number; json: () => Promise<unknown> }) =>
      init as unknown as Response;

    const failing = createGqlTransport({
      fetchImpl: async () => makeResponse({ ok: false, status: 401, json: async () => ({}) }),
    });
    await expect(failing('q', {}, 'op')).rejects.toThrow(/HTTP 401/);

    const withErrors = createGqlTransport({
      fetchImpl: async () =>
        makeResponse({ ok: true, status: 200, json: async () => ({ errors: [{ message: '需要登录' }] }) }),
    });
    await expect(withErrors('q', {}, 'op')).rejects.toThrow(/需要登录/);
  });

  it('传输实现带上 operationName 头与 cookie，并且打到真实端点', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ data: { ok: 1 } }),
    }));
    const transport = createGqlTransport({ fetchImpl: fetchImpl as unknown as typeof fetch });
    await transport('query Q { x }', { a: 1 }, 'Q');

    const [endpoint, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    // 必须是独立子域的绝对地址：写成同源相对路径会 404（站点上没这个路径）
    expect(endpoint).toBe('https://api.nexusmods.com/v2/graphql');
    expect(endpoint.startsWith('https://')).toBe(true);
    expect((init.headers as Record<string, string>)['x-graphql-operationname']).toBe('Q');
    expect(init.credentials).toBe('include');
  });
});
