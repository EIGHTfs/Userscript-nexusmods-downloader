/**
 * 取 CDN 直链。
 *
 * 接口给的文件地址是「文件详情页」，不是能直接下载的 CDN 链接，必须换一次。
 * 两条路，顺序不能反：
 *
 *   1. 站点自己的生成接口（快、直接返回 URL）
 *   2. 失败就打开文件页 HTML 里取 data-download-url（慢，但接口改版时还能活）
 *
 * 这条路上会遇到的失败不是「出了 bug」，而是站点在明确告诉你状态：
 * 未登录、限流、Cloudflare 校验、没有权限。所以错误必须带**可判别的码**，
 * 上层据此给用户不同指引，而不是统一显示「下载失败」。
 *
 * 注意错误用 code 字段判别，不要用 instanceof —— 跨 realm（页面上下文与沙箱）
 * 时 instanceof 会失效，这类错误会被漏判成别的类型。
 */

import { parseRetryAfterMs } from '../core/retry-after';

export type DownloadUrlErrorCode =
  | 'NO_GAME'
  | 'AUTH'
  | 'FORBIDDEN'
  | 'RATE_LIMIT'
  | 'CLOUDFLARE'
  | 'NO_URL'
  | 'NETWORK'
  | 'API';

export class DownloadUrlError extends Error {
  readonly code: DownloadUrlErrorCode;
  /**
   * 站点在 `Retry-After` 里给出的等待时长（毫秒）。
   *
   * 只有限流类错误会带；调用方可以据此安排冷却，也让提示能说清「多少秒后再试」。
   */
  readonly retryAfterMs: number;

  constructor(code: DownloadUrlErrorCode, message: string, retryAfterMs = 0) {
    super(message);
    this.name = 'DownloadUrlError';
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

/** 站点自己的「生成下载链接」接口 */
const GENERATE_PATH = '/Core/Libs/Common/Managers/Downloads?GenerateDownloadUrl';
/** 回退时打开的文件页；nmm=1 让站点按「管理器要下载」的形态渲染，HTML 里才带直链 */
const FILE_PAGE_PATH = (domain: string, modId: number, fileId: string): string =>
  `/${encodeURIComponent(domain)}/mods/${modId}?tab=files&file_id=${encodeURIComponent(fileId)}&nmm=1`;

/** 页面里取出来的链接常带转义：\/ 、&amp; 、\u0026 都要还原，否则请求会 404 */
export function decodeDownloadUrl(raw: string): string {
  return String(raw ?? '')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&')
    .replace(/&#38;/g, '&')
    .replace(/\\u0026/gi, '&');
}

/**
 * 从文件页 HTML 里取直链。
 * 多个模式依次尝试：站点不同版本用的写法不一样，只认一种会在改版后断掉。
 */
export function extractDownloadUrl(html: string): string {
  const patterns = [
    /const downloadUrl\s*=\s*['"]([^'"]+)['"]/,
    /id="slowDownloadButton"[^>]*data-download-url="([^"]+)"/,
    /data-download-url\s*=\s*["']([^"']+)["']/,
    /href\s*=\s*["'](nxm:\/\/[^"']+)["']/i,
  ];
  for (const pattern of patterns) {
    const matched = pattern.exec(html);
    if (matched?.[1]) return decodeDownloadUrl(matched[1]);
  }
  return '';
}

export interface ResolveDeps {
  fetchImpl?: typeof fetch;
  /** 重试前的等待；测试里可换成零延迟 */
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** 第一步：走站点接口 */
export async function generateDownloadUrl(
  deps: ResolveDeps,
  fileId: string,
  gameId: string,
): Promise<string> {
  const doFetch = deps.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await doFetch(GENERATE_PATH, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: `fid=${encodeURIComponent(fileId)}&game_id=${encodeURIComponent(gameId)}`,
    });
  } catch {
    throw new DownloadUrlError('NETWORK', '网络错误，无法连接 Nexus');
  }

  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new DownloadUrlError('FORBIDDEN', '没有下载权限（登录失效、需要 Premium，或作者未开放该文件）');
    }
    if (response.status === 429) {
      // 站点的 Retry-After 要么是秒数要么是 HTTP-date，解析出来既能提示也能安排冷却
      // 头部读不到不算错误：某些环境/桩响应没有 headers，此时按「没有提示」处理
      const retryAfterMs = parseRetryAfterMs(response.headers?.get?.('retry-after'));
      throw new DownloadUrlError(
        'RATE_LIMIT',
        retryAfterMs
          ? `请求过于频繁，站点已限流（建议 ${Math.ceil(retryAfterMs / 1000)} 秒后再试）`
          : '请求过于频繁，站点已限流',
        retryAfterMs,
      );
    }
    throw new DownloadUrlError('API', `生成下载链接失败（HTTP ${response.status}）`);
  }

  let payload: { url?: unknown } | null;
  try {
    payload = (await response.json()) as { url?: unknown } | null;
  } catch {
    throw new DownloadUrlError('API', '接口返回的不是有效 JSON');
  }

  const url = String(payload?.url ?? '');
  if (!url) throw new DownloadUrlError('API', '接口没有返回下载地址');
  return url;
}

