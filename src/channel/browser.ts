import { effectiveSegmentBytes, nextRange, rangeHeader, shouldFlushSegment, STALL_CHECK_MS, STALL_TIMEOUT_MS } from '../core/segment';
import { waitWhileHidden } from './pause-policy';

/** 停滞中断的错误文案：上层按这段文字判定「可重试」，别改字 */
export const STALL_MESSAGE = '下载中断：长时间没有数据（已落盘的部分会保留）';

/** 行内进度刷新的最小间隔：每一块数据都刷一次 DOM，在手机上会把面板拖卡 */
const PROGRESS_THROTTLE_MS = 500;

/**
 * 浏览器通道：用 File System Access 把文件直接写进「游戏名/Mod名」目录。
 *
 * 两条必须遵守的规则：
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
  /** 一次尝试失败、准备重试前回调；用于把「正在重试」写到界面上 */
  onRetry?: (attempt: number, maxAttempts: number, reason: string) => void;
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
    // 带凭据去请求 CDN 会被跨域策略挡下（CDN 返回 `*` 时不允许带凭据的请求）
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

/**
 * 把一段响应体写进文件句柄的指定偏移，按「体积或时间」双阈值落盘。
 *
 * 看门狗（watchdog）在这里而不是调用方：它必须独立于读循环，
 * 否则 `read()` 挂起时永远判不出来。停滞时调用 onStall 去掐断底层请求。
 */
async function writeSegment(
  fileHandle: FileSystemFileHandle,
  startOffset: number,
  body: ReadableStream<Uint8Array> | null,
  hooks: DownloadHooks,
  alreadyWritten: number,
  totalBytes: number,
  onStall: () => void,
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
  const stallMs = hooks.stallMs ?? STALL_TIMEOUT_MS;
  let stalled = false;

  const watchdog = setInterval(() => {
    if (stalled || Date.now() - lastAdvanceAt < stallMs) return;
    // 先核实磁盘再判死：读流按服务器分块返回，块内到达的字节在内存计数里看不到
    void fileHandle
      .getFile()
      .then((file) => {
        const onDisk = Number(file.size) || 0;
        if (onDisk > alreadyWritten + segmentBytes) {
          lastAdvanceAt = Date.now();
          return;
        }
        stalled = true;
        onStall();
      })
      .catch(() => {
        stalled = true;
        onStall();
      });
  }, STALL_CHECK_MS);

  try {
    for (;;) {
      hooks.signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;      if (!value) continue;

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
      lastAdvanceAt = Date.now();

      if (shouldFlushSegment(sinceClose, lastCloseAt, Date.now(), targetSegmentBytes)) {
        // 落盘后立刻把偏移交出去，外层据此更新断点；下一块数据到了再重开句柄
        await writable.close();
        writable = null;
        hooks.onSegmentDone?.(alreadyWritten + segmentBytes);
      }

      hooks.onProgress?.(alreadyWritten + segmentBytes, totalBytes);
    }
  } catch (error) {
    // 看门狗主动 abort 时 reader 抛的是 AbortError。这是「卡住」而不是「主动取消」，
    // 必须换成中文的可重试错误：上层对 AbortError 一律判不可重试，卡死就再也不会自动重来
    if (stalled && (error as Error | null)?.name === 'AbortError') throw new Error(STALL_MESSAGE);
    throw error;
  } finally {
    clearInterval(watchdog);
    // 无论成功、取消还是抛错都 close：已写进去的字节必须先落盘，
    // 否则文件停在 0 字节，下次续传也无从下手
    if (writable) {
      try {
        await writable.close();
      } catch {
        // close 失败（配额/权限）不该掩盖真正的错误原因，交给上层按原错误处理
      }
    }
    reader.releaseLock();
  }

  if (stalled) throw new Error(STALL_MESSAGE);
  return segmentBytes;
}

