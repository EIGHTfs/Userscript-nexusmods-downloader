import { effectiveSegmentBytes, nextRange, rangeHeader, resolveStall, shouldFlushSegment, STALL_TIMEOUT_MS } from '../core/segment';
import { waitWhileHidden } from './pause-policy';

/**
 * 浏览器通道：用 File System Access 把文件直接写进「游戏名/Mod名」目录。
 *
 * 两条必须遵守的规则（旧实现踩过，重写不重踩）：
 *
 * 1. **写入句柄只有 close() 才真正落盘**。中途取消或刷新页面，文件可能是 0 字节。
 *    所以按段下载，每段写完立刻 close —— 最长丢失量是一段，而不是整个文件。
 * 2. **卡死判定不能只看读流**。reader.read() 返回的是「服务器推来的一块」，
 *    慢速链路上服务器可能几十秒才推一块，只看它会把正常下载判成卡死。
 *    判据是「内存收到字节」与「磁盘文件大小」取较大者，任一在涨就不算卡。
 */

export interface DownloadPlan {
  url: string;
  /** 相对归档根的目录，如「游戏名/Mod名」；空串表示直接放在根目录 */
  directoryPath: string;
  fileName: string;
  /** 提前知道的文件大小：能分段、能算进度；拿不到就退化成一次连续请求 */
  totalBytes?: number;
}

export interface DownloadHooks {
  /** done/total 都以字节为单位；total 可能未知（0） */
  onProgress?: (done: number, total: number) => void;
  /** 每次落盘后回调累计已写字节数：外层据此更新断点，不必自己推算 */
  onSegmentDone?: (writtenBytes: number) => void;
  signal?: AbortSignal;
  /** 判定卡死的静默时长，测试里可以缩短 */
  stallMs?: number;
}

export interface DownloadResult {
  fileName: string;
  bytesWritten: number;
  /** 实际切了几段，便于日志与排查 */
  segments: number;
  /**
   * 是否真的下完整了。
   *
   * 服务器提前断开时 written 会小于 total，此时**绝不能**让调用方当成成功：
   * 半截 zip 被标成已下载，用户解压才发现损坏，而且不会再下第二次。
   */
  complete: boolean;
}

/** 逐级取（必要时建）目录；路径里的空段会被忽略，所以 "a//b/" 与 "a/b" 等价 */
export async function ensureDirectory(
  root: FileSystemDirectoryHandle,
  directoryPath: string,
): Promise<FileSystemDirectoryHandle> {
  let current = root;
  const segments = directoryPath
    .split('/')
    .map((segment) => segment.trim())
    .filter(Boolean);
  for (const segment of segments) {
    current = await current.getDirectoryHandle(segment, { create: true });
  }
  return current;
}

/** 请求一段；服务器不支持 Range（返回 200）时由调用方决定降级 */
async function fetchSegment(url: string, range: ReturnType<typeof nextRange>, signal?: AbortSignal): Promise<Response> {
  const header = rangeHeader(range);
  const response = await fetch(url, {
    method: 'GET',
    // 鉴权信息在查询串里，不需要页面 cookie；
    // 旧实现带 credentials 去请求 CDN，被跨域策略挡下来过
    credentials: 'omit',
    headers: header ? { Range: header } : {},
    signal,
  });
  return response;
}

/**
 * 打开写入句柄并定位到偏移。
 *
 * `keepExistingData` 只在续写时开：从头写时不开它，可以让平台直接截断旧内容，
 * 省掉一次「先读旧数据再覆盖」的代价。
 */
async function openWritable(
  fileHandle: FileSystemFileHandle,
  offset: number,
): Promise<FileSystemWritableFileStream> {
  const writable = await fileHandle.createWritable({ keepExistingData: offset > 0 });
  if (offset > 0) await writable.seek(offset);
  return writable;
}

/** 把一段响应体写进文件句柄的指定偏移，按「体积或时间」双阈值落盘 */
async function writeSegment(
  fileHandle: FileSystemFileHandle,
  startOffset: number,
  body: ReadableStream<Uint8Array> | null,
  hooks: DownloadHooks,
  alreadyWritten: number,
  totalBytes: number,
): Promise<number> {
  if (!body) return 0;

  // 段内可能多次「落盘再重开」：体积攒满一段要落，慢速下等够时间也要落。
  // 句柄按需重开：落盘后若后面没有数据了，不该白开一个再关掉。
  const targetSegmentBytes = effectiveSegmentBytes(totalBytes || 0);
  let writable: FileSystemWritableFileStream | null = await openWritable(fileHandle, startOffset);

  const reader = body.getReader();
  let segmentBytes = 0;
  let sinceClose = 0;
  let lastCloseAt = Date.now();
  let lastAdvanceAt = Date.now();
  let previousProgress = alreadyWritten;

  try {
    for (;;) {
      hooks.signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;

      if (!writable) {
        writable = await openWritable(fileHandle, startOffset + segmentBytes);
        sinceClose = 0;
        lastCloseAt = Date.now();
      }

      // 类型层面：TS 认为 Uint8Array 的 buffer 可能是 SharedArrayBuffer，
      // 而写入句柄只接受 ArrayBuffer 支持的视图；运行时这里就是普通 Uint8Array
      await writable.write(value as unknown as FileSystemWriteChunkType);
      segmentBytes += value.byteLength;
      sinceClose += value.byteLength;

      if (shouldFlushSegment(sinceClose, lastCloseAt, Date.now(), targetSegmentBytes)) {
        // 落盘后立刻把偏移交出去，外层据此更新断点；下一块数据到了再重开句柄
        await writable.close();
        writable = null;
        hooks.onSegmentDone?.(alreadyWritten + segmentBytes);
      }

      const inMemory = alreadyWritten + segmentBytes;
      let stall = resolveStall(previousProgress, inMemory, 0, lastAdvanceAt, Date.now(), hooks.stallMs ?? STALL_TIMEOUT_MS);
      if (stall.stalled) {
        // 内存看着没动，但磁盘可能还在涨：read() 按服务器分块返回，块内到达的字节感知不到。
        // 判死之前必须核实一次磁盘，否则会把正常慢速下载误杀（旧实现踩过这个坑）。
        const onDisk = (await fileHandle.getFile()).size;
        stall = resolveStall(
          previousProgress,
          inMemory,
          onDisk,
          lastAdvanceAt,
          Date.now(),
          hooks.stallMs ?? STALL_TIMEOUT_MS,
        );
      }
      previousProgress = stall.progress;
      lastAdvanceAt = stall.lastAdvanceAt;
      if (stall.stalled) {
        throw new Error('下载中断：长时间没有数据（已落盘的部分会保留）');
      }
      hooks.onProgress?.(inMemory, totalBytes);
    }
  } finally {
    // 无论成功、取消还是抛错都 close：已写进去的字节必须先落盘，
    // 否则文件停在 0 字节，下次续传也无从下手
    if (writable) await writable.close();
    reader.releaseLock();
  }

  return segmentBytes;
}

