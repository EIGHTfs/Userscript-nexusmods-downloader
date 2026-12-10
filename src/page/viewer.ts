/**
 * 当前登录账号。
 *
 * 从页面顶部导航取，而不是打接口：这个节点站点自己渲染好了，
 * 取它比多发一次 GraphQL 便宜，也不会因为接口权限差异误判「未登录」。
 * 取不到就返回空串，由界面显示「未登录」——不要猜一个名字出来。
 */
export function pickViewerName(root: ParentNode = document): string {
  const node = root.querySelector('.user-profile-menu-username');
  if (!node) return '';
  const title = (node.getAttribute('title') ?? '').trim();
  const text = (node.textContent ?? '').trim();
  return title || text;
}
