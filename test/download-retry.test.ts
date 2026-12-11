import { afterEach, describe, expect, it, vi } from 'vitest';
import { DOWNLOAD_MAX_ATTEMPTS, downloadWithRetry, isRetryableDownloadError } from '../src/channel/browser';

/**
 * 重试包装的行为：靠磁盘断点续、按错误类型决定要不要重试、次数用尽就抛。
 *
 * 这里不重复验证分段与写盘（那在通道自己的测试里），
 * 只验证「失败之后怎么处理」这一层。
 */

/** 可复用的假目录：写入立即成功，getFile 报告指定大小 */
function makeDirectory(initialSize = 0) {
  const writable = {
    seek: async () => undefined,
    write: async () => undefined,
    close: async () => undefined,
  };
  return {
    name: 'root',
    kind: 'directory',
    getDirectoryHandle: async () => makeDirectory(),
    getFileHandle: async () => ({
      createWritable: async () => writable,
      getFile: async () => ({ size: initialSize }),
      name: 'file.zip',
    }),
    removeEntry: async () => undefined,
  } as unknown as FileSystemDirectoryHandle;
}

const PLAN = {
  url: 'https://cdn.test/file.zip',
  directoryPath: '',
  fileName: 'file.zip',
  totalBytes: 1024,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('错误是否值得重试', () => {
  it('停滞与断流可重试', () => {
    expect(isRetryableDownloadError(new Error('下载中断：长时间没有数据（已落盘的部分会保留）'))).toBe(true);
    expect(isRetryableDownloadError(new Error('下载失败：HTTP 503'))).toBe(true);
    expect(isRetryableDownloadError(new TypeError('Failed to fetch'))).toBe(true);
  });

  it('鉴权失败与文件不存在不重试', () => {
    expect(isRetryableDownloadError(new Error('下载失败：HTTP 401'))).toBe(false);
    expect(isRetryableDownloadError(new Error('下载失败：HTTP 403'))).toBe(false);
    expect(isRetryableDownloadError(new Error('下载失败：HTTP 404'))).toBe(false);
  });

  it('用户取消不重试', () => {
    expect(isRetryableDownloadError(new DOMException('取消', 'AbortError'))).toBe(false);
    expect(isRetryableDownloadError(new Error('已取消'))).toBe(false);
  });

  it('远端文件已更新不重试（重试也还是不一致）', () => {
    expect(isRetryableDownloadError(new Error('远端文件已更新（ETag 变化），请重新开始下载'))).toBe(false);
  });
});

describe('带退避重试', () => {
  it('第一次失败后重试并成功，且把重试次数报给外层', async () => {
    let attempt = 0;
    vi.stubGlobal('fetch', async () => {
      attempt += 1;
      if (attempt === 1) return new Response('boom', { status: 503 });
      return new Response(new Uint8Array(1024), {
        status: 200,
        headers: { 'content-length': '1024' },
      });
    });

    const retries: number[] = [];
    const result = await downloadWithRetry(makeDirectory(), PLAN, { onRetry: (n) => retries.push(n) }, {
      maxAttempts: 3,
      backoffMs: 0,
    });

    expect(retries).toEqual([1]);
    expect(result.complete).toBe(true);
    expect(result.bytesWritten).toBe(1024);
  });

  it('次数用尽后把最后一次错误抛出', async () => {
    vi.stubGlobal('fetch', async () => new Response('boom', { status: 503 }));

    await expect(
      downloadWithRetry(makeDirectory(), PLAN, {}, { maxAttempts: 2, backoffMs: 0 }),
    ).rejects.toThrow(/HTTP 503/);
  });

  it('不可重试的错误立刻抛出，不做无用的重试', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', async () => {
      calls += 1;
      return new Response('nope', { status: 404 });
    });

    await expect(
      downloadWithRetry(makeDirectory(), PLAN, {}, { maxAttempts: 3, backoffMs: 0 }),
    ).rejects.toThrow(/HTTP 404/);
    expect(calls).toBe(1);
  });

  it('重试次数上限合理（不能无限重试）', () => {
    expect(DOWNLOAD_MAX_ATTEMPTS).toBeGreaterThan(1);
    expect(DOWNLOAD_MAX_ATTEMPTS).toBeLessThanOrEqual(5);
  });
});
