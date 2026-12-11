import { describe, expect, it } from 'vitest';
import { parsePageContext } from '../src/page/context';
import { ROUTE_POLL_MS, routeKey } from '../src/page/route-key';

/**
 * 路由键：决定「算不算换了一页」。
 *
 * 判错的代价很具体：该重挂时不重挂，面板会显示上一个 mod 的文件，
 * 用户点下载就下到别的 mod 去；不该重挂时反复重挂，面板闪烁、批量被打断。
 */

const keyOf = (href: string): string => routeKey(parsePageContext(href));

describe('路由键', () => {
  it('不同 mod 的详情页是不同的键（换 mod 必须重挂）', () => {
    const first = keyOf('https://www.nexusmods.com/snowbreakcontainmentzone/mods/897');
    const second = keyOf('https://www.nexusmods.com/snowbreakcontainmentzone/mods/898');
    expect(first).not.toBe(second);
  });

  it('同一个 mod 页刷新、带不同查询串时键不变（不该重挂）', () => {
    const plain = keyOf('https://www.nexusmods.com/snowbreakcontainmentzone/mods/897');
    const withQuery = keyOf('https://www.nexusmods.com/snowbreakcontainmentzone/mods/897?tab=files&sort=latest');
    expect(plain).toBe(withQuery);
  });

  it('不同游戏下的同名 modId 不会撞键（域名参与判定）', () => {
    const a = keyOf('https://www.nexusmods.com/gameone/mods/897');
    const b = keyOf('https://www.nexusmods.com/gametwo/mods/897');
    expect(a).not.toBe(b);
  });

  it('合集页按 slug 区分', () => {
    const a = keyOf('https://www.nexusmods.com/game/collections/abcde');
    const b = keyOf('https://www.nexusmods.com/game/collections/fghij');
    expect(a).not.toBe(b);
    expect(a).toContain('collection');
  });

  it('非 N 网页面统一为 none', () => {
    expect(keyOf('https://example.com/whatever')).toBe('none');
  });

  it('列表页与详情页是不同的键（从列表进详情要重挂）', () => {
    const list = keyOf('https://www.nexusmods.com/game/mods');
    const detail = keyOf('https://www.nexusmods.com/game/mods/897');
    expect(list).not.toBe(detail);
  });

  it('轮询间隔在合理区间（太短白跑、太长切换后反应慢）', () => {
    expect(ROUTE_POLL_MS).toBeGreaterThanOrEqual(500);
    expect(ROUTE_POLL_MS).toBeLessThanOrEqual(1500);
  });
});
