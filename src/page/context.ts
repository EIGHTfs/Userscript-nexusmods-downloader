/**
 * 页面上下文：从 URL 判断当前是哪一页、属于哪个游戏与 mod。
 *
 * 纯函数（只吃 href 字符串），因为它决定「要不要挂面板、挂哪一份数据」，
 * 判错会导致在别的页面上下载到错误的 mod —— 这种错误最难在事后发现。
 */

export type PageMode = 'detail' | 'collection' | 'list' | 'search' | 'other';

export interface PageContext {
  mode: PageMode;
  /** 游戏域名，如 snowbreakcontainmentzone */
  domain: string;
  /** mod 详情页才有；其它页面为 0 */
  modId: number;
  /** 合集页才有 */
  collectionSlug: string;
}

const MOD_DETAIL_PATTERNS = [/^\/games\/([^/]+)\/mods\/(\d+)/, /^\/([^/]+)\/mods\/(\d+)/];
const COLLECTION_PATTERNS = [/^\/games\/([^/]+)\/collections\/([^/?#]+)/, /^\/([^/]+)\/collections\/([^/?#]+)/];
const LIST_PATTERNS = [/^\/games\/([^/]+)\/mods\/?$/, /^\/([^/]+)\/mods\/?$/];

/** 解析 URL；不是 N 网的页面返回 null，调用方据此什么都不做 */
export function parsePageContext(href: string): PageContext | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }

  // 本地回环仅用于端到端自测：带 mode 参数就按指定页面处理，带 modId 按详情页，
  // 都没有则 other。这段不影响线上判断（线上只看下面那条 nexusmods 域名分支）。
  if (/^(localhost|127\.0\.0\.1)$/i.test(url.hostname)) {
    const domain = url.searchParams.get('domain') || 'preview';
    const forcedMode = url.searchParams.get('mode');
    if (forcedMode === 'list') {
      return { mode: 'list', domain, modId: 0, collectionSlug: '' };
    }
    if (forcedMode === 'collection') {
      return {
        mode: 'collection',
        domain,
        modId: 0,
        collectionSlug: url.searchParams.get('slug') || '',
      };
    }
    const forcedModId = Number.parseInt(url.searchParams.get('modId') ?? '', 10);
    if (Number.isFinite(forcedModId) && forcedModId > 0) {
      return {
        mode: 'detail',
        domain,
        modId: forcedModId,
        collectionSlug: '',
      };
    }
    return { mode: 'other', domain: '', modId: 0, collectionSlug: '' };
  }

  if (!/(^|\.)nexusmods\.com$/i.test(url.hostname)) return null;

  const path = url.pathname;

  for (const pattern of MOD_DETAIL_PATTERNS) {
    const matched = pattern.exec(path);
    if (matched) {
      const modId = Number.parseInt(matched[2], 10);
      if (!Number.isFinite(modId) || modId <= 0) return null;
      return { mode: 'detail', domain: matched[1], modId, collectionSlug: '' };
    }
  }

  for (const pattern of COLLECTION_PATTERNS) {
    const matched = pattern.exec(path);
    if (matched) return { mode: 'collection', domain: matched[1], modId: 0, collectionSlug: matched[2] };
  }

  for (const pattern of LIST_PATTERNS) {
    const matched = pattern.exec(path);
    if (matched) return { mode: 'list', domain: matched[1], modId: 0, collectionSlug: '' };
  }

  if (/^\/search\/?$/.test(path) || path.startsWith('/search')) {
    return { mode: 'search', domain: '', modId: 0, collectionSlug: '' };
  }

  return { mode: 'other', domain: '', modId: 0, collectionSlug: '' };
}

/** 详情页才需要挂下载面板；其它页面连文件列表都拿不到 */
export function isModDetailPage(context: PageContext | null): context is PageContext {
  return !!context && context.mode === 'detail';
}
