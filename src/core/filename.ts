/**
 * 磁盘文件名的清理。
 *
 * 与目录名的区别：文件名要**保住扩展名**，长度超限时截的是主干，
 * 否则截到 `.z` 这种残尾会让 aria2 / 浏览器都认不出类型。
 */

/** 文件名里一个都不许留的字符（含路径分隔符，否则会写到别的目录去） */
const FILE_NAME_FORBIDDEN = /[\x00-\x1F\\/:*?"<>|]/g;

/** 文件名总长度上限：避开各系统的单段限制，同时给扩展名留位置 */
const FILE_NAME_MAX_LENGTH = 120;

export function sanitizeFileName(raw: string | null | undefined, fallback?: string): string {
  const name = String(raw ?? '').replace(FILE_NAME_FORBIDDEN, '_').trim();
  let trimmed = name;
  if (trimmed.length > FILE_NAME_MAX_LENGTH) {
    const dotIndex = trimmed.lastIndexOf('.');
    const extension = dotIndex > 0 ? trimmed.slice(dotIndex) : '';
    trimmed = trimmed.slice(0, FILE_NAME_MAX_LENGTH - extension.length) + extension;
  }
  return trimmed || fallback || 'file.zip';
}
