// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetMemoryStore } from '../src/core/storage';
import { eventName } from '../src/core/brand';
import { mountDetailPanel } from '../src/page/detail';
import { loadDownloaded } from '../src/core/downloaded';
import type { Aria2SenderLike } from '../src/channel/aria2-send';
import type { Aria2Task } from '../src/channel/aria2-tasks';
import type { GqlTransport, ModFileEntry } from '../src/page/gql';

/**
 * aria2 发送编排：判重、参数、进度回显、收尾。
 *
 * 这些行为只有把「发送器」和「接口」都换成桩才能稳定验证——
 * 真实 aria2 在测试环境里不存在，真网络也不该进单测。
 */

const FILE: ModFileEntry = {
  fileId: '2101',
  name: 'Test Mod File',
  version: '1.0',
  sizeInBytes: 8 * 1024 * 1024,
  category: 'MAIN',
  primary: true,
  totalDownloads: 0,
  uri: '',
};

/** 三支查询分别返回：游戏、mod 名、文件列表 */
function makeTransport(): GqlTransport {
  return async (_query: string, _variables: Record<string, unknown>, operationName: string): Promise<unknown> => {
    if (operationName === 'GameByDomain') return { game: { id: '5577', name: 'Test Game' } };
    if (operationName === 'ModName') return { mod: { name: 'Test Mod', viewerDownloaded: false, pictureUrl: '' } };
    return { modFiles: [FILE] };
  };
}

/** 直链接口：给一条带真名的 CDN 地址 */
function makeFetch(): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('GenerateDownloadUrl')) {
      return new Response(
        JSON.stringify({ url: 'https://files.nexus-cdn.com/5577/1/Test%20Mod%20File-1-0-1700000000.zip?md5=x' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
}

interface FakeSender {
  send: ReturnType<typeof vi.fn>;
  watch: ReturnType<typeof vi.fn>;
  remove: ReturnType<typeof vi.fn>;
  lastWatcher: ((task: Aria2Task) => void) | null;
  stopped: number;
}

function makeSender(): FakeSender {
  const sender = {
    send: vi.fn(async () => 'gid-1'),
    watch: vi.fn((_gid: string, onUpdate: (task: Aria2Task) => void) => {
      sender.lastWatcher = onUpdate;
      return {
        stop: () => {
          sender.stopped += 1;
        },
      };
    }),
    remove: vi.fn(async () => undefined),
    lastWatcher: null as ((task: Aria2Task) => void) | null,
    stopped: 0,
  };
  return sender;
}

function taskOf(partial: Partial<Aria2Task>): Aria2Task {
  return {
    gid: 'gid-1',
    status: 'active',
    completedLength: 0,
    totalLength: FILE.sizeInBytes,
    downloadSpeed: 0,
    files: [],
    errorMessage: '',
    ...partial,
  };
}

async function mount(sender: FakeSender) {
  const container = document.createElement('div');
  document.body.append(container);
  const controller = await mountDetailPanel(container, {
    gqlTransport: makeTransport(),
    fetchImpl: makeFetch(),
    settings: {
      archiveRoot: '/downloads/archive',
      autoArchive: true,
      aria2Url: 'http://aria2.local:6800/jsonrpc',
      aria2Token: '',
      aria2Connections: 8,
      imageBatchLimit: 20,
      imageFolder: true,
    },
    aria2Ready: true,
    aria2Sender: sender as unknown as Aria2SenderLike,
    href: 'https://www.nexusmods.com/testgame/mods/1',
  });
  if (!controller) throw new Error('面板未挂载');
  return controller;
}

/** 模拟点击行内「→ aria2」按钮 */
function clickAria2(controller: Awaited<ReturnType<typeof mount>>): void {
  const row = controller.panel.rowOf(FILE.fileId);
  if (!row) throw new Error('找不到文件行');
  row.dispatchEvent(
    new CustomEvent(eventName('file-download'), {
      bubbles: true,
      composed: true,
      detail: { channel: 'aria2', row },
    }),
  );
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  // 每个用例都要干净的存储：已下载记录是跨用例共享的模块级状态
  __resetMemoryStore();
  document.body.innerHTML = '';
});

describe('aria2 发送', () => {
  it('把绝对目录与真名传给 aria2', async () => {
    const sender = makeSender();
    const controller = await mount(sender);

    clickAria2(controller);
    await flush();

    expect(sender.send).toHaveBeenCalledTimes(1);
    const request = sender.send.mock.calls[0][0] as { url: string; dir?: string; out?: string };
    expect(request.dir).toBe('/downloads/archive/Test Game/Test Mod');
    expect(request.out).toBe('Test Mod File-1-0-1700000000.zip');
    expect(request.url).toContain('nexus-cdn.com');
  });

  it('进度按 aria2 回显到行上，完成时写已下载并清总进度', async () => {
    const sender = makeSender();
    const controller = await mount(sender);

    clickAria2(controller);
    await flush();

    const row = controller.panel.rowOf(FILE.fileId);
    sender.lastWatcher?.(taskOf({ status: 'active', completedLength: 4 * 1024 * 1024 }));
    expect(row?.getAttribute('state')).toBe('downloading');

    sender.lastWatcher?.(taskOf({ status: 'complete', completedLength: FILE.sizeInBytes }));
    expect(loadDownloaded()[FILE.fileId]).toBeTruthy();
    expect(row?.getAttribute('state')).toBe('done');
    // 完成后必须停轮询，否则定时器会一直跑
    expect(sender.stopped).toBeGreaterThan(0);
  });

  it('已下载过的文件不重复发送', async () => {
    const sender = makeSender();
    const controller = await mount(sender);

    clickAria2(controller);
    await flush();
    sender.lastWatcher?.(taskOf({ status: 'complete', completedLength: FILE.sizeInBytes }));

    clickAria2(controller);
    await flush();

    expect(sender.send).toHaveBeenCalledTimes(1);
  });

  it('同一文件已在跑时不重复发送', async () => {
    const sender = makeSender();
    const controller = await mount(sender);

    clickAria2(controller);
    await flush();
    // 还没完成，再点一次
    clickAria2(controller);
    await flush();

    expect(sender.send).toHaveBeenCalledTimes(1);
  });

  it('任务失败时把行标成错误，并停掉订阅', async () => {
    const sender = makeSender();
    const controller = await mount(sender);

    clickAria2(controller);
    await flush();

    sender.lastWatcher?.(taskOf({ status: 'error', errorMessage: '磁盘已满' }));

    const row = controller.panel.rowOf(FILE.fileId);
    expect(row?.getAttribute('state')).toBe('error');
    expect(sender.stopped).toBeGreaterThan(0);
    // 失败不该被记成已下载
    expect(loadDownloaded()[FILE.fileId]).toBeFalsy();
  });
});
