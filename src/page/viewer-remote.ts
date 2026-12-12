/**
 * 当前账号的公共入口。
 *
 * 站点有两套 header：老站页面（`/<游戏>/mods/<id>`）把用户名直接渲染在 DOM 里；
 * 新站页面（`/games/...`）只有头像，名字要点开菜单才出现。所以先读 DOM，
 * 读不到再用头像地址里的 memberId 去接口反查 —— 两条路都失败才算未登录。
 *
 * 调用方只需要「名字 + 档位」，不关心是哪种页面。
 */

import { type GqlTransport, fetchViewer } from './gql';
import { type ViewerRole, pickViewer, pickViewerMemberId, roleOfMembershipRoles } from './viewer';

export interface ResolvedViewer {
  name: string;
  role: ViewerRole;
}

export async function resolveViewer(transport: GqlTransport): Promise<ResolvedViewer> {
  const local = pickViewer();
  if (local.name) return local;

  const memberId = pickViewerMemberId();
  if (!memberId) return local;

  try {
    const user = await fetchViewer(transport, memberId);
    return { name: user.name, role: roleOfMembershipRoles(user.membershipRoles, user.roles) };
  } catch {
    // 账号信息拿不到不该挡住文件列表：徽章退回「未登录」，其余功能照常
    return local;
  }
}
