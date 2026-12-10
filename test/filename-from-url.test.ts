// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { buildFileName } from '../src/page/detail';
import type { ModFileEntry } from '../src/page/gql';

/**
 * 落盘文件名必须与站点真名一致。
 *
 * 站点生成的直链形态是：
 *   https://files.nexus-cdn.com/<gameId>/<modId>/<标题>-<modId>-<fileId>-<版本>-<时间戳>.<ext>?md5=…
 * 落盘期望就是去掉域名与查询串的那一段。
 *
 * 踩过的坑：拿接口里的 `file.name`（显示标题，不带扩展名）当文件名，
 * 结果落出一个无后缀文件，双击打不开。
 *
 * 测试数据全部随机生成，不写死任何真实链接——写死真实地址既不必要，
 * 也会把现场数据带进仓库。
 */

interface LeafParts {
  title: string;
  modId: number;
  fileId: number;
  version: string;
  stamp: number;
  ext: string;
}

function randomTitle(): string {
  const token = Math.random().toString(36).slice(2, 8);
  return `Mod ${token} Adjust`;
}

/** 按站点命名规则拼出「文件名叶子」 */
function leafOf(parts: LeafParts): string {
  return `${parts.title}-${parts.modId}-${parts.fileId}-${parts.version}-${parts.stamp}.${parts.ext}`;
}

/** 拼出带随机签名参数的 CDN 直链 */
function cdnUrlOf(parts: LeafParts): string {
  const gameId = 1000 + Math.floor(Math.random() * 9000);
  const signature = Math.random().toString(36).slice(2, 12);
  const expiry = 1_700_000_000 + Math.floor(Math.random() * 10_000_000);
  return `https://files.nexus-cdn.com/${gameId}/${parts.modId}/${encodeURIComponent(leafOf(parts))}?md5=${signature}&expires=${expiry}&user_id=${Math.floor(Math.random() * 1_000_000)}`;
}

function makeFile(overrides: Partial<ModFileEntry> = {}): ModFileEntry {
  return {
    fileId: String(Math.floor(Math.random() * 9000) + 100),
    name: randomTitle(),
    version: '1.0',
    sizeInBytes: 1_000_000 + Math.floor(Math.random() * 20_000_000),
    category: 'MAIN',
    primary: true,
    totalDownloads: 0,
    uri: '',
    ...overrides,
  };
}

function randomParts(): LeafParts {
  return {
    title: randomTitle(),
    modId: Math.floor(Math.random() * 900) + 100,
    fileId: Math.floor(Math.random() * 90) + 10,
    version: '2-1',
    stamp: 1_700_000_000 + Math.floor(Math.random() * 100_000_000),
    ext: 'zip',
  };
}

describe('落盘文件名', () => {
  it('优先用 CDN 直链末段，等于站点生成的真名', () => {
    const parts = randomParts();
    expect(buildFileName(makeFile(), cdnUrlOf(parts))).toBe(leafOf(parts));
  });

  it('查询串不会混进文件名', () => {
    const parts = randomParts();
    const name = buildFileName(makeFile(), cdnUrlOf(parts));
    expect(name).not.toContain('md5');
    expect(name).not.toContain('expires');
  });

  it('各种压缩扩展名都能保住', () => {
    for (const ext of ['zip', '7z', 'rar']) {
      const parts = { ...randomParts(), ext };
      expect(buildFileName(makeFile(), cdnUrlOf(parts)).endsWith(`.${ext}`)).toBe(true);
    }
  });

  it('直链没有扩展名时，用标题接上兜底扩展名', () => {
    const title = randomTitle();
    const name = buildFileName(makeFile({ name: title }), 'https://cdn.example/download');
    expect(name).toBe(`${title}.zip`);
  });

  it('标题里含非法字符时清洗掉，但扩展名保留', () => {
    const name = buildFileName(makeFile({ name: 'A: B/C? <D>' }), 'https://cdn.example/download');
    expect(name.endsWith('.zip')).toBe(true);
    expect(name).not.toContain('/');
    expect(name).not.toContain(':');
  });
});
