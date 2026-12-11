// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { mountDetailPanel } from '../src/page/detail';
import { __resetMemoryStore } from '../src/core/storage';
import { parseCdnFileNameParts } from '../src/core/url';
import type { Aria2SenderLike } from '../src/channel/aria2-send';
import type { Aria2Task } from '../src/channel/aria2-tasks';
import type { GqlTransport, ModFileEntry } from '../src/page/gql';

/**
 * 刷新页面后认领 aria2 里已经在跑的任务。
 *
 * 不认领的后果很直接：界面上一片空白，用户以为任务丢了，再发一遍造成重复下载。
 */

const MOD_ID = '856';
const FILE_ID = '2101';

const FILE: ModFileEntry = {
  fileId: FILE_ID,
  name: 'Chenxing Eternal Watch',
  version: '2.0',
  sizeInBytes: 12_000_000,
  category: 'MAIN',
  primary: true,
  totalDownloads: 0,
  uri: '',
};

function makeTransport(): GqlTransport {
  return async (_query, _variables, operationName) => {
    if (operationName === 'GameByDomain') return { game: { id: '5577', name: 'Test Game' } };
    if (operationName === 'ModName') return { mod: { name: 'Test Mod', viewerDownloaded: false, pictureUrl: '' } };
    return { modFiles: [FILE] };
  };
}

/** 站点真名：标题-<modId>-<fileId>-<版本>-<时间戳>.zip */
const CDN_NAME = `Chenxing Eternal Watch-${MOD_ID}-${FILE_ID}-2-0-1762702023.zip`;

function taskOf(uri: string, partial: Partial<Aria2Task> = {}): Aria2Task {
  return {
    gid: 'gid-active',
    status: 'active',
    completedLength: 4_000_000,
    totalLength: 12_000_000,
    downloadSpeed: 1024,
    files: [{ path: '/archive/x.zip', uri }],
    errorMessage: '',
    ...partial,
  };
}

interface SenderStub {
  watched: string[];
  stopped: number;
  send: () => Promise<string>;
  watch: (gid: string, onUpdate: (task: Aria2Task) => void) => { stop: () => void };
  remove: () => Promise<void>;
  lastUpdate: ((task: Aria2Task) => void) | null;
}

function makeSender(): SenderStub {
  const sender: SenderStub = {
    watched: [],
    stopped: 0,
    send: async () => 'gid-new',
    watch: (gid, onUpdate) => {
      sender.watched.push(gid);
      sender.lastUpdate = onUpdate;
      return {
        stop: () => {
          sender.stopped += 1;
        },
      };
    },
    remove: async () => undefined,
    lastUpdate: null,
  };
  return sender;
}

async function mount(sender: SenderStub, tasks: Aria2Task[]) {
  const container = document.createElement('div');
  document.body.append(container);
  const controller = await mountDetailPanel(container, {
    gqlTransport: makeTransport(),
    settings: {
      archiveRoot: '/archive',
      autoArchive: true,
      aria2Url: 'http://aria2.test:6800/jsonrpc',
      aria2Token: '',
      aria2Connections: 8,
      imageBatchLimit: 20,
      imageFolder: true,
    },
    aria2Ready: true,
    aria2Sender: sender as unknown as Aria2SenderLike,
    listActiveTasks: async () => tasks,
    href: `https://www.nexusmods.com/testgame/mods/${MOD_ID}`,
  });
  if (!controller) throw new Error('面板未挂载');
  // 认领是 fire-and-forget，等一拍让它跑完
  await new Promise((resolve) => setTimeout(resolve, 0));
  return controller;
}

beforeEach(() => {
  __resetMemoryStore();
  document.body.innerHTML = '';
});

describe('CDN 文件名解析', () => {
  it('拆出 modId / fileId / 版本 / 时间戳', () => {
    expect(parseCdnFileNameParts(CDN_NAME)).toEqual({
      modId: MOD_ID,
      fileId: FILE_ID,
      version: '2-0',
      stamp: '1762702023',
    });
  });

  it('不含该模式的名字返回 null（不瞎猜）', () => {
    expect(parseCdnFileNameParts('random-file.zip')).toBeNull();
    expect(parseCdnFileNameParts('')).toBeNull();
  });
});

