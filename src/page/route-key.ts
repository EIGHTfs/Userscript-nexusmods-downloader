import type { PageContext } from './context';

/**
 * 路由键：判断「当前页面算不算换了一页」。
 *
 * 判错会两种误伤：
 *   - 该重挂时不重挂 —— 面板还显示上一页的文件，点下载下到别的 mod 去；
 *   - 不该重挂时反复重挂 —— 面板闪烁，正在跑的批量队列被打断。
 *
 * 所以键里只放真正决定内容的东西：页面类型 + 域名 + 目标 id。
 * 查询串里的排序、页码这类不该参与，否则同一次浏览会被判成换页。
 */
export function routeKey(context: PageContext | null): string {
  if (!context) return 'none';
  if (context.mode === 'detail') return `detail:${context.domain}:${context.modId}`;
  if (context.mode === 'collection') return `collection:${context.domain}:${context.collectionSlug}`;
  return `${context.mode}:${context.domain}`;
}

/**
 * 站内跳转的监听方式。
 *
 * Next.js 用 history.pushState 换页，而 pushState **不会触发 popstate**，
 * 也没有跨版本可靠的路由事件可订阅；所以只能「popstate + 定时比对路由键」两条腿走路。
 * 800ms 是实测的折中：再短会白跑，再长切换后要等明显一下才刷新。
 */
export const ROUTE_POLL_MS = 800;