/** 下载一个文件到指定目录 */
export async function downloadToFolder(
  root: FileSystemDirectoryHandle,
  plan: DownloadPlan,
  hooks: DownloadHooks = {},
): Promise<DownloadResult> {
  const directory = await ensureDirectory(root, plan.directoryPath);

  /**
   * 文件句柄延迟到真要写的时候才创建。
   *
   * 「先建文件再发请求」会在失败时（403、断网、主动取消）留下一个 0 字节的同名空壳，
   * 目录里越攒越多；先拿到 ok 响应再建，失败路径上根本不会有文件。
   */
  let fileName = plan.fileName;
  /** 现有的同名文件：可能是上次的残件，也可能是用户自己的同名文件 */
  let fileHandle: FileSystemFileHandle | null = await directory.getFileHandle(fileName).catch(() => null);
  const ensureHandle = async (): Promise<FileSystemFileHandle> => {
    if (!fileHandle) fileHandle = await directory.getFileHandle(fileName, { create: true });
    return fileHandle;
  };
  /**
   * 同名冲突时换一个名字，绝不覆盖、也绝不冒充完成。
   *
   * 磁盘上已有不小于总长的同名文件，说明它不是本次的残件（残件必然小于总长），
   * 而是另一个版本或用户自己的文件：拿它当续传基点会「一次请求都不发就报已保存」。
   */
  const uniquifyName = async (base: string): Promise<string> => {
    const dot = base.lastIndexOf('.');
    const stem = dot > 0 ? base.slice(0, dot) : base;
    const extension = dot > 0 ? base.slice(dot) : '';
    for (let index = 1; index <= 99; index += 1) {
      const candidate = `${stem} (${index})${extension}`;
      const taken = await directory.getFileHandle(candidate).then(() => true).catch(() => false);
      if (!taken) return candidate;
    }
    return `${stem} (${Date.now()})${extension}`;
  };

  /**
   * 响应里的**可信**总长度。
   *
   * 关键区分：206（分段）响应的 `content-length` 是**本段长度**，不是文件总长——
   * 拿它当总长会把 15.9MB 的文件算成 4MB，于是下完第一段就判「100% 完成」。
   * 只有 `content-range: bytes 0-4194303/15872000` 末尾那段才是总长；
   * 整取（200）时 `content-length` 才等于总长。
   */
  const totalFromResponse = (response: Response): number => {
    const contentRange = response.headers.get('content-range') ?? '';
    const rangeTotal = /bytes\s+\d+-\d+\/(\d+)/i.exec(contentRange);
    if (rangeTotal) return Number.parseInt(rangeTotal[1], 10) || 0;
    if (response.status === 200) {
      const length = Number.parseInt(response.headers.get('content-length') ?? '', 10);
      return Number.isFinite(length) ? length : 0;
    }
    // 206 且没有 content-range：总长未知，宁可不覆盖调用方给的接口值
    return 0;
  };

  /**
   * 进度节流：每一块数据都刷一次 DOM，在手机上会把面板拖卡。
   * 末帧必须放行，否则进度条会停在 99% 而不是 100%。
   */
  let lastProgressAt = 0;
  const reportHooks: DownloadHooks = {
    ...hooks,
    onProgress: (done, total) => {
      const now = Date.now();
      const finished = total > 0 && done >= total;
      if (!finished && now - lastProgressAt < PROGRESS_THROTTLE_MS) return;
      lastProgressAt = now;
      hooks.onProgress?.(done, total);
    },
  };

  /**
   * 收尾：0 字节必须删掉、残缺必须报错。
   *
   * 服务器提前断开时如果照常返回，半截 zip 会被当成已下载，
   * 用户解压才发现损坏、而且不会再下第二次 —— 这条判断是数据正确性的底线。
   */
  const finalize = async (writtenBytes: number, total: number, segmentCount: number): Promise<DownloadResult> => {
    if (writtenBytes <= 0) {
      await directory.removeEntry(fileName).catch(() => undefined);
      throw new Error('下载内容为空（0 字节），已删除空文件');
    }
    const complete = total > 0 ? writtenBytes >= total : true;
    if (!complete) {
      throw new Error(`下载不完整（${writtenBytes} / ${total} 字节），可重试续传`);
    }
    return { fileName, bytesWritten: writtenBytes, segments: segmentCount, complete };
  };

  // 拿不到总大小时不分段：Range 需要终点，未知长度只能一次连续请求
  const planTotal = plan.totalBytes && plan.totalBytes > 0 ? plan.totalBytes : 0;
  if (!planTotal) {
    const controller = new AbortController();
    const signal = hooks.signal ? AbortSignal.any([hooks.signal, controller.signal]) : controller.signal;
    const response = await fetchSegment(plan.url, null, signal);
    if (!response.ok) throw new Error(`下载失败：HTTP ${response.status}`);
    const total = totalFromResponse(response);
    // 响应 ok 了才建文件：前面的失败分支不会留下空壳
    const handle = await ensureHandle();
    const written = await writeSegment(handle, 0, response.body, reportHooks, 0, total, () => controller.abort());
    return finalize(written, total, 1);
  }

  const segmentBytes = effectiveSegmentBytes(planTotal);
  // 续传起点以磁盘实际大小为准：记录可能落后于磁盘，磁盘大小不会骗人
  const existingFile = fileHandle ? await fileHandle.getFile().catch(() => null) : null;
  const existingSize = existingFile?.size ?? 0;
  if (existingSize > 0 && existingSize >= planTotal) {
    // 同名文件不小于总长：不是本次残件，换个名字重下，别覆盖也别谎报完成
    fileName = await uniquifyName(plan.fileName);
    fileHandle = null;
  }
  let written = Math.min(fileHandle ? existingSize : 0, planTotal);
  let totalBytes = planTotal;
  // 先报一次起点：续传时从已有进度开始，新下载从 0 开始
  hooks.onProgress?.(written, totalBytes);
  let segments = 0;
  /** 首次响应的 ETag：中途变化说明文件已被替换，拼下去只会得到一个坏包 */
  let expectedEtag = '';
  /** 因远端文件变化而从头重下的次数：只放过一次，避免与持续变动的文件反复纠缠 */
  let restarts = 0;

  for (;;) {
    hooks.signal?.throwIfAborted();
    // 切到后台就等回前台再继续：段边界是最安全的暂停点（当前段已落盘，进度不丢）
    await waitWhileHidden(hooks.signal);
    const range = nextRange(written, totalBytes, segmentBytes);
    if (!range) break;

    // 每段一个可掐断的请求：看门狗判定停滞时用它主动断开卡住的连接
    const controller = new AbortController();
    const signal = hooks.signal ? AbortSignal.any([hooks.signal, controller.signal]) : controller.signal;

    const response = await fetchSegment(plan.url, range, signal);
    if (response.status !== 206) {
      // 服务器不理 Range：这条 URL 只能整取，退化成一次连续下载
      if (response.status === 200) {
        const total = totalFromResponse(response);
        const whole = await writeSegment(await ensureHandle(), 0, response.body, reportHooks, 0, total, () =>
          controller.abort(),
        );
        return finalize(whole, total, 1);
      }
      throw new Error(`下载失败：HTTP ${response.status}`);
    }

    // 起点不符、或 ETag 变了：远端已经不是我们正在下的那一个文件了。
    // 继续往旧字节后面追加会拼出「旧头 + 新尾」的坏包，所以删掉残件、从 0 重来；
    // 只允许重来一次 —— 第二次还在变说明文件在持续变动，继续重试只会反复白下
    const contentRange = response.headers.get('content-range') ?? '';
    const serverStart = /bytes\s+(\d+)-\d+\//i.exec(contentRange);
    const etag = response.headers.get('etag') ?? '';
    const startMismatched = Boolean(serverStart) && Number(serverStart?.[1]) !== range.start;
    const etagChanged = expectedEtag !== '' && etag !== '' && etag !== expectedEtag;
    if (startMismatched || etagChanged) {
      if (restarts >= 1) throw new Error('远端文件在下载过程中持续变化，请稍后重试');
      restarts += 1;
      await response.body?.cancel().catch(() => undefined);
      await directory.removeEntry(fileName).catch(() => undefined);
      fileHandle = null;
      written = 0;
      expectedEtag = etag || '';
      hooks.onProgress?.(0, totalBytes);
      continue;
    }
    if (etag && !expectedEtag) expectedEtag = etag;

    // 服务器给的总长更可信：接口值可能过时，以它为准重算分段
    const serverTotal = totalFromResponse(response);
    if (serverTotal > 0 && serverTotal !== totalBytes) totalBytes = serverTotal;

    const got = await writeSegment(
      await ensureHandle(),
      range.start,
      response.body,
      reportHooks,
      written,
      totalBytes,
      () => controller.abort(),
    );
    if (got === 0) break;
    written += got;
    segments += 1;
    hooks.onProgress?.(written, totalBytes);
  }

  return finalize(written, totalBytes, segments);
}

