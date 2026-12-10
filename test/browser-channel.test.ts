import { afterEach, describe, expect, it, vi } from 'vitest';
import { downloadToFolder, ensureDirectory } from '../src/channel/browser';

/**
 * 用桩模拟 File System Access 与 fetch。
 *
 * 要验证的正是「实现里最贵的那几条约定」：分段请求带正确 Range、每段结束必须 close
 * （否则只留 0 字节）、以及服务器不支持 Range 时能降级成整取。
 */

interface StubCalls {
  fetches: Array<{ url: string; range: string | null }>;
  seeks: number[];
  writes: number[];
  closes: number;
  directories: string[];
}

function makeStream(chunks: number[]): ReadableStream<Uint8Array> {
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index >= chunks.length) {
        controller.close();
        return;
      }
      controller.enqueue(new Uint8Array(chunks[index]));
      index += 1;
    },
  });
}

function makeStubs(options: { status: number; chunks: number[]; initialSize?: number; headers?: Record<string, string> }) {
  const calls: StubCalls = { fetches: [], seeks: [], writes: [], closes: 0, directories: [] };
  let fetchIndex = 0;
  const diskSize = options.initialSize ?? 0;

  const writable = {
    seek: async (offset: number) => {
      calls.seeks.push(offset);
    },
    write: async (chunk: Uint8Array) => {
      calls.writes.push(chunk.byteLength);
    },
    close: async () => {
      calls.closes += 1;
    },
  };

  const fileHandle = {
    createWritable: async () => writable,
    // 续传起点以磁盘大小为准，所以桩必须能报「文件里已经有多少」
    getFile: async () => ({ size: diskSize }),
  };

  const directory: FileSystemDirectoryHandle = {
    name: 'root',
    kind: 'directory',
    getDirectoryHandle: async (name: string) => {
      calls.directories.push(name);
      return directory;
    },
    getFileHandle: async () => fileHandle,
  } as unknown as FileSystemDirectoryHandle;

  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const range = (init?.headers as Record<string, string> | undefined)?.Range ?? null;
    calls.fetches.push({ url, range });
    // 每次请求只回一块：返回多块会让第一段把后续段的数据也读走，测不出分段
    const size = fetchIndex < options.chunks.length ? options.chunks[fetchIndex] : 0;
    fetchIndex += 1;
    return {
      ok: options.status === 200 || options.status === 206,
      status: options.status,
      // 通道会从响应头校正总长，桩也得给出 headers
      headers: new Headers(options.headers ?? {}),
      body: makeStream(size > 0 ? [size] : []),
    };
  });

  return { directory, calls };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('归档目录', () => {
  it('按路径逐级创建目录，空段被忽略', async () => {
    const { directory, calls } = makeStubs({ status: 206, chunks: [1] });
    await ensureDirectory(directory, 'Snowbreak//Mod A/');
    expect(calls.directories).toEqual(['Snowbreak', 'Mod A']);
  });

  it('空路径直接用根目录，不建多余层级', async () => {
    const { directory, calls } = makeStubs({ status: 206, chunks: [1] });
    const result = await ensureDirectory(directory, '');
    expect(result).toBe(directory);
    expect(calls.directories).toEqual([]);
  });
});

