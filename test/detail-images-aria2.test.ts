// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { mountDetailPanel } from '../src/page/detail';
import { __resetMemoryStore } from '../src/core/storage';
import type { Aria2SenderLike } from '../src/channel/aria2-send';
import type { GqlTransport } from '../src/page/gql';
import { tag } from '../src/core/brand';

/**
 * 图片 → aria2：分批投递到 images 子目录，发送成功才计数。
 *
 * 用假发送器是为了能断言「发了几次、每次带什么 dir/out」——
 * 真 aria2 在测试环境不存在。
 */

function makeTransport(pictureUrl: string): GqlTransport {
  return async (_query, _variables, operationName) => {
    if (operationName === 'GameByDomain') return { game: { id: '5577', name: 'Test Game' } };
    if (operationName === 'ModName') return { mod: { name: 'Test Mod', viewerDownloaded: false, pictureUrl } };
    return {
      modFiles: [
        {
          fileId: '3001',
          name: 'Some File',
          version: '1.0',
          sizeInBytes: 1024,
          category: 'MAIN',
          primary: true,
          totalDownloads: 0,
          uri: '',
        },
      ],
    };
  };
}

interface SentImage {
  url: string;
  dir?: string;
  out?: string;
}

function makeSender(failOnIndex = -1) {
  const sent: SentImage[] = [];
  const sender = {
    sent,
    async send(request: SentImage) {
      if (failOnIndex >= 0 && sent.length === failOnIndex) throw new Error('模拟发送失败');
      sent.push(request);
      return `gid-${sent.length}`;
    },
    watch: () => ({ stop: () => undefined }),
    remove: async () => undefined,
  };
  return sender;
}

/** 造一个图库：站点把原图放在 data-src 上 */
function makeGallery(count: number): void {
  document.body.insertAdjacentHTML(
    'beforeend',
    `<ul class="thumbgallery">${Array.from({ length: count }, (_, index) => `<li class="thumb" data-src="https://images.nexusmods.com/gallery-${index}.png"></li>`).join('')}</ul>`,
  );
}

async function mount(sender: ReturnType<typeof makeSender>) {
  const container = document.createElement('div');
  document.body.append(container);
  const controller = await mountDetailPanel(container, {
    gqlTransport: makeTransport('https://images.nexusmods.com/cover.png'),
    settings: {
      archiveRoot: '/archive',
      autoArchive: true,
      aria2Url: 'http://aria2.test:6800/jsonrpc',
      aria2Token: '',
      aria2Connections: 8,
      imageBatchLimit: 2,
      imageFolder: true,
    },
    aria2Ready: true,
    aria2Sender: sender as unknown as Aria2SenderLike,
    href: 'https://www.nexusmods.com/testgame/mods/1',
  });
  if (!controller) throw new Error('面板未挂载');
  return controller;
}

/** 点工具条的「图片→aria2」 */
function clickImagesAria2(controller: Awaited<ReturnType<typeof mount>>): void {
  const button = controller.panel.shadowRoot?.querySelector('button[data-tool="images-aria2"]') as HTMLButtonElement;
  button.click();
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  __resetMemoryStore();
  document.body.innerHTML = '';
});

describe('图片 → aria2', () => {
  it('把图库与封面一起投递到 images 子目录', async () => {
    makeGallery(3);
    const sender = makeSender();
    const controller = await mount(sender);

    clickImagesAria2(controller);
    await flush();
    await flush();

    // 3 张图库 + 1 张封面
    expect(sender.sent).toHaveLength(4);
    expect(sender.sent.every((item) => item.dir === '/archive/Test Game/Test Mod/images')).toBe(true);
    // 文件名必须带扩展名，否则 aria2 会落出无后缀文件
    expect(sender.sent.every((item) => /\.png$/i.test(item.out ?? ''))).toBe(true);
  });

  it('按批大小切分投递（不会一次塞满队列）', async () => {
    makeGallery(5);
    const sender = makeSender();
    const controller = await mount(sender);

    clickImagesAria2(controller);
    // 批间有间隔，等多拍
    for (let index = 0; index < 6; index += 1) await flush();
    await new Promise((resolve) => setTimeout(resolve, 400));

    expect(sender.sent).toHaveLength(6);
  });

  it('未配置归档根目录时不传 dir，交给 aria2 自己的下载目录', async () => {
    makeGallery(1);
    const sender = makeSender();
    const container = document.createElement('div');
    document.body.append(container);
    const controller = await mountDetailPanel(container, {
      gqlTransport: makeTransport(''),
      settings: {
        archiveRoot: '',
        autoArchive: true,
        aria2Url: 'http://aria2.test:6800/jsonrpc',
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

    clickImagesAria2(controller);
    await flush();
    await flush();

    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0].dir).toBeUndefined();
  });

  it('aria2 未连通时按钮就是禁用的，点了也不会投递', async () => {
    makeGallery(2);
    const sender = makeSender();
    const container = document.createElement('div');
    document.body.append(container);
    const controller = await mountDetailPanel(container, {
      gqlTransport: makeTransport(''),
      settings: {
        archiveRoot: '/archive',
        autoArchive: true,
        aria2Url: 'http://aria2.test:6800/jsonrpc',
        aria2Token: '',
        aria2Connections: 8,
        imageBatchLimit: 20,
        imageFolder: true,
      },
      aria2Ready: false,
      aria2Sender: sender as unknown as Aria2SenderLike,
      href: 'https://www.nexusmods.com/testgame/mods/1',
    });
    if (!controller) throw new Error('面板未挂载');

    const button = controller.panel.shadowRoot?.querySelector('button[data-tool="images-aria2"]') as HTMLButtonElement;
    // 置灰比「点了才报错」好：用户不用先试一次才知道连不上
    expect(button.disabled).toBe(true);

    clickImagesAria2(controller);
    await flush();
    expect(sender.sent).toHaveLength(0);
  });

  it('没有可下载图片时明确说没找到，而不是静默成功', async () => {
    const sender = makeSender();
    const container = document.createElement('div');
    document.body.append(container);
    const controller = await mountDetailPanel(container, {
      gqlTransport: makeTransport(''),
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
      href: 'https://www.nexusmods.com/testgame/mods/1',
    });
    if (!controller) throw new Error('面板未挂载');

    clickImagesAria2(controller);
    await flush();

    expect(sender.sent).toHaveLength(0);
    const status = controller.panel.shadowRoot?.querySelector('.status') as HTMLElement;
    expect(status.textContent).toContain('没找到');
  });
});

describe('工具条按钮可用性', () => {
  it('aria2 连通时「图片→aria2」可点', async () => {
    const sender = makeSender();
    const controller = await mount(sender);
    const button = controller.panel.shadowRoot?.querySelector('button[data-tool="images-aria2"]') as HTMLButtonElement;
    expect(button.disabled).toBe(false);
  });

  it('组件标签名仍带统一前缀（防止注册被破坏）', () => {
    expect(customElements.get(tag('panel'))).toBeTruthy();
  });
});
