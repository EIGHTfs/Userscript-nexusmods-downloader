import { effectiveSegmentBytes, nextRange, rangeHeader, resolveStall, STALL_TIMEOUT_MS } from '../core/segment';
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
  signal?: AbortSignal;
  /** 判定卡死的静默时长，测试里可以缩短 */
  stallMs?: number;
}

export interface DownloadResult {
  fileName: string;
  bytesWritten: number;
  /** 实际切了几段，便于日志与排查 */
  segments: number;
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

/** 把一段响应体写进文件句柄的指定偏移，写完立刻 close 落盘 */
async function writeSegment(
  fileHandle: FileSystemFileHandle,
  startOffset: number,
  body: ReadableStream<Uint8Array> | null,
  hooks: DownloadHooks,
  alreadyWritten: number,
  totalBytes: number,
): Promise<number> {
  if (!body) return 0;

  const writable = await fileHandle.createWritable({ keepExistingData: true });
  await writable.seek(startOffset);

  const reader = body.getReader();
  let segmentBytes = 0;
  let lastAdvanceAt = Date.now();
  let previousProgress = alreadyWritten;

  try {
    for (;;) {
      hooks.signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;

      // 类型层面：TS 认为 Uint8Array 的 buffer 可能是 SharedArrayBuffer，
      // 而写入句柄只接受 ArrayBuffer 支持的视图；运行时这里就是普通 Uint8Array
      await writable.write(value as unknown as FileSystemWriteChunkType);
      segmentBytes += value.byteLength;

      const inMemory = alreadyWritten + segmentBytes;
      // 磁盘大小作为第二个来源：段内其实还没 close，所以这里通常靠内存计数
      const stall = resolveStall(previousProgress, inMemory, inMemory, lastAdvanceAt, Date.now(), hooks.stallMs ?? STALL_TIMEOUT_MS);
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
    await writable.close();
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

  // 拿不到总大小时不分段：Range 需要终点，未知长度只能一次连续请求
  const totalBytes = plan.totalBytes && plan.totalBytes > 0 ? plan.totalBytes : 0;
  if (!totalBytes) {
    const response = await fetchSegment(plan.url, null, hooks.signal);
    if (!response.ok) throw new Error(`下载失败：HTTP ${response.status}`);
    const written = await writeSegment(fileHandle, 0, response.body, hooks, 0, 0);
    return { fileName: plan.fileName, bytesWritten: written, segments: 1 };
  }

  const segmentBytes = effectiveSegmentBytes(totalBytes);
  let written = 0;
  let segments = 0;

  hooks.onProgress?.(0, totalBytes);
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
        const whole = await writeSegment(fileHandle, 0, response.body, hooks, 0, totalBytes);
        return { fileName: plan.fileName, bytesWritten: whole, segments: 1 };
      }
      throw new Error(`下载失败：HTTP ${response.status}`);
    }

    const got = await writeSegment(fileHandle, range.start, response.body, hooks, written, totalBytes);
    if (got === 0) break;
    written += got;
    segments += 1;
    hooks.onProgress?.(written, totalBytes);
  }

  return { fileName: plan.fileName, bytesWritten: written, segments };
}