describe('分段下载', () => {
  it('大文件分成多段请求，每段带正确的 Range', async () => {
    const segment = 4 * 1024 * 1024;
    const total = segment * 2 + 1024;
    // 每段响应就给本段应有的长度：两段满段 + 一段尾
    const { directory, calls } = makeStubs({ status: 206, chunks: [segment, segment, 1024] });

    const result = await downloadToFolder(directory, {
      url: 'https://files.nexus-cdn.com/1/2/a.zip?md5=x',
      directoryPath: 'Game/Mod',
      fileName: 'a.zip',
      totalBytes: total,
    });

    expect(calls.fetches).toHaveLength(3);
    expect(calls.fetches[0].range).toBe(`bytes=0-${segment - 1}`);
    expect(calls.fetches[1].range).toBe(`bytes=${segment}-${segment * 2 - 1}`);
    // 最后一段被总大小截断，不会越界请求
    expect(calls.fetches[2].range).toBe(`bytes=${segment * 2}-${total - 1}`);
    expect(result.segments).toBe(3);
    expect(result.bytesWritten).toBe(total);
  });

  it('每段写完必须 close：不 close 就只会在磁盘上留 0 字节', async () => {
    const { directory, calls } = makeStubs({ status: 206, chunks: [1024 * 1024] });
    await downloadToFolder(directory, {
      url: 'https://files.nexus-cdn.com/1/2/a.zip',
      directoryPath: '',
      fileName: 'a.zip',
      totalBytes: 1024 * 1024,
    });
    expect(calls.closes).toBe(1);
  });

  it('第二段从已下的位置开始 seek，不会从头覆盖', async () => {
    const segment = 4 * 1024 * 1024;
    const { directory, calls } = makeStubs({ status: 206, chunks: [segment, segment] });
    await downloadToFolder(directory, {
      url: 'https://files.nexus-cdn.com/1/2/a.zip',
      directoryPath: '',
      fileName: 'a.zip',
      totalBytes: segment * 2,
    });
    // 第一段从偏移 0 写，不需要 seek；第二段必须定位到段尾接着写
    expect(calls.seeks).toEqual([segment]);
  });

  it('续传：起点以磁盘已有大小为准，不从头重下', async () => {
    // 磁盘上已经有 1024 字节（上一次中断留下的），本次应该从 1024 开始请求
    const { directory, calls } = makeStubs({ status: 206, chunks: [1024], initialSize: 1024 });
    const result = await downloadToFolder(directory, {
      url: 'https://files.nexus-cdn.com/1/2/a.zip',
      directoryPath: '',
      fileName: 'a.zip',
      totalBytes: 2048,
    });

    expect(calls.fetches[0].range).toBe('bytes=1024-2047');
    expect(calls.seeks[0]).toBe(1024);
    expect(result.bytesWritten).toBe(2048);
  });

  it('进度回调从 0 开始并单调递增到总大小', async () => {
    const total = 1024 * 1024;
    const { directory } = makeStubs({ status: 206, chunks: [total] });
    const seen: Array<[number, number]> = [];
    await downloadToFolder(
      directory,
      {
        url: 'https://files.nexus-cdn.com/1/2/a.zip',
        directoryPath: '',
        fileName: 'a.zip',
        totalBytes: total,
      },
      { onProgress: (done, size) => seen.push([done, size]) },
    );
    expect(seen[0]).toEqual([0, total]);
    expect(seen[seen.length - 1]).toEqual([total, total]);
    for (let index = 1; index < seen.length; index += 1) {
      expect(seen[index][0]).toBeGreaterThanOrEqual(seen[index - 1][0]);
    }
  });

  it('服务器不支持 Range（返回 200）时降级为整取，不反复重试', async () => {
    const { directory, calls } = makeStubs({ status: 200, chunks: [2048] });
    const result = await downloadToFolder(directory, {
      url: 'https://example.com/a.zip',
      directoryPath: '',
      fileName: 'a.zip',
      totalBytes: 4096,
    });
    expect(calls.fetches).toHaveLength(1);
    expect(result.segments).toBe(1);
    expect(result.bytesWritten).toBe(2048);
  });

  it('不知道总大小时不分段、也不发 Range 头', async () => {
    const { directory, calls } = makeStubs({ status: 200, chunks: [512] });
    const result = await downloadToFolder(directory, {
      url: 'https://files.nexus-cdn.com/1/2/a.zip',
      directoryPath: '',
      fileName: 'a.zip',
    });
    expect(calls.fetches[0].range).toBeNull();
    expect(result.segments).toBe(1);
  });

  it('HTTP 错误直接抛出，不留下半截文件', async () => {
    const { directory, calls } = makeStubs({ status: 404, chunks: [] });
    await expect(
      downloadToFolder(directory, {
        url: 'https://files.nexus-cdn.com/1/2/a.zip',
        directoryPath: '',
        fileName: 'a.zip',
        totalBytes: 1024,
      }),
    ).rejects.toThrow('HTTP 404');
    expect(calls.writes).toHaveLength(0);
  });

  it('中途取消时仍然 close，已写入的字节不丢', async () => {
    const controller = new AbortController();
    const { directory, calls } = makeStubs({ status: 206, chunks: [512, 512] });

    await expect(
      downloadToFolder(
        directory,
        {
          url: 'https://files.nexus-cdn.com/1/2/a.zip',
          directoryPath: '',
          fileName: 'a.zip',
          totalBytes: 4096,
        },
        {
          signal: controller.signal,
          // 只在真的收到数据之后才取消（进度 0 的那次回调发生在开始写之前）
          onProgress: (done) => {
            if (done > 0) controller.abort();
          },
        },
      ),
    ).rejects.toThrow();
    expect(calls.closes).toBe(1);
  });
});
