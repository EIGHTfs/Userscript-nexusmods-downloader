import { normalizeFileName } from '../core/url';

/**
 * 从文件页 DOM 读「哪些文件已经下载过」。
 *
 * 为什么需要：本地记录只记「这台机器用这个脚本下过的」，换设备/清过存储就没了；
 * 站点自己在文件行上标了「已下载」，两者互补才准确。
 *
 * 站点给两种信号，任一命中即算：
 *   1. 行容器带 `stat-downloaded` 类；
 *   2. 行内有 `material-icons` 且 title 含 downloaded。
 * 文件行本身**没有 fileId**，只有文件名，所以只能按名字回匹配。
 */

/** 行内有这个图标就说明下载过（站点用 title 标注，不是文本） */
const DOWNLOADED_ICON = 'i.material-icons[title*="downloaded" i]';

/** 单个文件行是否已被标记为下载过 */
export function isFileRowDownloaded(row: Element | null | undefined): boolean {
  if (!row) return false;
  if (row.classList.contains('stat-downloaded')) return true;
  return Boolean(row.querySelector(DOWNLOADED_ICON));
}

/**
 * 读出一组「已下载」的文件名（已归一化）。
 *
 * 只扫 `li`：站点的文件列表是 li 结构，扫全页会把侧栏、推荐位里的文字也吃进来。
 */
export function readDownloadedFileNames(root: ParentNode = document): Set<string> {
  const names = new Set<string>();
  for (const row of root.querySelectorAll('li')) {
    if (!isFileRowDownloaded(row)) continue;
    // 文件名在行内的 <p> 里
    const text = (row.querySelector('p')?.textContent ?? '').trim();
    if (!text) continue;
    names.add(normalizeFileName(text));
  }
  return names;
}

/**
 * 用页面信号判断某个文件是否已下载过。
 *
 * 名字用「包含」比对：行里可能带版本后缀（`Some Mod 1.2`），
 * 而接口给的是干净标题；完全相等会把绝大多数漏掉。
 */
export function matchDownloadedByName(fileName: string, downloadedNames: Set<string>): boolean {
  const target = normalizeFileName(fileName);
  if (!target || !downloadedNames.size) return false;
  if (downloadedNames.has(target)) return true;
  for (const name of downloadedNames) {
    if (name.includes(target) || target.includes(name)) return true;
  }
  return false;
}
