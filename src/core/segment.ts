/**
 * 分段续传的纯逻辑：算下一次请求哪一段、以及「到底是不是卡住了」。
 *
 * 为什么必须分段：File System Access 的写入句柄**只有 close() 才真正落盘**，
 * 中途 abort 或刷新会留下 0 字节文件。所以策略是「下一段 → 写完就 close」，
 * 每段落盘一次，最长丢失量就是一段。
 *
 * 为什么卡死判定要两个来源：读流的 reader.read() 返回的是「服务器推来的一块」，
 * 慢速链路上服务器可能几十秒才推一块 —— 只看它的返回值会把正常下载判成卡死。
 * 正确判据是「内存里收到的字节」和「磁盘上文件大小」取较大者，任一个在涨就不算卡。
 */

/** 每段目标大小：4MB 在局域网/普通宽带下都不算长，落盘频率与开销的折中 */
export const DEFAULT_SEGMENT_BYTES = 4 * 1024 * 1024;

/** 段最小长度：再小就退化成「每块都开一次写入句柄」，开销反而更大 */
export const MIN_SEGMENT_BYTES = 1 * 1024 * 1024;

/** 判定卡死的静默时长：慢速链路上 15 秒很容易误判，给到 30 秒 */
export const STALL_TIMEOUT_MS = 30_000;

/**
 * 看门狗检查间隔。
 *
 * 必须用独立定时器而不是「读完一块再判断」：`reader.read()` 在网络静默断流时
 * 可能永远不返回，基于读循环的判定一次都不会执行，表现为面板永远停在某个百分比、
 * 既不超时也不报错。定时器跑在事件循环里，才能主动掐断卡住的请求。
 */
export const STALL_CHECK_MS = 3_000;

/**
 * 时间阈值：距上次落盘超过这么久，就算没攒满一段也要落一次。
 *
 * 为什么需要它：4MB 在慢速链路（比如 15KB/s）要几分钟才凑满，
 * 只按体积分段的话，一次中断就会丢掉几分钟的进度。
 */
export const SEGMENT_TIME_MS = 180_000;

/**
 * 该不该把已写的内容落一次盘（close + 重开）。
 *
 * 三条规则：
 *   - 攒满一段 → 立刻落（快网速下主要靠这条，减少 close 次数）
 *   - 没攒够下限 → 不落（每次 close 都要 fsync，还要重开句柄，攒太少纯亏）
 *   - 攒够下限但已经等了足够久 → 落（慢网速下靠这条把中断损失压到几分钟以内）
 */
export function shouldFlushSegment(
  sinceCloseBytes: number,
  lastCloseAt: number,
  now: number,
  segmentBytes = DEFAULT_SEGMENT_BYTES,
): boolean {
  const since = Math.max(0, sinceCloseBytes);
  if (since >= Math.max(MIN_SEGMENT_BYTES, segmentBytes)) return true;
  if (since < MIN_SEGMENT_BYTES) return false;
  return now - lastCloseAt >= SEGMENT_TIME_MS;
}

/** HTTP Range 是闭区间（end 也包含），所以 end = start + 长度 - 1 */
export interface ByteRange {
  start: number;
  /** 包含在区间内 */
  end: number;
}

/**
 * 算下一段。
 * @returns 还有没下完的返回区间；已经下完或参数异常时返回 null
 */
export function nextRange(doneBytes: number, totalBytes: number, segmentBytes: number): ByteRange | null {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return null;
  const done = Math.max(0, Math.trunc(Number.isFinite(doneBytes) ? doneBytes : 0));
  if (done >= totalBytes) return null;

  const size = Math.max(MIN_SEGMENT_BYTES, Math.trunc(segmentBytes));
  const start = done;
  const end = Math.min(totalBytes - 1, start + size - 1);
  return { start, end };
}

/** 生成 Range 请求头；拿不到有效区间时返回空串，调用方据此退化成整文件请求 */
export function rangeHeader(range: ByteRange | null): string {
  if (!range) return '';
  return `bytes=${range.start}-${range.end}`;
}

/**
 * 按总大小调整段长：小于两段的文件不切，避免为一个小文件建多个写入句柄。
 * 大文件仍用 preferred，避免段数过多导致请求次数爆炸。
 */
export function effectiveSegmentBytes(totalBytes: number, preferred = DEFAULT_SEGMENT_BYTES): number {
  const preferredSize = Math.max(MIN_SEGMENT_BYTES, Math.trunc(preferred));
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return preferredSize;
  if (totalBytes <= preferredSize * 2) return Math.max(MIN_SEGMENT_BYTES, Math.trunc(totalBytes));
  return preferredSize;
}

/** 需要切成几段（用于日志与测试断言） */
export function segmentCount(totalBytes: number, segmentBytes: number): number {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return 0;
  const size = Math.max(MIN_SEGMENT_BYTES, Math.trunc(segmentBytes));
  return Math.ceil(totalBytes / size);
}

export interface StallState {
  /** 是否真的卡住（两个来源都没在涨，且超过静默时长） */
  stalled: boolean;
  /** 最新的推进时间：没卡住时会被刷新到 now，卡住时保持原值 */
  lastAdvanceAt: number;
  /** 当前认可进度（两个来源取大） */
  progress: number;
}

/**
 * 判断是否卡死。
 *
 * 两个来源取较大者：内存计数反映「服务器推过来的」，磁盘大小反映「已经落盘的」，
 * 任一在涨说明链路仍然活着 —— 只看其中一边都会误判。
 *
 * @param previousProgress 上一轮返回的 progress，用来判断这一轮有没有推进
 * @returns 新的进度与推进时间；判定卡住时把 stalled 置真，由调用方决定中断还是继续等
 */
export function resolveStall(
  previousProgress: number,
  bytesInMemory: number,
  bytesOnDisk: number,
  lastAdvanceAt: number,
  now: number,
  stallMs = STALL_TIMEOUT_MS,
): StallState {
  const progress = Math.max(0, Math.trunc(bytesInMemory || 0), Math.trunc(bytesOnDisk || 0));
  const advanced = progress > previousProgress;
  const lastAdvance = advanced ? now : lastAdvanceAt;
  return {
    stalled: !advanced && now - lastAdvance >= stallMs,
    lastAdvanceAt: lastAdvance,
    progress,
  };
}
