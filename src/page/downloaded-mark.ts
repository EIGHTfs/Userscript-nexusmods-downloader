import { normalizeFileName } from '../core/url';

/**
 * 从文件页 DOM 读「哪些文件已经下载过」。
 *
 * 真实结构（取自站点页面的离线存档）：
 *
 *     <p>Shadow_Ka skimpy</p>
 *     <i class="material-icons" title="You downloaded this mod file on 14 Jan 2024">cloud_download</i>
 *     <div class="file-download-stats ...">
 *
 * 也就是说：逐文件标记只体现在图标的 `title` 上，文件名在同一容器的 `<p>` 里。
 *
 * 两个坑（都踩过）：
 *   1. `li.stat-downloaded` 是 **mod 统计栏**（"Downloaded 3,099"），不是文件行。
 *      按它判断会把整个 mod 的下载量当成「某个文件已下载」。
 *   2. 不是每个 mod 都有逐文件标记：没下载过（或未登录）时页面上只有一句
 *      "You last downloaded a file from this mod on ..."，那是 mod 级的，不能拿来标单行。
 */

/** 逐文件标记：图标 title 含 downloaded（真实值是 "You downloaded this mod file on <日期>"） */
const DOWNLOADED_ICON = 'i.material-icons[title*="downloaded" i]';

/** 从图标所在位置往前找文件名 */
function nameOfIcon(icon: Element): string {
  // 图标紧跟在文件名 <p> 之后，优先取相邻兄弟；取不到再退回容器内的第一个 <p>
  const sibling = icon.previousElementSibling;
  if (sibling?.tagName === 'P') return (sibling.textContent ?? '').trim();
  const inContainer = icon.parentElement?.querySelector('p');
  return (inContainer?.textContent ?? '').trim();
}

/** 读出一组「已下载」的文件名（已归一化，便于与接口标题比对） */
export function readDownloadedFileNames(root: ParentNode = document): Set<string> {
  const names = new Set<string>();
  for (const icon of root.querySelectorAll(DOWNLOADED_ICON)) {
    const text = nameOfIcon(icon);
    if (text) names.add(normalizeFileName(text));
  }
  return names;
}

/** 某个容器/行是否带「已下载」标记 */
export function isFileRowDownloaded(row: Element | null | undefined): boolean {
  if (!row) return false;
  if (row.matches(DOWNLOADED_ICON)) return true;
  return Boolean(row.querySelector(DOWNLOADED_ICON));
}

/**
 * 用页面信号判断某个文件是否已下载过。
 *
 * 名字用「包含」比对：行里可能带版本后缀（`Some Mod 1.2`），而接口给的是干净标题；
 * 完全相等会把绝大多数漏掉。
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