export interface ResolveParams {
  domain: string;
  modId: number;
  fileId: string;
  gameId: string;
}

/**
 * 两步解析：先接口，再文件页。
 *
 * 接口失败不一定致命（站点改版、接口临时抽风），所以仍要试文件页；
 * 文件页给出「未登录/限流/Cloudflare」这类明确状态时，这些码优先于接口错误，
 * 因为它们对用户更有指导意义。
 */
export async function resolveDownloadUrl(deps: ResolveDeps, params: ResolveParams): Promise<string> {
  if (!params.gameId) throw new DownloadUrlError('NO_GAME', '缺少游戏标识，无法换下载地址');

  let apiError: DownloadUrlError | null = null;
  try {
    return await generateDownloadUrl(deps, params.fileId, params.gameId);
  } catch (error) {
    apiError = error as DownloadUrlError;
    if (apiError.code === 'NETWORK') {
      await (deps.sleep ?? defaultSleep)(800);
      try {
        return await generateDownloadUrl(deps, params.fileId, params.gameId);
      } catch (retryError) {
        apiError = retryError as DownloadUrlError;
      }
    }
  }

  const doFetch = deps.fetchImpl ?? fetch;
  let status = 0;
  let html = '';
  /** 限流时站点给的等待时长：留到 try 外面用，因为它要拼进错误信息 */
  let retryAfterMs = 0;
  try {
    const response = await doFetch(FILE_PAGE_PATH(params.domain, params.modId, params.fileId), {
      credentials: 'include',
    });
    status = response.status;
    if (response.status === 429) retryAfterMs = parseRetryAfterMs(response.headers?.get?.('retry-after'));
    html = response.ok ? await response.text() : '';
  } catch {
    throw new DownloadUrlError('NETWORK', '网络错误，无法打开文件页');
  }

  if (!html) {
    if (status === 429) {
      throw new DownloadUrlError(
        'RATE_LIMIT',
        retryAfterMs
          ? `请求过于频繁，站点已限流（建议 ${Math.ceil(retryAfterMs / 1000)} 秒后再试）`
          : '请求过于频繁，站点已限流',
        retryAfterMs,
      );
    }
    if (status === 401 || status === 403) {
      throw new DownloadUrlError('FORBIDDEN', '没有下载权限（登录失效、需要 Premium，或作者未开放该文件）');
    }
    // 接口错误往往比「HTTP 200 但空内容」更有信息量，优先把它抛出去
    if (apiError) throw apiError;
    throw new DownloadUrlError('API', `文件页返回空内容（HTTP ${status}）`);
  }

  if (html.includes('class="replaced-login-link"')) {
    throw new DownloadUrlError('AUTH', '请先登录 Nexus Mods 账号');
  }
  if (html.includes('Just a moment')) {
    throw new DownloadUrlError('CLOUDFLARE', '触发了 Cloudflare 校验，请手动打开该文件页完成校验后再试');
  }
  if (html.includes('temporarily suspended')) {
    throw new DownloadUrlError('RATE_LIMIT', '站点临时限制了下载，请稍后再试');
  }

  const url = extractDownloadUrl(html);
  if (!url) {
    if (apiError) throw apiError;
    throw new DownloadUrlError('NO_URL', '未取到下载地址（该文件可能需要手动确认或 Premium）');
  }
  return url;
}
