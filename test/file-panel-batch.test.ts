// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type Settings } from '../src/core/settings';
import type { Aria2SenderLike } from '../src/channel/aria2-send';
import type { Aria2Task } from '../src/channel/aria2-tasks';
import { toClaimFiles } from '../src/page/file-panel';
import { mountCollectionPanel } from '../src/page/collection';
import type { GqlTransport } from '../src/page/gql';

/**
 * 「全部下载」必须真的把每个文件都发出去，以及认领必须带上 uri。
 *
 * 这两条都是**没有任何报错**就会静默失效的地方：
 *   - 整批只发出一个：用户看到进度走了一个就停，像站点限速
 *   - 认领丢了 uri：刷新页面后 aria2 在跑的任务接不回来，界面一片空白
 */

const COLLECTION_URL = 'https://www.nexusmods.com/games/samplegame/collections/abc123/mods';

function collectionResponse(count: number) {
  return {
    collectionRevision: {
      modCount: count,
      revisionNumber: 1,
      totalSize: count * 1024,
      collection: { id: 1, name: 'Sample Collection', slug: 'abc123' },
      modFiles: Array.from({ length: count }, (_unused, index) => ({
        optional: false,
        fileId: 1000 + index,
        file: {
          name: `file-${index}`,
          sizeInBytes: String(1024 * (index + 1)),
          mod: { modId: 500 + index, name: `Sample Mod ${index}`, game: { id: '1704', name: 'Sample Game' } },
        },
      })),
    },
  };
}

function stubTransport(count: number): GqlTransport {
  return async () => collectionResponse(count) as unknown;
}

