import { applyCharMap } from './filename-map';

/**
 * 归档目录：按「游戏名 / Mod 名」两级建目录。
 *
 * 与文件名的区别：目录名**不能有**路径分隔符和点结尾（会多建一层 / Windows 建不出来），
 * 也不保扩展名；长度上限比文件名短，因为要留出下面还有文件名和一串子目录的余地。
 *
 * 字符处理与文件名共用同一张映射表：游戏名里的 `Snowbreak: Containment Zone`
 * 会变成 `Snowbreak：Containment Zone`，比 `Snowbreak_ Containment Zone` 好看得多。
 */

/** 映射表没覆盖到的非法字符：目录名里连 `/` 都不许留，否则会多建一层 */
const RESIDUAL_FORBIDDEN = /[\x00-\x1F\\/:*?"<>|]/g;

/** 目录名长度上限：各系统整条路径都有限制，单段留 80 给文件名与子目录余地 */
const FOLDER_MAX_LENGTH = 80;

export function sanitizeFolderName(raw: string | null | undefined, fallback = ''): string {
  let name = applyCharMap(String(raw ?? ''))
    .replace(RESIDUAL_FORBIDDEN, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (name.length > FOLDER_MAX_LENGTH) {
    name = name.slice(0, FOLDER_MAX_LENGTH).replace(/[.\s]+$/g, '');
  }
  return name || fallback || 'unknown-mod';
}

/**
 * 拼出归档目录。
 *
 * 游戏名拿不到时只留 Mod 名一级，而不是塞个「未知游戏」——
 * 宁可层级少一层，也不要用户目录里出现一个没意义的中间层。
 */
export function archiveFolderPath(gameName: string | null | undefined, modFolder: string): string {
  const mod = sanitizeFolderName(modFolder, 'unknown-mod');
  const game = String(gameName ?? '').trim() ? sanitizeFolderName(gameName, '') : '';
  return game ? `${game}/${mod}` : mod;
}

/**
 * 合集根目录（不带 mod 层）。
 *
 * 合集的媒体图属于整份合集而不是某个 mod，落在这一层下面的 images/ 里。
 */
export function collectionRootPath(
  gameName: string | null | undefined,
  collectionName: string | null | undefined,
  revisionNumber: number,
): string {
  const collection = String(collectionName ?? '').trim()
    ? sanitizeFolderName(`${collectionName} r${revisionNumber || 1}`, '')
    : '';
  const game = String(gameName ?? '').trim() ? sanitizeFolderName(gameName, '') : '';
  return [game, collection].filter(Boolean).join('/');
}

/**
 * 合集归档目录：比零散下载多一层「合集名 r编号」。
 *
 * 为什么带编号：合集更新 revision 后，同一个 mod 指到的文件会换版本，
 * 不分开就会把 r1 和 r2 的文件混在一个目录里，事后分不清哪份是哪套组合。
 *
 * 合集名拿不到时退化成两级，不塞一个「未知合集」的中间层。
 */
export function collectionFolderPath(
  gameName: string | null | undefined,
  collectionName: string | null | undefined,
  revisionNumber: number,
  modFolder: string,
): string {
  const mod = sanitizeFolderName(modFolder, 'unknown-mod');
  const collection = String(collectionName ?? '').trim()
    ? sanitizeFolderName(`${collectionName} r${revisionNumber || 1}`, '')
    : '';
  const game = String(gameName ?? '').trim() ? sanitizeFolderName(gameName, '') : '';
  return [game, collection, mod].filter(Boolean).join('/');
}
