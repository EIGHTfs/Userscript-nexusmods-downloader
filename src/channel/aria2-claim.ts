import { normalizeFileName, parseCdnNameWithModId, parseNexusCdnUrl, parseNexusFileNameVersion } from '../core/url';
import type { Aria2Task } from './aria2-tasks';

/**
 * 认领 aria2 里的任务，把进度接回页面。
 *
 * 为什么需要：刷新页面后本地订阅表是空的，但 aria2 那边的下载还在跑。
 * 不认领的话界面一片空白，用户以为任务丢了，甚至再发一遍造成重复下载。
 *
 * 这里的匹配规则与跳过原因是照既有实现原样搬过来的，不重新设计：
 * 三级匹配、complete 单独补账、跳过原因分类计数。
 */

/** 认领时只关心这几个字段，调用方传文件列表即可 */
export interface ClaimFile {
  fileId: string;
  name: string;
  version: string;
  uri?: string;
  /**
   * 所属 mod。
   *
   * 合集里一个 mod 只有一个文件，modId 就是唯一键 —— 靠它认领最稳。
   * 用户可能下的是该 mod 的**另一个**文件（不是合集锁定的那个 fileId），
   * 这时文件名里的 fileId 与清单对不上，只有 modId 还对得上。
   */
  modId?: number;
}

export interface ClaimedTask {
  gid: string;
  fileId: string;
  status: string;
  /** 已完成但页面还不知道：调用方要补记「已下载」并点亮徽章 */
  completed: boolean;
  /** CDN 真名，状态行与命名兜底都用它 */
  fileName: string;
}

export interface ClaimSkipped {
  gid: string;
  reason: string;
}

export interface ClaimResult {
  claimed: ClaimedTask[];
  skipped: ClaimSkipped[];
}

/**
 * 按 CDN 文件名找出对应的 fileId（从严到宽）。
 *
 * 一级：用已知 modId 精确切出 fileId，直接对号（最可靠，不受版本写法影响）；
 * 二级：接口给的 uri 与文件名一致；
 * 三级：解析出的「标题 + 版本」与文件完全一致；
 * 四级：接口名是解析名的前缀且版本一致 —— 且必须唯一，
 *       同前缀的多个文件宁可认不出，也不能认错（认错会把进度画到别的文件上）。
 */
export function pickFileIdByUrl(files: ClaimFile[], fileName: string, modId?: string | number): string {
  const list = Array.isArray(files) ? files : [];
  const target = normalizeFileName(fileName);
  if (!list.length || !target) return '';

  // 一级：精确 fileId（modId 已知时最准）
  const precise = modId === undefined ? null : parseCdnNameWithModId(fileName, modId);
  if (precise) {
    const byId = list.find((file) => String(file.fileId) === precise.fileId);
    if (byId) return byId.fileId;
  }

  const sameAsUri = list.filter((file) => normalizeFileName(file.uri ?? '') === target);
  if (sameAsUri.length) return sameAsUri[0].fileId;

  const parsed = precise ?? parseNexusFileNameVersion(fileName, modId);
  if (!parsed) return '';

  const baseName = normalizeFileName(parsed.name);
  const sameNameVersion = list.filter(
    (file) => normalizeFileName(file.name) === baseName && String(file.version) === parsed.version,
  );
  if (sameNameVersion.length) return sameNameVersion[0].fileId;

  const prefixVersion = list.filter((file) => {
    const apiName = normalizeFileName(file.name);
    return Boolean(apiName) && baseName.startsWith(apiName) && String(file.version) === parsed.version;
  });
  if (prefixVersion.length === 1) return prefixVersion[0].fileId;
  return '';
}

/** 把活动任务匹配回当前文件列表；认不出的一律记账，不静默丢弃 */
export function claimTasks(input: {
  tasks: Aria2Task[];
  files: ClaimFile[];
  /**
   * 只认领属于这个 mod 的任务；**不传表示不过滤**。
   *
   * 合集页跨多个 mod，一个 modId 框不住整份清单，传 0 会把所有任务判成
   * 「不属于当前 mod」而全部丢掉（而且不报错）。这里用 undefined 表达「不过滤」，
   * 而不是拿 0 当哨兵值 —— 0 和「某个真实 modId」在类型上分不开。
   */
  modId?: string | number;
}): ClaimResult {
  const files = Array.isArray(input.files) ? input.files : [];
  const claimed: ClaimedTask[] = [];
  const skipped: ClaimSkipped[] = [];
  if (!files.length) return { claimed, skipped };

  const knownIds = new Set(files.map((file) => String(file.fileId)));

  for (const task of Array.isArray(input.tasks) ? input.tasks : []) {
    // 一个任务可能有多条源地址，取第一条即可判断归属
    const uri = task.files?.[0]?.uri ?? '';
    const parsed = parseNexusCdnUrl(uri);
    if (!parsed) {
      // 站点会给内容哈希直链（没有 mod/file 信息），这种只能靠落盘路径认，
      // 否则合集的每条任务都会被当成「不是 N 网 CDN 直链」丢掉
      const byPath = matchByPath(task, files);
      if (!byPath) {
        skipped.push({ gid: task.gid, reason: '不是 N 网 CDN 直链' });
        continue;
      }
      claimed.push({
        gid: task.gid,
        fileId: byPath,
        status: task.status,
        completed: task.status === 'complete',
        fileName: normalizeFileName(task.files?.[0]?.path ?? ''),
      });
      continue;
    }
    // 没给 modId 就是不限 mod（合集页）：归属靠下文的 knownIds 判，不会误认
    if (input.modId !== undefined && String(parsed.modId) !== String(input.modId)) {
      skipped.push({ gid: task.gid, reason: '不属于当前 mod' });
      continue;
    }
    let fileId = pickFileIdByUrl(files, parsed.fileName, parsed.modId);
    if (!fileId) {
      // 退一步按 modId 认：合集里一个 mod 只有一个文件，modId 唯一即可定；
      // 用户下的可能是该 mod 的另一个文件，文件名里的 fileId 与清单本来就不一致
      const sameMod = files.filter((file) => Number(file.modId) === Number(parsed.modId));
      if (sameMod.length === 1) fileId = sameMod[0].fileId;
    }
    if (!fileId) {
      skipped.push({ gid: task.gid, reason: '匹配不到 fileId' });
      continue;
    }
    if (!knownIds.has(String(fileId))) {
      skipped.push({ gid: task.gid, reason: '不在当前文件列表' });
      continue;
    }
    claimed.push({
      gid: task.gid,
      fileId,
      status: task.status,
      completed: task.status === 'complete',
      fileName: parsed.fileName,
    });
  }

  return { claimed, skipped };
}

