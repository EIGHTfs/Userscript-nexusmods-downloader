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

/**
 * 账号头像里带的 memberId。
 *
 * 新站头部（`/games/...` 那些页面）不再渲染用户名，只有头像，名字要点开菜单才出现；
 * 但头像地址始终是 `avatars.nexusmods.com/<memberId>/100`，用它反查比展开菜单干净。
 * 新老站都有这个头像节点，所以这一条两种页面通用。
 */
const AVATAR_MEMBER_ID = /avatars\.nexusmods\.com\/(\d+)\//i;

export function pickViewerMemberId(root: ParentNode = document): number {
  const image = root.querySelector(
    'button#profile-menu img, .user-profile-menu-info img.profile-pic, img[data-testid="profile-image"]',
  );
  const matched = AVATAR_MEMBER_ID.exec(image?.getAttribute('src') ?? '');
  return matched ? Number.parseInt(matched[1], 10) : 0;
}

/**
 * 把接口给的身份数组归到四档。
 *
 * 站点在接口里用的是小写枚举（`member` / `premium` …），作者身份另在 `roles` 里；
 * 判定顺序与 DOM 那条一致：组合身份里 premium 优先。
 */
export function roleOfMembershipRoles(membershipRoles: unknown, roles: unknown = []): ViewerRole {
  const all = [...(Array.isArray(membershipRoles) ? membershipRoles : []), ...(Array.isArray(roles) ? roles : [])]
    .map((entry) => String(entry ?? '').toLowerCase())
    .filter(Boolean);
  if (all.some((entry) => entry.includes('premium'))) return 'premium';
  if (all.some((entry) => entry.includes('supporter'))) return 'supporter';
  if (all.some((entry) => entry.includes('author'))) return 'author';
  return 'member';
}