describe('刷新后认领活动任务', () => {
  it('属于当前 mod 的任务会被认领：行变成下载中并显示已有进度', async () => {
    const sender = makeSender();
    const controller = await mount(sender, [taskOf(`https://files.nexus-cdn.com/5577/${MOD_ID}/${encodeURIComponent(CDN_NAME)}?md5=x`)]);

    expect(sender.watched).toEqual(['gid-active']);
    const row = controller.panel.rowOf(FILE_ID);
    expect(row?.getAttribute('state')).toBe('downloading');
  });

  it('别的 mod 的任务不会被认领（进度不能串到别的面板）', async () => {
    const sender = makeSender();
    await mount(sender, [taskOf('https://files.nexus-cdn.com/5577/999/Other-999-1-1-1762702023.zip?md5=x')]);
    expect(sender.watched).toEqual([]);
  });

  it('认领后任务完成，会正常收尾（写已下载、停订阅）', async () => {
    const sender = makeSender();
    const controller = await mount(sender, [
      taskOf(`https://files.nexus-cdn.com/5577/${MOD_ID}/${encodeURIComponent(CDN_NAME)}?md5=x`),
    ]);

    sender.lastUpdate?.(taskOf('', { status: 'complete', completedLength: 12_000_000 }));

    const row = controller.panel.rowOf(FILE_ID);
    expect(row?.getAttribute('state')).toBe('done');
    expect(sender.stopped).toBeGreaterThan(0);
  });

  it('探测晚于文件列表就绪时仍然认领（两个前置条件都满足才动手）', async () => {
    const sender = makeSender();
    let resolveProbe: (value: boolean) => void = () => undefined;
    const probePending = new Promise<boolean>((resolve) => {
      resolveProbe = resolve;
    });

    const container = document.createElement('div');
    document.body.append(container);
    const controller = await mountDetailPanel(container, {
      gqlTransport: makeTransport(),
      settings: {
        archiveRoot: '/archive',
        autoArchive: true,
        aria2Url: 'http://aria2.test:6800/jsonrpc',
        aria2Token: '',
        aria2Connections: 8,
        imageBatchLimit: 20,
        imageFolder: true,
      },
      // 不给 aria2Ready，而是注入一个可控的探测：模拟「列表已就绪、探测还没回来」
      probeAria2: () => probePending,
      aria2Sender: sender as unknown as Aria2SenderLike,
      listActiveTasks: async () => [
        taskOf(`https://files.nexus-cdn.com/5577/${MOD_ID}/${encodeURIComponent(CDN_NAME)}?md5=x`),
      ],
      href: `https://www.nexusmods.com/testgame/mods/${MOD_ID}`,
    });
    if (!controller) throw new Error('面板未挂载');

    // 列表已就绪但探测未完成：此刻不该认领（否则会因状态 offline 空跑并再也不重试）
    expect(sender.watched).toEqual([]);

    resolveProbe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));

    // 探测成功后补上认领
    expect(sender.watched).toEqual(['gid-active']);
  });

  it('取活动任务失败时静默跳过，不影响文件列表显示', async () => {
    const sender = makeSender();
    const container = document.createElement('div');
    document.body.append(container);
    const controller = await mountDetailPanel(container, {
      gqlTransport: makeTransport(),
      settings: {
        archiveRoot: '/archive',
        autoArchive: true,
        aria2Url: 'http://aria2.test:6800/jsonrpc',
        aria2Token: '',
        aria2Connections: 8,
        imageBatchLimit: 20,
        imageFolder: true,
      },
      aria2Ready: true,
      aria2Sender: sender as unknown as Aria2SenderLike,
      listActiveTasks: async () => {
        throw new Error('连不上');
      },
      href: `https://www.nexusmods.com/testgame/mods/${MOD_ID}`,
    });
    if (!controller) throw new Error('面板未挂载');
    await new Promise((resolve) => setTimeout(resolve, 0));

    // 文件列表照常显示，认领失败只是没进度
    expect(controller.files()).toHaveLength(1);
    expect(sender.watched).toEqual([]);
  });
});
