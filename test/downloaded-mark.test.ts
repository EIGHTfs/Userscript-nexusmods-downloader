// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  isFileRowDownloaded,
  matchDownloadedByName,
  readDownloadedFileNames,
} from '../src/page/downloaded-mark';

/**
 * 页面「已下载」信号识别，按站点真实结构写的。
 *
 * 真实片段（离线存档里取的）：
 *   <p>Shadow_Ka skimpy</p>
 *   <i class="material-icons" title="You downloaded this mod file on 14 Jan 2024">cloud_download</i>
 *
 * 同时钉住一个曾经的误判：`li.stat-downloaded` 是 mod 统计栏，不是文件行。
 */

beforeEach(() => {
  document.body.innerHTML = '';
});

/** 按真实结构造一个文件行 */
function fileRow(name: string, downloaded: boolean): Element {
  const marker = downloaded
    ? `<i class="material-icons" title="You downloaded this mod file on 14 Jan 2024">cloud_download</i>`
    : '';
  document.body.insertAdjacentHTML(
    'beforeend',
    `<div class="file-row"><p>${name}</p>${marker}<div class="file-download-stats"></div></div>`,
  );
  return document.body.lastElementChild as Element;
}

describe('单个文件是否已下载', () => {
  it('带 downloaded 图标的行算已下载', () => {
    expect(isFileRowDownloaded(fileRow('Shadow_Ka skimpy', true))).toBe(true);
  });

  it('没有标记的行不算', () => {
    expect(isFileRowDownloaded(fileRow('Another File', false))).toBe(false);
  });

  it('null / undefined 不抛错', () => {
    expect(isFileRowDownloaded(null)).toBe(false);
    expect(isFileRowDownloaded(undefined)).toBe(false);
  });
});

describe('整页扫描', () => {
  it('收集带标记行的文件名（已归一化）', () => {
    fileRow('Shadow_Ka skimpy', true);
    fileRow('Fresh File', false);
    const names = readDownloadedFileNames();
    expect(names.has('shadow_ka skimpy')).toBe(true);
    expect(names.has('fresh file')).toBe(false);
  });

  it('mod 统计栏（li.stat-downloaded）不会被当成文件已下载', () => {
    // 真实页面里这个类出现在 mod 统计栏：<li class="stat-downloaded"><div>Downloaded</div><div>3,099</div>
    document.body.insertAdjacentHTML(
      'beforeend',
      `<ul class="stats"><li class="stat-downloaded"><div class="statitem"><div class="titlestat">Downloaded</div><div class="statvalue">3,099</div></div></li></ul>`,
    );
    expect(readDownloadedFileNames().size).toBe(0);
    expect(isFileRowDownloaded(document.querySelector('li.stat-downloaded'))).toBe(false);
  });

  it('空页面返回空集合', () => {
    expect(readDownloadedFileNames().size).toBe(0);
  });
});

describe('与接口标题回匹配', () => {
  it('完全一致时命中', () => {
    expect(matchDownloadedByName('Shadow_Ka skimpy', new Set(['shadow_ka skimpy']))).toBe(true);
  });

  it('行名带版本后缀时也能命中', () => {
    expect(matchDownloadedByName('Shadow_Ka skimpy', new Set(['shadow_ka skimpy 1.2']))).toBe(true);
  });

  it('对不上时返回 false（不硬猜）', () => {
    expect(matchDownloadedByName('Shadow_Ka skimpy', new Set(['other file']))).toBe(false);
  });

  it('空集合与空名字都返回 false', () => {
    expect(matchDownloadedByName('Shadow_Ka skimpy', new Set())).toBe(false);
    expect(matchDownloadedByName('', new Set(['shadow_ka skimpy']))).toBe(false);
  });
});