/**
 * 直链解析不出 mod 信息时，用**落盘路径**兜底认。
 *
 * 站点现在会发内容哈希直链（`nexus-cdn.com/17/cd/25/<uuid>?md5=…`），末段是 UUID、
 * 没有 modId/fileId，靠 URL 永远认不出来。但落盘路径是我们自己定的：
 *   - 末段去扩展名：合集里等于「mod 名」，详情页里等于站点真文件名
 *   - 父目录名：合集里就是 mod 名
 * 两者任一对上就算命中。
 */
export function matchByPath(task: Aria2Task, files: ClaimFile[]): string {
  const path = task.files?.[0]?.path ?? '';
  if (!path) return '';

  const segments = path.split('/').filter(Boolean);
  const leaf = normalizeFileName(segments[segments.length - 1] ?? '');
  const parent = normalizeFileName(segments[segments.length - 2] ?? '');
  const stem = (value: string): string => value.replace(/\.[A-Za-z0-9]{1,8}$/, '');

  for (const file of files) {
    const name = normalizeFileName(file.name);
    if (!name) continue;
    if (stem(leaf) === stem(name)) return file.fileId;
    if (parent === name) return file.fileId;
  }
  return '';
}


/** 跳过原因归类计数：几十条明细直接铺在状态行里没人看得完 */
export function summarizeSkipReasons(skipped: ClaimSkipped[]): string {
  const counts = new Map<string, number>();
  for (const item of Array.isArray(skipped) ? skipped : []) {
    const reason = item?.reason || '未知原因';
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return [...counts.entries()].map(([reason, count]) => `${reason} ${count}`).join('、');
}

/** 回填结果：marked 需要写记录并点亮徽章，already 说明本来就记着（幂等） */
export interface BackfillResult {
  marked: string[];
  already: string[];
  skipped: ClaimSkipped[];
}

/**
 * 从 aria2 的「已完成」记录回填「已下载」标记。
 *
 * 为什么需要：任务一结束就离开活动列表，所以「关页面期间下完了」永远认领不到。
 * 这里扫最近一批已完成记录，把匹配得上的文件补记成已下载。
 *
 * 取记录的 offset 必须是**负数**：`tellStopped(0, n)` 拿到的是最早那批，
 * 要最近的必须从末尾倒数，否则补记的全是陈年旧账。
 */
export function backfillFromFinished(input: {
  /** aria2.tellStopped 的结果（最近一批） */
  tasks: Aria2Task[];
  files: ClaimFile[];
  modId: string | number;
  /** 本地是否已有该文件的下载记录 */
  isDownloaded: (fileId: string) => boolean;
}): BackfillResult {
  const result: BackfillResult = { marked: [], already: [], skipped: [] };
  const files = Array.isArray(input.files) ? input.files : [];
  if (!files.length) return result;

  const knownIds = new Set(files.map((file) => String(file.fileId)));
  const seen = new Set<string>();

  for (const task of Array.isArray(input.tasks) ? input.tasks : []) {
    // 只认完整结束的任务：中断与删除的不能标已下载（文件可能只写了一半）
    if (!task || task.status !== 'complete') continue;

    for (const taskFile of Array.isArray(task.files) ? task.files : []) {
      const uri = taskFile?.uri ?? '';
      const parsed = parseNexusCdnUrl(uri);
      if (!parsed) {
        result.skipped.push({ gid: task.gid, reason: '不是 N 网 CDN 直链' });
        continue;
      }
      if (String(parsed.modId) !== String(input.modId)) {
        result.skipped.push({ gid: task.gid, reason: '不属于当前 mod' });
        continue;
      }
      const fileId = pickFileIdByUrl(files, parsed.fileName, parsed.modId);
      if (!fileId || !knownIds.has(String(fileId))) {
        result.skipped.push({ gid: task.gid, reason: '文件列表里没有这个文件' });
        continue;
      }
      // 同一个文件可能出现在多条记录里（重下过），只处理一次
      if (seen.has(String(fileId))) continue;
      seen.add(String(fileId));

      if (input.isDownloaded(String(fileId))) {
        result.already.push(String(fileId));
        continue;
      }
      result.marked.push(String(fileId));
    }
  }

  return result;
}
