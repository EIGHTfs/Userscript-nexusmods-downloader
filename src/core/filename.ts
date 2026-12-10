import { applyCharMap } from './filename-map';

/**
 * 磁盘文件名的清理。
 *
 * 与目录名的区别：文件名要**保住扩展名**，长度超限时截的是主干，
 * 否则截到 `.z` 这种残尾会让 aria2 / 浏览器都认不出类型。
 *
 * 字符处理分两步：先按 filename-map 的映射表换成「更好看」的替代字符
 * （例如 `Re: xxx` 里的 `: ` 换成全角冒号），表里没覆盖到的再统一下划线兜底。
 */

/** 映射表没覆盖到的非法字符：控制字符与各系统的保留符号，一律下划线 */
const RESIDUAL_FORBIDDEN = /[\x00-\x1F\\/:*?"<>|]/g;

/** 文件名总长度上限：避开各系统的单段限制，同时给扩展名留位置 */
const FILE_NAME_MAX_LENGTH = 120;

export function sanitizeFileName(raw: string | null | undefined, fallback?: string): string {
  const name = applyCharMap(String(raw ?? ''))
    .replace(RESIDUAL_FORBIDDEN, '_')
    // 映射表把不少符号换成了空格，连续空白折叠一下，否则会出现 `a  b  .zip`
    .replace(/\s+/g, ' ')
    .trim();

  let trimmed = name;
  if (trimmed.length > FILE_NAME_MAX_LENGTH) {
    const dotIndex = trimmed.lastIndexOf('.');
    const extension = dotIndex > 0 ? trimmed.slice(dotIndex) : '';
    trimmed = trimmed.slice(0, FILE_NAME_MAX_LENGTH - extension.length) + extension;
  }
  return trimmed || fallback || 'file.zip';
}
