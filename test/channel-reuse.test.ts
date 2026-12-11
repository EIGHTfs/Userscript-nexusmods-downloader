import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { archiveFolderPath } from '../src/core/archive';
import { sanitizeFileName } from '../src/core/filename';
import { SOURCE_ROOT } from './helpers/source-scan';

/**
 * 多通道复用同一套「文件名 + 目录」逻辑。
 *
 * 为什么要有这条契约：下载有三条通道（文件系统直写 / GM_download / 普通下载），
 * 如果每条各自清洗文件名、各自拼目录，同一次下载换个通道就会落到不同位置，
 * 表现为「有的文件进了文件夹、有的没进」「同一个 mod 出现两个目录」。
 * 这条测试用源码扫描钉死：清洗与拼接只能各有一处。
 */

function sourceOf(relativePath: string): string {
  return readFileSync(join(SOURCE_ROOT, relativePath), 'utf8');
}

const CHANNEL_FILES = ['channel/browser.ts', 'channel/gm-download.ts', 'channel/fallback.ts'];

describe('命名逻辑只有一处', () => {
  it('各下载通道不自己清洗文件名（只接收调用方给的名字）', () => {
    for (const path of CHANNEL_FILES) {
      const text = sourceOf(path);
      expect(text.includes('sanitizeFileName'), `${path} 不该自己清洗文件名`).toBe(false);
    }
  });

  it('各下载通道不自己拼归档目录', () => {
    for (const path of CHANNEL_FILES) {
      const text = sourceOf(path);
      expect(text.includes('archiveFolderPath'), `${path} 不该自己拼归档目录`).toBe(false);
    }
  });

  it('归档目录只由 archiveFolderPath 生成（detail 里只有一处调用）', () => {
    const text = sourceOf('page/detail.ts');
    const matches = text.match(/archiveFolderPath\(/g) ?? [];
    expect(matches).toHaveLength(1);
  });

  it('落盘文件名只由 buildFileName 生成（detail 里只有一处调用）', () => {
    const text = sourceOf('page/detail.ts');
    const matches = text.match(/buildFileName\(/g) ?? [];
    // 一次定义 + 一次调用（aria2 与浏览器通道共用同一个变量）
    expect(matches.length).toBeLessThanOrEqual(2);
  });
});

describe('命名规则本身', () => {
  it('清洗结果以映射表为准：表里覆盖的按表换，没覆盖的才用下划线兜底', () => {
    // 表里「冒号+空格」换全角冒号（长键优先），单个非法字符换空格
    expect(sanitizeFileName('a:b?.zip')).toBe('a b .zip');
    expect(archiveFolderPath('Game: Name', 'Mod?Name')).toBe('Game：Name/Mod Name');
  });

  it('表里没覆盖的非法字符走下了划线兜底', () => {
    // 控制字符不在表里，应变成下划线而不是空格
    expect(sanitizeFileName('a\u0001b.zip')).toBe('a_b.zip');
  });

  it('归档路径固定为「游戏名/Mod名」两层', () => {
    expect(archiveFolderPath('Some Game', 'Some Mod')).toBe('Some Game/Some Mod');
  });

  it('目录名不以点结尾（Windows 上建不出来）', () => {
    expect(archiveFolderPath('Game.', 'Mod.')).not.toMatch(/\.(\/|$)/);
  });
});
