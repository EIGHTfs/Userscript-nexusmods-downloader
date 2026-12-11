// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  isFileRowDownloaded,
  matchDownloadedByName,
  readDownloadedFileNames,
} from '../src/page/downloaded-mark';

/**
 * 页面「已下载」信号识别。
 *
 * 站点在文件行上用两种信号：行容器带 stat-downloaded 类，或行内有
 * material-icons 且 title 含 downloaded。文件行没有 fileId，只能按文件名回匹配。
 */

beforeEach(() => {
  document.body.innerHTML = '';
});

function row(html: string): Element {
  const list = document.createElement('ul');
  list.innerHTML = html;
  document.body.append(list);
  return list.firstElementChild as Element;
}

describe('单行判定', () => {
  it('行容器带 stat-downloaded 即算已下载', () => {
    expect(isFileRowDownloaded(row('<li class="stat-downloaded"><p>Some Mod</p></li>'))).toBe(true);
  });

  it('行内有 title 含 downloaded 的图标也算', () => {
    expect(
      isFileRowDownloaded(
        row('<li><p>Some Mod</p><i class="material-icons" title="downloaded"></i></li>'),
      ),
    ).toBe(true);
  });

  it('两种信号都没有就是没下载过', () => {
    expect(isFileRowDownloaded(row('<li><p>Some Mod</p></li>'))).toBe(false);
  });

  it('null / undefined 不抛错', () => {
    expect(isFileRowDownloaded(null)).toBe(false);
    expect(isFileRowDownloaded(undefined)).toBe(false);
  });
});

describe('整页扫描', () => {
  it('把带信号的行名收进集合（已归一化）', () => {
    document.body.innerHTML = `
      <ul>
        <li class="stat-downloaded"><p>Downloaded Mod</p></li>
        <li><p>Fresh Mod</p></li>
        <li><p>Icon Mod</p><i class="material-icons" title="downloaded"></i></li>
      </ul>
    `;
    const names = readDownloadedFileNames();
    expect(names.has('downloaded mod')).toBe(true);
    expect(names.has('icon mod')).toBe(true);
    expect(names.has('fresh mod')).toBe(false);
  });

  it('没有 <p> 的行不会被误收', () => {
    document.body.innerHTML = `<ul><li class="stat-downloaded"></li></ul>`;
    expect(readDownloadedFileNames().size).toBe(0);
  });

  it('空页面返回空集合', () => {
    expect(readDownloadedFileNames().size).toBe(0);
  });
});

describe('与接口名回匹配', () => {
  it('完全一致时命中', () => {
    expect(matchDownloadedByName('Some Mod', new Set(['some mod']))).toBe(true);
  });

  it('行名带版本后缀时也能命中', () => {
    expect(matchDownloadedByName('Some Mod', new Set(['some mod 1.2']))).toBe(true);
  });

  it('对不上时返回 false（不硬猜）', () => {
    expect(matchDownloadedByName('Some Mod', new Set(['other mod']))).toBe(false);
  });

  it('空集合与空名字都返回 false', () => {
    expect(matchDownloadedByName('Some Mod', new Set())).toBe(false);
    expect(matchDownloadedByName('', new Set(['some mod']))).toBe(false);
  });
});
