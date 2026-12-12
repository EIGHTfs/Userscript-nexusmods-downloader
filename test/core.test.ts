import { describe, expect, it } from 'vitest';
import { archiveFolderPath, collectionFolderPath, collectionRootPath, sanitizeFolderName } from '../src/core/archive';
import { sanitizeFileName } from '../src/core/filename';
import {
  fileNameFromUrl,
  normalizeFileName,
  parseNexusCdnUrl,
  parseNexusFileNameVersion,
} from '../src/core/url';

// 真实形态的直链：鉴权在查询串（md5/expires/user_id），路径末段是文件名
const CDN_URL =
  'https://files.nexus-cdn.com/5577/997/Character%20Anti%20Censorship%2099%20P-997-1-1778285942.zip?md5=abc&expires=1765457006&user_id=12345';

describe('URL 解析', () => {
  it('取 URL 末段并解码', () => {
    expect(fileNameFromUrl(CDN_URL)).toBe('Character Anti Censorship 99 P-997-1-1778285942.zip');
    expect(fileNameFromUrl('https://example.com/a/b/c.7z?x=1')).toBe('c.7z');
    expect(fileNameFromUrl('不是 URL')).toBe('');
  });

  it('认出 N 网 CDN 直链并拆出游戏/模组/文件名', () => {
    expect(parseNexusCdnUrl(CDN_URL)).toEqual({
      gameId: '5577',
      modId: '997',
      fileName: 'Character Anti Censorship 99 P-997-1-1778285942.zip',
    });
  });

  it('不是 N 网 CDN 的一律返回 null（图片直链就属于这种）', () => {
    expect(parseNexusCdnUrl('https://staticdelivery.nexusmods.com/images/5477/a.png')).toBeNull();
    expect(parseNexusCdnUrl('')).toBeNull();
  });
});

describe('文件名里解出显示名与版本', () => {
  it('按 modId 定位尾巴，名字里自带的数字不被吃进版本', () => {
    expect(parseNexusFileNameVersion('Character Anti Censorship 99 P-997-1-1778285942.zip', 997)).toEqual({
      name: 'Character Anti Censorship 99 P',
      version: '1',
    });
  });

  it('多段版本号拼成点分', () => {
    expect(parseNexusFileNameVersion('Illustration Anti Censorship-997-2-1778351423.zip', '997')).toEqual({
      name: 'Illustration Anti Censorship',
      version: '2',
    });
  });

  it('不带 modId 时退回「任意数字段」，仍取最短名字', () => {
    expect(parseNexusFileNameVersion('Mods-909-1-0-1765457006.7z')).toEqual({
      name: 'Mods',
      version: '1.0',
    });
  });

  it('不符合站点命名的一律 null，不硬猜', () => {
    expect(parseNexusFileNameVersion('随便一个文件.zip', 997)).toBeNull();
  });

  it('归一化只压空白与大小写，用于比较同名', () => {
    expect(normalizeFileName('  Character   Anti  Censorship ')).toBe('character anti censorship');
    expect(normalizeFileName(undefined as unknown as string)).toBe('');
  });
});

describe('磁盘文件名清理', () => {
  it('非法字符按映射表换成空格，并保住扩展名', () => {
    expect(sanitizeFileName('a/b:c*d?.zip')).toBe('a b c d .zip');
  });

  it('超长时截主干、保住扩展名', () => {
    const long = 'x'.repeat(200) + '.7z';
    const result = sanitizeFileName(long);
    expect(result.length).toBeLessThanOrEqual(120);
    expect(result.endsWith('.7z')).toBe(true);
  });

  it('空值走兜底', () => {
    expect(sanitizeFileName('')).toBe('file.zip');
    expect(sanitizeFileName(null, 'named.zip')).toBe('named.zip');
  });
});

describe('归档目录', () => {
  it('游戏名 + Mod 名两级，冒号走映射表变全角', () => {
    expect(archiveFolderPath('Snowbreak: Containment Zone', 'Haru/Purelight')).toBe(
      'Snowbreak：Containment Zone/Haru Purelight',
    );
  });

  it('游戏名缺失时只留 Mod 名一级，不塞无意义的中间层', () => {
    expect(archiveFolderPath('', 'Mod A')).toBe('Mod A');
    expect(archiveFolderPath(null, 'Mod A')).toBe('Mod A');
  });

  it('合集目录多一层「合集名 r编号」', () => {
    expect(collectionFolderPath('Skyrim Special Edition', 'Just Body Physics', 1, 'CBBE 3BA (3BBB)')).toBe(
      'Skyrim Special Edition/Just Body Physics r1/CBBE 3BA (3BBB)',
    );
  });

  it('合集名缺失时退化成两级，不编一个合集目录', () => {
    expect(collectionFolderPath('Skyrim Special Edition', '', 1, 'Mod A')).toBe('Skyrim Special Edition/Mod A');
    expect(collectionFolderPath('', '', 1, 'Mod A')).toBe('Mod A');
  });

  it('合集编号缺失时按 r1 记，避免目录名里出现 r0 或 rNaN', () => {
    expect(collectionFolderPath('G', 'C', 0, 'M')).toBe('G/C r1/M');
    expect(collectionFolderPath('G', 'C', Number.NaN, 'M')).toBe('G/C r1/M');
  });

  it('合集根目录不带 mod 层（媒体图属于整份合集）', () => {
    expect(collectionRootPath('Skyrim Special Edition', 'Just Body Physics', 1)).toBe(
      'Skyrim Special Edition/Just Body Physics r1',
    );
    expect(collectionRootPath('G', 'C', 21)).toBe('G/C r21');
  });

  it('合集根目录在缺名字时逐级退化，不产出空段或 unknown-mod', () => {
    expect(collectionRootPath('G', '', 1)).toBe('G');
    expect(collectionRootPath('', 'C', 1)).toBe('C r1');
    expect(collectionRootPath('', '', 1)).toBe('');
  });

  it('目录名去掉点结尾，否则 Windows 建不出来', () => {
    expect(sanitizeFolderName('name.')).toBe('name');
    expect(sanitizeFolderName('   ')).toBe('unknown-mod');
  });

  it('目录名超长截断到 80', () => {
    expect(sanitizeFolderName('y'.repeat(200)).length).toBe(80);
  });
});
