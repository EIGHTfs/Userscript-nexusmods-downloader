import { normalizeFileName } from '../core/url';

/**
 * 从文件页 DOM 读「哪些文件已经下载过」。
 *
 * 真实结构（取自站点页面的离线存档）：
 *
 *     <dt class="file-expander-header" data-id="1555">
 *       <p>Shadow_Ka skimpy</p>
 *       <i class="material-icons" title="You downloaded this mod file on 14 Jan 2024">cloud_download</i>
 *       <div class="file-download-stats ...">
 *         <ul class="stats"><li class="stat-downloaded">…</li></ul>
 *
 * 判据有两条，**优先用 fileId**：
 *   1. 文件行容器的 `data-id` 就是 fileId，行内出现下载图标或 `li.stat-downloaded` 即算已下载；
 *   2. 拿不到 fileId 时才退回文件名比对。
 *
 * 为什么必须优先 fileId：同一个 mod 可以有两个同名文件行（实测存档里 fileId 1555 与 41
 * 都叫 `Shadow_Ka skimpy`，站点只在 41 那行标了已下载）。按名字比对会把两行都标成已下载，
 * 用户看到的是「明明只下过旧版本，新版也显示已下载」。
 *
 * 两个坑（都踩过）：
 *   1. `li.stat-downloaded` 只在**文件行内**才表示「这个文件下过」；页面顶部另有一处
 *      mod 级统计栏（"Downloaded 3,099"），所以必须限定在带 `data-id` 的行内查。
 *   2. 不是每个 mod 都有逐文件标记：没下载过（或未登录）时页面上只有一句
 *      "You last downloaded a file from this mod on ..."，那是 mod 级的，不能拿来标单行。
 */

/** 逐文件标记：图标 title 含 downloaded（真实值是 "You downloaded this mod file on <日期>"） */
const DOWNLOADED_ICON = 'i.material-icons[title*="downloaded" i]';

/** 文件行：站点在文件行容器上带 data-id（值就是 fileId） */
const FILE_ROW = '[data-id]';

/** 行内的下载统计项（只在文件行内才代表「这个文件下过」） */
const ROW_STAT = '.stat-downloaded';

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

/**
 * 读页面上的「已下载」标记：fileId 集合 + 文件名集合。
 *
 * 两个集合都要，由 `matchDownloaded` 决定优先用哪个 —— 页面给了 fileId 就绝不能再按名字判。
 */
export function readDownloadedMarks(root: ParentNode = document): { ids: Set<string>; names: Set<string> } {
  const ids = new Set<string>();
  for (const row of root.querySelectorAll(FILE_ROW)) {
    const id = (row.getAttribute('data-id') ?? '').trim();
    // data-id 只认纯数字：站点别处也有 data-id（收藏、分页等），不要误收
    if (!/^\d+$/.test(id)) continue;
    const marked = Boolean(row.querySelector(DOWNLOADED_ICON)) || Boolean(row.querySelector(ROW_STAT));
    if (marked) ids.add(id);
  }
  return { ids, names: readDownloadedFileNames(root) };
}

/** 某个容器/行是否带「已下载」标记 */
export function isFileRowDownloaded(row: Element | null | undefined): boolean {
  if (!row) return false;
  if (row.matches(DOWNLOADED_ICON)) return true;
  return Boolean(row.querySelector(DOWNLOADED_ICON));
}

/**
 * 用文件名判断（只在拿不到 fileId 时用）。
 *
 * 必须是**归一化全等**：包含比对会把 `ModName` 与 `ModName Hotfix` 互相串标，
 * 反而制造「没下过也显示已下载」的假象。
 */
export function matchDownloadedByName(fileName: string, downloadedNames: Set<string>): boolean {
  const target = normalizeFileName(fileName);
  if (!target || !downloadedNames.size) return false;
  return downloadedNames.has(target);
}

/**
 * 判某个文件是否已下载过。
 *
 * 页面只要给了任何 fileId 标记，就只认 fileId —— 同名不同版本只有 fileId 分得开。
 */
export function matchDownloaded(
  file: { fileId: string; name: string },
  marks: { ids: Set<string>; names: Set<string> },
): boolean {
  if (marks.ids.size) return marks.ids.has(String(file.fileId));
  return matchDownloadedByName(file.name, marks.names);
}
