import { afterEach, describe, expect, it, vi } from 'vitest';
import { downloadToFolder } from '../src/channel/browser';
import { archiveFolderPath } from '../src/core/archive';

/**
 * 归档落点的端到端契约。
 *
 * 用户看到的应该是「游戏名/Mod名/文件名」，图片进同名目录下的 images/。
 * 这三层任何一层拼错，文件就会散落在下载根目录或别的 mod 目录里 ——
 * 这是最容易被「换一条通道」悄悄破坏的地方。
 */

/** 记录实际创建过的目录链，用来断言落点 */
function makeRoot() {
  const created: string[] = [];
  const fileWrites: string[] = [];

  function makeDir(path: string) {
    return {
      name: path.split('/').pop() ?? '',
      kind: 'directory',
      async getDirectoryHandle(name: string) {
        const next = path ? `${path}/${name}` : name;
        created.push(next);
        return makeDir(next);
      },
      async getFileHandle(name: string) {
        fileWrites.push(path ? `${path}/${name}` : name);
        return {
          name,
          async createWritable() {
            return { seek: async () => undefined, write: async () => undefined, close: async () => undefined };
          },
          async getFile() {
            return { size: 0 };
          },
        };
      },
      async removeEntry() {
        return undefined;
      },
    };
  }

  return { root: makeDir('') as unknown as FileSystemDirectoryHandle, created, fileWrites };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('归档落点', () => {
  it('文件落到「游戏名/Mod名/文件名」三层', async () => {
    vi.stubGlobal('fetch', async () =>
      new Response(new Uint8Array(1024), { status: 200, headers: { 'content-length': '1024' } }),
    );

    const { root, created, fileWrites } = makeRoot();
    const folder = archiveFolderPath('Some Game', 'Some Mod');

    await downloadToFolder(root, {
      url: 'https://cdn/x/file.zip',
      directoryPath: folder,
      fileName: 'file.zip',
      totalBytes: 1024,
    });

    // 目录逐级创建：游戏名 → 游戏名/Mod名
    expect(created).toEqual(['Some Game', 'Some Game/Some Mod']);
    expect(fileWrites).toEqual(['Some Game/Some Mod/file.zip']);
  });

  it('图片落到同一 mod 目录下的 images/', async () => {
    vi.stubGlobal('fetch', async () =>
      new Response(new Uint8Array(512), { status: 200, headers: { 'content-length': '512' } }),
    );

    const { root, created, fileWrites } = makeRoot();
    const folder = archiveFolderPath('Some Game', 'Some Mod');

    await downloadToFolder(root, {
      url: 'https://images.nexusmods.com/cover.png',
      directoryPath: `${folder}/images`,
      fileName: 'cover.png',
      totalBytes: 512,
    });

    expect(created).toContain('Some Game/Some Mod/images');
    expect(fileWrites).toEqual(['Some Game/Some Mod/images/cover.png']);
  });

  it('没有目录层级时直接落在根（不额外造空目录）', async () => {
    vi.stubGlobal('fetch', async () =>
      new Response(new Uint8Array(256), { status: 200, headers: { 'content-length': '256' } }),
    );

    const { root, created, fileWrites } = makeRoot();

    await downloadToFolder(root, {
      url: 'https://cdn/x/file.zip',
      directoryPath: '',
      fileName: 'file.zip',
      totalBytes: 256,
    });

    expect(created).toEqual([]);
    expect(fileWrites).toEqual(['file.zip']);
  });

  it('目录名清洗后仍保持两层结构（非法字符不影响层级）', async () => {
    vi.stubGlobal('fetch', async () =>
      new Response(new Uint8Array(128), { status: 200, headers: { 'content-length': '128' } }),
    );

    const { root, created } = makeRoot();
    const folder = archiveFolderPath('Game: Name', 'Mod?Name');

    await downloadToFolder(root, {
      url: 'https://cdn/x/file.zip',
      directoryPath: folder,
      fileName: 'file.zip',
      totalBytes: 128,
    });

    // 清洗后仍是两层：不允许出现 `/` 把目录拆成三层
    expect(created).toHaveLength(2);
    expect(created[0]).not.toContain('/');
  });
});
