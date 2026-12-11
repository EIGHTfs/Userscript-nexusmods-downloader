/**
 * 当前登录账号与其身份。
 *
 * 都从页面顶部导航取，而不是打接口：这些节点站点自己渲染好了，
 * 取它们比多发一次 GraphQL 便宜，也不会因为接口权限差异误判「未登录」。
 * 取不到就返回空值，由界面显示「未登录」——不要猜一个名字出来。
 */

/** 四档身份；配色由界面按档位取，识别逻辑只负责归档 */
export type ViewerRole = 'member' | 'supporter' | 'premium' | 'author';

export function pickViewerName(root: ParentNode = document): string {
  const node = root.querySelector('.user-profile-menu-username');
  if (!node) return '';
  const title = (node.getAttribute('title') ?? '').trim();
  const text = (node.textContent ?? '').trim();
  return title || text;
}

/** 身份原文（Member / Premium Member / Supporter …）；没有这个节点时返回空串 */
export function pickViewerRoleText(root: ParentNode = document): string {
  const node = root.querySelector('.user-profile-menu-role');
  return (node?.textContent ?? '').trim();
}

/**
 * 把身份原文归到四档。
 *
 * 用「包含」而不是全等：站点文案存在 Member / Premium Member / Supporter / Author 等变体，
 * 全等匹配会把绝大多数变体都漏成 member。
 * 判定顺序不能换：像「Premium Author」这种组合，premium 优先于 author。
 */
export function roleOf(roleText: string): ViewerRole {
  const text = String(roleText ?? '').toLowerCase();
  if (text.includes('premium')) return 'premium';
  if (text.includes('supporter')) return 'supporter';
  if (text.includes('author')) return 'author';
  return 'member';
}

/** 一次取齐：界面只关心「名字 + 档位」 */
export function pickViewer(root: ParentNode = document): { name: string; role: ViewerRole } {
  return { name: pickViewerName(root), role: roleOf(pickViewerRoleText(root)) };
}
