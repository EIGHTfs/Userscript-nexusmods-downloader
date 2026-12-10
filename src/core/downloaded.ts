import { readJson, writeJson } from './storage';

/**
 * 「本机下载过」记录：fileId → 记录时间戳。
 *
 * 只存 fileId 与时间，不存文件名/大小 —— 那些都能从接口重新拿到，
 * 存下来要跟着接口一起更新，还容易和真实数据不一致。
 * 上限按「最旧淘汰」控制，避免长期使用后无限膨胀。
 */

export type DownloadedRecord = Record<string, number>;

const DOWNLOADED_KEY = 'downloaded';
/** 记录上限：够覆盖常见使用量，又不至于让一次读写变慢 */
const DOWNLOADED_MAX = 3000;

export function loadDownloaded(): DownloadedRecord {
  return readJson<DownloadedRecord>(DOWNLOADED_KEY, {});
}

export function isDownloaded(fileId: string | number): boolean {
  const id = String(fileId ?? '');
  if (!id) return false;
  return Object.prototype.hasOwnProperty.call(loadDownloaded(), id);
}

/** 记一笔；同一文件重复记只更新时间，不会重复占位 */
export function markDownloaded(fileId: string | number, now = Date.now()): void {
  const id = String(fileId ?? '');
  if (!id) return;
  const record = loadDownloaded();
  record[id] = now;
  writeJson(DOWNLOADED_KEY, pruneRecord(record));
}

export function unmarkDownloaded(fileId: string | number): void {
  const id = String(fileId ?? '');
  if (!id) return;
  const record = loadDownloaded();
  if (!Object.prototype.hasOwnProperty.call(record, id)) return;
  delete record[id];
  writeJson(DOWNLOADED_KEY, record);
}

/** 超出上限时按时间戳淘汰最旧的；返回是否发生过淘汰，便于日志里能看出来 */
function pruneRecord(record: DownloadedRecord): DownloadedRecord {
  const entries = Object.entries(record);
  if (entries.length <= DOWNLOADED_MAX) return record;

  const kept = entries
    .sort((left, right) => right[1] - left[1])
    .slice(0, DOWNLOADED_MAX);
  return Object.fromEntries(kept);
}

/** 给测试与「清空记录」入口用 */
export function pruneSize(): number {
  return DOWNLOADED_MAX;
}