/** 重试上限：超过就把错误交回调用方（断点仍在，下次重试会接着下） */
export const DOWNLOAD_MAX_ATTEMPTS = 3;

/**
 * 这次失败值不值得重试。
 *
 * 只有「换个时机可能成功」的才重试：网络抖动、服务器临时错误、长时间没数据。
 * 鉴权失败、文件不存在、用户主动取消，重试只会浪费时间并掩盖真实原因。
 */
export function isRetryableDownloadError(error: unknown): boolean {
  const name = (error as Error | null)?.name ?? '';
  if (name === 'AbortError') return false;

  const message = String((error as Error | null)?.message ?? error ?? '');
  if (!message) return true;

  // 明确的终止性错误：重试没有意义
  if (/HTTP (400|401|403|404|410|416)/.test(message)) return false;
  if (/已取消|取消授权|用户取消/.test(message)) return false;
  if (/ETag 变化/.test(message)) return false;
  // 起点不一致属于协议层异常，重试通常能拿到正确起点
  if (/起点/.test(message)) return true;

  // 其余（停滞、断流、5xx、网络错误）都当作可重试
  return true;
}

/**
 * 带退避重试的下载。
 *
 * 重试靠的是磁盘断点：`downloadToFolder` 每次都从文件实际大小继续，
 * 所以第二次尝试不会把已经下好的部分丢掉。
 * 退避间隔按尝试次数线性增长（1s、2s…），避免网络刚恢复就被下一次尝试打回去。
 */
export async function downloadWithRetry(
  root: FileSystemDirectoryHandle,
  plan: DownloadPlan,
  hooks: DownloadHooks = {},
  options: { maxAttempts?: number; backoffMs?: number } = {},
): Promise<DownloadResult> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? DOWNLOAD_MAX_ATTEMPTS);
  const backoffMs = Math.max(0, options.backoffMs ?? 1000);

  let attempt = 0;
  for (;;) {
    attempt += 1;
    try {
      return await downloadToFolder(root, plan, hooks);
    } catch (error) {
      if (!isRetryableDownloadError(error) || attempt >= maxAttempts) throw error;
      // 交给界面提示「正在重试」，用户不会以为卡死了
      hooks.onRetry?.(attempt, maxAttempts, String((error as Error | null)?.message ?? error));
      if (backoffMs > 0) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, backoffMs * attempt);
          hooks.signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              reject(new DOMException('已取消', 'AbortError'));
            },
            { once: true },
          );
        });
      }
    }
  }
}