/** 直链接口：每次给一个带文件名的 CDN 地址 */
function stubFetch(): typeof fetch {
  return (async () =>
    new Response(JSON.stringify({ url: 'https://cdn.nexusmods.com/1/2/sample-mod-2-3-1.0-1762702023.zip' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as unknown as typeof fetch;
}

function stubSender(): Aria2SenderLike & {
  sent: string[];
  removed: string[];
  paused: string[];
  unpaused: string[];
  watchers: Array<(task: Aria2Task) => void>;
} {
  const sent: string[] = [];
  const removed: string[] = [];
  const paused: string[] = [];
  const unpaused: string[] = [];
  /** 订阅回调收集起来，测试可以手动推一次任务状态 */
  const watchers: Array<(task: Aria2Task) => void> = [];
  const sender = {
    sent,
    removed,
    paused,
    unpaused,
    watchers,
    send: vi.fn(async (request: { url: string }) => {
      sent.push(request.url);
      return `gid-${sent.length}`;
    }),
    watch: vi.fn((_gid: string, cb: (task: Aria2Task) => void) => {
      watchers.push(cb);
      return { stop: () => undefined };
    }),
    remove: vi.fn(async (gid: string) => {
      removed.push(gid);
    }),
    pause: vi.fn(async (gid: string) => {
      paused.push(gid);
    }),
    unpause: vi.fn(async (gid: string) => {
      unpaused.push(gid);
    }),
  };
  return sender as unknown as Aria2SenderLike & {
    sent: string[];
    removed: string[];
    paused: string[];
    unpaused: string[];
    watchers: Array<(task: Aria2Task) => void>;
  };
}

function settingsOf(): Settings {
  return {
    ...DEFAULT_SETTINGS,
    aria2Url: 'http://127.0.0.1:6800/jsonrpc',
    archiveRoot: '/downloads',
    // 整批默认间隔 5 秒是防站点限流的，测试里压到最小以免跑几分钟
    collectionGapSeconds: 1,
  };
}

beforeEach(() => {
  document.body.innerHTML = '<div id="dock"></div>';
});

// 整批下载按设置留间隔（防站点限流），测试里压到 1 秒也仍比默认 5 秒慢，
// 单条用例要跑过默认的 5 秒上限，所以统一放宽到 20 秒
vi.setConfig({ testTimeout: 20_000 });

describe('合集整批下载', () => {
  it('7 个文件就发 7 次，不是只发第一个', async () => {
    const sender = stubSender();
    const controller = await mountCollectionPanel(document.getElementById('dock') as HTMLElement, {
      href: COLLECTION_URL,
      gqlTransport: stubTransport(7),
      fetchImpl: stubFetch(),
      settings: settingsOf(),
      aria2Sender: sender,
      aria2Ready: true,
    });
    expect(controller).not.toBeNull();

    // 点工具栏的「全部下载」
    const root = (document.querySelector('nexus-dl-panel') as HTMLElement).shadowRoot as ShadowRoot;
    (root.querySelector('button[data-tool="download-all"]') as HTMLButtonElement).click();

    // 批间隔 300ms，7 个约 1.8 秒
    await vi.waitFor(() => expect(sender.sent.length).toBe(7), { timeout: 8000, interval: 100 });
    expect(sender.send).toHaveBeenCalledTimes(7);
  });

  it('已完成的文件不会重发', async () => {
    const sender = stubSender();
    const controller = await mountCollectionPanel(document.getElementById('dock') as HTMLElement, {
      href: COLLECTION_URL,
      gqlTransport: stubTransport(3),
      fetchImpl: stubFetch(),
      settings: settingsOf(),
      aria2Sender: sender,
      aria2Ready: true,
    });
    expect(controller).not.toBeNull();

    const root = (document.querySelector('nexus-dl-panel') as HTMLElement).shadowRoot as ShadowRoot;
    // 先手工把第二个文件标成已完成，模拟重跑一次合集
    const rows = root.querySelectorAll('nexus-dl-file-row');
    rows[1].setAttribute('state', 'done');

    (root.querySelector('button[data-tool="download-all"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(sender.sent.length).toBe(2), { timeout: 8000, interval: 100 });
    expect(sender.send).toHaveBeenCalledTimes(2);
  });
});

describe('认领用的文件描述', () => {
  it('uri 必须原样带出来', () => {
    const [claim] = toClaimFiles([
      {
        fileId: '123',
        name: 'Sample Mod',
        version: '1.0',
        sizeInBytes: 100,
        uri: 'https://cdn.nexusmods.com/1/2/sample-mod-2-123-1.0-1700000000.zip',
      },
    ]);
    expect(claim.uri).toBe('https://cdn.nexusmods.com/1/2/sample-mod-2-123-1.0-1700000000.zip');
  });

  it('没有 uri 时不塞空字段，避免把它当成「有直链」去比对', () => {
    const [claim] = toClaimFiles([{ fileId: '123', name: 'Sample Mod', sizeInBytes: 100 }]);
    expect(claim.uri).toBeUndefined();
    expect(claim.version).toBe('');
  });
});

describe('合集页认领（跨多个 mod，没有单一 modId）', () => {
  it('两个不同 mod 的在跑任务都能认领回来', async () => {
    const uriA = 'https://files.nexus-cdn.com/1704/500/sample-mod-500-1000-1.0-1762702023.zip';
    const uriB = 'https://files.nexus-cdn.com/1704/501/sample-mod2-501-1001-2.0-1762702099.zip';
    const activeOf = (gid: string, uri: string) =>
      ({
        gid,
        status: 'active',
        completedLength: 256,
        totalLength: 1024,
        downloadSpeed: 0,
        errorMessage: '',
        dir: '/downloads',
        files: [{ index: '1', path: '/x', length: '1024', completedLength: '256', selected: 'true', uri }],
      }) as unknown as Aria2Task;

    const { mountFilePanel } = await import('../src/page/file-panel');
    const container = document.getElementById('dock') as HTMLElement;
    await mountFilePanel(
      container,
      {
        summary: () => 'Sample Collection',
        load: async () => ({
          gameId: '1704',
          files: [
            { fileId: '1000', name: 'Sample Mod', version: '1.0', sizeInBytes: 1024, uri: uriA },
            { fileId: '1001', name: 'Sample Mod 2', version: '2.0', sizeInBytes: 1024, uri: uriB },
          ],
        }),
        // 合集页不传 backfillModId：一个 id 框不住跨 mod 的清单
        modIdFor: () => 0,
        folderFor: () => 'Sample Game/Sample Collection r1',
      },
      {
        gqlTransport: stubTransport(2),
        settings: settingsOf(),
        aria2Sender: stubSender(),
        aria2Ready: true,
        listActiveTasks: async () => [activeOf('gid-a', uriA), activeOf('gid-b', uriB)],
      },
    );

    const root = (container.querySelector('nexus-dl-panel') as HTMLElement).shadowRoot as ShadowRoot;
    await vi.waitFor(
      () => {
        const rows = root.querySelectorAll('nexus-dl-file-row');
        expect(rows[0]?.getAttribute('state')).toBe('downloading');
        expect(rows[1]?.getAttribute('state')).toBe('downloading');
      },
      { timeout: 5000, interval: 50 },
    );
    expect(root.querySelector('.status')?.textContent).toContain('已恢复 2 个');
  });
});

describe('详情页认领（单一 modId）', () => {
  it('按直链精确匹配回来，并把行标成下载中', async () => {
    // 直链必须是站点真实形态 nexus-cdn.com/<gameId>/<modId>/<文件名>，
    // 认领靠这个形状切出 fileId；域名写错会直接解析失败、静默认不到
    const uri = 'https://files.nexus-cdn.com/1704/500/sample-mod-500-1000-1.0-1762702023.zip';
    const activeTask: Aria2Task = {
      gid: 'gid-active',
      status: 'active',
      completedLength: 512,
      totalLength: 1024,
      downloadSpeed: 0,
      errorMessage: '',
      dir: '/downloads',
      files: [{ index: '1', path: '/downloads/x.zip', length: '1024', completedLength: '512', selected: 'true', uri }],
    } as unknown as Aria2Task;

    const { mountFilePanel } = await import('../src/page/file-panel');
    const container = document.getElementById('dock') as HTMLElement;
    await mountFilePanel(
      container,
      {
        summary: () => 'Sample Mod',
        load: async () => ({
          gameId: '1704',
          files: [{ fileId: '1000', name: 'Sample Mod 0', version: '1.0', sizeInBytes: 1024, uri }],
        }),
        modIdFor: () => 500,
        folderFor: () => 'Sample Game/Sample Mod 0',
        backfillModId: 500,
      },
      {
        gqlTransport: stubTransport(1),
        settings: settingsOf(),
        aria2Sender: stubSender(),
        aria2Ready: true,
        listActiveTasks: async () => [activeTask],
      },
    );

    const root = (container.querySelector('nexus-dl-panel') as HTMLElement).shadowRoot as ShadowRoot;
    await vi.waitFor(
      () => expect(root.querySelector('nexus-dl-file-row')?.getAttribute('state')).toBe('downloading'),
      { timeout: 5000, interval: 50 },
    );
    expect(root.querySelector('.status')?.textContent).toContain('已恢复 1 个');
  });
});

describe('批量暂停与停止（两条通道一起管）', () => {
  const uri = 'https://files.nexus-cdn.com/1704/500/sample-mod-500-1000-1.0-1762702023.zip';

  async function mountWithSender(sender: ReturnType<typeof stubSender>) {
    const { mountFilePanel } = await import('../src/page/file-panel');
    const container = document.getElementById('dock') as HTMLElement;
    const controller = await mountFilePanel(
      container,
      {
        summary: () => 'Sample Mod',
        load: async () => ({
          gameId: '1704',
          files: [{ fileId: '1000', name: 'Sample Mod 0', version: '1.0', sizeInBytes: 1024, uri, modId: 500 }],
        }),
        modIdFor: () => 500,
        folderFor: () => 'Sample Game/Sample Mod 0',
        backfillModId: 500,
      },
      {
        gqlTransport: stubTransport(1),
        fetchImpl: stubFetch(),
        settings: settingsOf(),
        aria2Sender: sender,
        aria2Ready: true,
        listActiveTasks: async () => [],
      },
    );
    return { container, controller };
  }

  it('停止会同时移除 aria2 任务', async () => {
    const sender = stubSender();
    const { controller } = await mountWithSender(sender);
    const root = (document.querySelector('nexus-dl-panel') as HTMLElement).shadowRoot as ShadowRoot;

    // 先发一个任务，让面板持有 gid。
    // 按钮在行的 shadowRoot 里，panel 的 querySelector 跨不过边界，要先进去再点
    const row = root.querySelector('nexus-dl-file-row') as HTMLElement;
    (row.shadowRoot?.querySelector('button.aria2') as HTMLButtonElement | null)?.click();
    await vi.waitFor(() => expect(sender.sent.length).toBe(1), { timeout: 5000, interval: 50 });

    await controller.control.stop();
    // 关键：不只是停止轮询，还要真的把 aria2 那边终止掉
    expect(sender.removed).toEqual(['gid-1']);
    expect(controller.control.isStopped()).toBe(true);
  });

  it('暂停会同时暂停 aria2 任务，继续时再 unpause', async () => {
    const sender = stubSender();
    const { controller } = await mountWithSender(sender);
    const root = (document.querySelector('nexus-dl-panel') as HTMLElement).shadowRoot as ShadowRoot;

    const row = root.querySelector('nexus-dl-file-row') as HTMLElement;
    (row.shadowRoot?.querySelector('button.aria2') as HTMLButtonElement | null)?.click();
    await vi.waitFor(() => expect(sender.sent.length).toBe(1), { timeout: 5000, interval: 50 });

    await controller.control.pause();
    expect(sender.paused).toEqual(['gid-1']);
    expect(controller.control.isPaused()).toBe(true);

    await controller.control.resume();
    expect(sender.unpaused).toEqual(['gid-1']);
    expect(controller.control.isPaused()).toBe(false);
  });
});

describe('任务从 aria2 消失时清账', () => {
  it('removed 之后总进度收起、行不再显示下载中（不会永远卡在 2%）', async () => {
    const uri = 'https://files.nexus-cdn.com/1704/500/sample-mod-500-1000-1.0-1762702023.zip';
    const sender = stubSender();
    const { mountFilePanel } = await import('../src/page/file-panel');
    const container = document.getElementById('dock') as HTMLElement;
    await mountFilePanel(
      container,
      {
        summary: () => 'Sample Mod',
        load: async () => ({
          gameId: '1704',
          files: [{ fileId: '1000', name: 'Sample Mod 0', version: '1.0', sizeInBytes: 1024, uri, modId: 500 }],
        }),
        modIdFor: () => 500,
        folderFor: () => 'Sample Game/Sample Mod 0',
        backfillModId: 500,
      },
      {
        gqlTransport: stubTransport(1),
        fetchImpl: stubFetch(),
        settings: settingsOf(),
        aria2Sender: sender,
        aria2Ready: true,
        listActiveTasks: async () => [],
      },
    );

    const root = (document.querySelector('nexus-dl-panel') as HTMLElement).shadowRoot as ShadowRoot;
    const row = root.querySelector('nexus-dl-file-row') as HTMLElement;
    (row.shadowRoot?.querySelector('button.aria2') as HTMLButtonElement | null)?.click();
    await vi.waitFor(() => expect(sender.sent.length).toBe(1), { timeout: 5000, interval: 50 });

    // 真实 sender 的 watch 会立刻 tick 一次；桩不主动，手动推一次「在跑」
    sender.watchers[0]?.({
      gid: 'gid-1',
      status: 'active',
      completedLength: 100,
      totalLength: 1024,
    } as unknown as Aria2Task);
    await vi.waitFor(() => expect((root.querySelector('.total') as HTMLElement).hidden).toBe(false), {
      timeout: 5000,
      interval: 50,
    });

    // 推一次 removed（真实场景：任务下完出队，tellStatus 就查不到了）
    sender.watchers[0]?.({ gid: 'gid-1', status: 'removed', completedLength: 0, totalLength: 0 } as unknown as Aria2Task);

    // 关键：进度登记必须被清掉，否则总进度会一直停在 0B/s
    await vi.waitFor(() => expect((root.querySelector('.total') as HTMLElement).hidden).toBe(true), {
      timeout: 5000,
      interval: 50,
    });
  });
});

describe('暂停状态刷新后仍能取回', () => {
  it('被暂停的任务认领回来，并显示「继续」而不是「暂停」', async () => {
    const uri = 'https://files.nexus-cdn.com/1704/500/sample-mod-500-1000-1.0-1762702023.zip';
    const pausedTask = {
      gid: 'gid-paused',
      status: 'paused',
      completedLength: 512,
      totalLength: 1024,
      downloadSpeed: 0,
      errorMessage: '',
      dir: '/downloads',
      files: [{ index: '1', path: '/x', length: '1024', completedLength: '512', selected: 'true', uri }],
    } as unknown as Aria2Task;

    const { mountFilePanel } = await import('../src/page/file-panel');
    const container = document.getElementById('dock') as HTMLElement;
    await mountFilePanel(
      container,
      {
        summary: () => 'Sample Mod',
        load: async () => ({
          gameId: '1704',
          files: [{ fileId: '1000', name: 'Sample Mod 0', version: '1.0', sizeInBytes: 1024, uri, modId: 500 }],
        }),
        modIdFor: () => 500,
        folderFor: () => 'Sample Game/Sample Mod 0',
        backfillModId: 500,
      },
      {
        gqlTransport: stubTransport(1),
        fetchImpl: stubFetch(),
        settings: settingsOf(),
        aria2Sender: stubSender(),
        aria2Ready: true,
        listActiveTasks: async () => [pausedTask],
      },
    );

    const root = (document.querySelector('nexus-dl-panel') as HTMLElement).shadowRoot as ShadowRoot;
    const row = root.querySelector('nexus-dl-file-row') as HTMLElement;
    // 暂停的任务不算「在跑」，但必须能被认领回来并给出恢复入口
    await vi.waitFor(() => expect(row.hasAttribute('paused')).toBe(true), { timeout: 5000, interval: 50 });
    expect(row.shadowRoot?.querySelector('button.pause span')?.textContent).toBe('继续');
  });
});

describe('切后台回来能继续恢复订阅', () => {
  it('页面回到前台时重新认领在跑的任务', async () => {
    const uri = 'https://files.nexus-cdn.com/1704/500/sample-mod-500-1000-1.0-1762702023.zip';
    const task = {
      gid: 'gid-late',
      status: 'active',
      completedLength: 256,
      totalLength: 1024,
      downloadSpeed: 0,
      errorMessage: '',
      dir: '/downloads',
      files: [{ index: '1', path: '/x', length: '1024', completedLength: '256', selected: 'true', uri }],
    } as unknown as Aria2Task;

    // 首次挂载时 aria2 那边还没有任务（或读不到），回前台后才读到
    let hasTask = false;
    const listActive = async (): Promise<Aria2Task[]> => (hasTask ? [task] : []);

    const { mountFilePanel } = await import('../src/page/file-panel');
    const container = document.getElementById('dock') as HTMLElement;
    await mountFilePanel(
      container,
      {
        summary: () => 'Sample Mod',
        load: async () => ({
          gameId: '1704',
          files: [{ fileId: '1000', name: 'Sample Mod 0', version: '1.0', sizeInBytes: 1024, uri, modId: 500 }],
        }),
        modIdFor: () => 500,
        folderFor: () => 'Sample Game/Sample Mod 0',
        backfillModId: 500,
      },
      {
        gqlTransport: stubTransport(1),
        settings: settingsOf(),
        aria2Sender: stubSender(),
        probeAria2: async () => true,
        listActiveTasks: listActive,
      },
    );

    const root = (container.querySelector('nexus-dl-panel') as HTMLElement).shadowRoot as ShadowRoot;
    // 首次没任务，行还是普通状态
    expect(root.querySelector('nexus-dl-file-row')?.getAttribute('state')).not.toBe('downloading');

    // 模拟切后台再回来
    hasTask = true;
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));

    await vi.waitFor(
      () => expect(root.querySelector('nexus-dl-file-row')?.getAttribute('state')).toBe('downloading'),
      { timeout: 5000, interval: 50 },
    );
    expect(root.querySelector('.status')?.textContent).toContain('已恢复 1 个');
  });
});

