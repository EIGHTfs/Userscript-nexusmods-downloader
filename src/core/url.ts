/**
 * N 网 URL 与文件名的解析。
 *
 * 这些函数必须**纯**（不碰 DOM、不读全局状态）：下载通道、aria2 匹配、回填
 * 三处都要用同一套判断，口径一旦分叉就会出现「网页上认得出、aria2 认不出」。
 * 纯函数也才能在 Node 里直接单测，不必起浏览器。
 */

/** 从 URL 里取文件名（已 decode） */
export function fileNameFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname.split('/').filter(Boolean);
    const last = segments[segments.length - 1] ?? '';
    return decodeURIComponent(last);
  } catch {
    return '';
  }
}

export interface NexusCdnUrlParts {
  gameId: string;
  modId: string;
  fileName: string;
}

/**
 * 解析 N 网 CDN 直链。
 *
 * 形如 https://files.nexus-cdn.com/{gameId}/{modId}/{encoded-file-name}?md5=…&expires=…
 * 鉴权信息在查询串里，所以判「是不是同一个文件」只能靠路径末段，不能带查询串。
 */
export function parseNexusCdnUrl(url: string): NexusCdnUrlParts | null {
  const raw = String(url ?? '');
  const matched = /nexus-cdn\.com\/(\d+)\/(\d+)\//i.exec(raw);
  if (!matched) return null;
  return {
    gameId: matched[1],
    modId: matched[2],
    fileName: fileNameFromUrl(raw),
  };
}

export interface ParsedFileVersion {
  name: string;
  version: string;
}

/**
 * 从文件名里解出「文件显示名 + 版本」。
 *
 * 站点命名的尾巴是 `-<modId>-<version>-<时间戳>.<ext>`。没有 modId 可用时退回
 * 「任意数字段当锚点」，但仍按最短名字切 —— 否则名字自带的数字会被吃进版本里。
 */
export function parseNexusFileNameVersion(
  fileName: string,
  modId?: string | number,
): ParsedFileVersion | null {
  const withoutExt = String(fileName ?? '').replace(/\.[a-z0-9]{1,8}$/i, '');
  const digitsModId = String(modId ?? '').replace(/\D/g, '');
  const anchor = digitsModId ? `-(${digitsModId})-` : '-(\\d+)-';
  const matched = new RegExp(`^(.*?)${anchor}(\\d+(?:-\\d+)*)-(\\d{9,})$`).exec(withoutExt);
  if (!matched) return null;
  return {
    name: matched[1],
    version: matched[3].split('-').join('.'),
  };
}

/** 归一化文件名：压缩空白、统一小写，用于「这两个名字是不是同一个」的比较 */
export function normalizeFileName(raw: string): string {
  return String(raw ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * 取扩展名（含点）；拿不到返回空串。
 *
 * 用于补全那些「站点标题不带扩展名」的文件名：落盘时没有扩展名，
 * 双击解压/打开都不认，属于必须补的一环。
 */
export function extensionOf(value: string): string {
  const leaf = String(value ?? '').split(/[?#]/)[0].split('/').pop() ?? '';
  const matched = /\.([A-Za-z0-9]{1,8})$/.exec(leaf);
  return matched ? `.${matched[1].toLowerCase()}` : '';
}