/** 下载一个文件到指定目录 */
export async function downloadToFolder(
  root: FileSystemDirectoryHandle,
  plan: DownloadPlan,
  hooks: DownloadHooks = {},
): Promise<DownloadResult> {
  const directory = await ensureDirectory(root, plan.directoryPath);
  const fileHandle = await directory.getFileHandle(plan.fileName, { create: true });

  /** 响应头里的总长度优先于接口值：接口可能过时（mod 更新后文件大小变了） */
  const totalFromResponse = (response: Response): number => {
    const range = /bytes\s+\d+-\d+\/(\d+)/i.exec(response.headers.get('content-range') ?? '');
    if (range) return Number.parseInt(range[1], 10) || 0;
    const length = Number.parseInt(response.headers.get('content-length') ?? '', 10);
    return Number.isFinite(length) ? length : 0;
  };

  /**
   * 收尾：0 字节必须删掉、残缺必须报错。
   *
   * 服务器提前断开时如果照常返回，半截 zip 会被当成已下载，
   * 用户解压才发现损坏、而且不会再下第二次 —— 这条判断是数据正确性的底线。
   */
  const finalize = async (writtenBytes: number, total: number, segmentCount: number): Promise<DownloadResult> => {
    if (writtenBytes <= 0) {
      await directory.removeEntry(plan.fileName).catch(() => undefined);
      throw new Error('下载内容为空（0 字节），已删除空文件');
    }
    const complete = total > 0 ? writtenBytes >= total : true;
    if (!complete) {
      throw new Error(`下载不完整（${writtenBytes} / ${total} 字节），可重试续传`);
    }
    return { fileName: plan.fileName, bytesWritten: writtenBytes, segments: segmentCount, complete };
  };

  // 拿不到总大小时不分段：Range 需要终点，未知长度只能一次连续请求
  const planTotal = plan.totalBytes && plan.totalBytes > 0 ? plan.totalBytes : 0;
  if (!planTotal) {
    const response = await fetchSegment(plan.url, null, hooks.signal);
    if (!response.ok) throw new Error(`下载失败：HTTP ${response.status}`);
    const total = totalFromResponse(response);
    const written = await writeSegment(fileHandle, 0, response.body, hooks, 0, total);
    return finalize(written, total, 1);
  }

  const segmentBytes = effectiveSegmentBytes(planTotal);
  // 续传起点以磁盘实际大小为准（旧实现 resolveResumeState 的做法）：
  // 记录可能落后于磁盘，磁盘大小不会骗人；文件不存在时 getFile() 抛错，按 0 处理
  const existingFile = await fileHandle.getFile().catch(() => null);
  let written = Math.min(existingFile?.size ?? 0, planTotal);
  let totalBytes = planTotal;
  // 先报一次起点：续传时从已有进度开始，新下载从 0 开始
  hooks.onProgress?.(written, totalBytes);
  let segments = 0;

  for (;;) {
    hooks.signal?.throwIfAborted();
    // 切到后台就等回前台再继续：段边界是最安全的暂停点（当前段已落盘，进度不丢）
    await waitWhileHidden(hooks.signal);
    const range = nextRange(written, totalBytes, segmentBytes);
    if (!range) break;

    const response = await fetchSegment(plan.url, range, hooks.signal);
    if (response.status !== 206) {
      // 服务器不理 Range：这条 URL 只能整取，退化成一次连续下载
      if (response.status === 200) {
        const total = totalFromResponse(response);
        const whole = await writeSegment(fileHandle, 0, response.body, hooks, 0, total);
        return finalize(whole, total, 1);
      }
      throw new Error(`下载失败：HTTP ${response.status}`);
    }

    // 服务器给的总长更可信：接口值可能过时，以它为准重算分段
    const serverTotal = totalFromResponse(response);
    if (serverTotal > 0 && serverTotal !== totalBytes) totalBytes = serverTotal;

    const got = await writeSegment(fileHandle, range.start, response.body, hooks, written, totalBytes);
    if (got === 0) break;
    written += got;
    segments += 1;
    hooks.onProgress?.(written, totalBytes);
  }

  return finalize(written, totalBytes, segments);
}
