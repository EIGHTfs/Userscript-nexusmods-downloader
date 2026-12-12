// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  isFileRowDownloaded,
  matchDownloaded,
  matchDownloadedByName,
  readDownloadedFileNames,
  readDownloadedMarks,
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
  it('只有归一化全等才算命中', () => {
    expect(matchDownloadedByName('Shadow_Ka skimpy', new Set(['shadow_ka skimpy']))).toBe(true);
  });

  it('名字互为前缀不算命中（否则 ModName 与 ModName Hotfix 会互相串标）', () => {
    expect(matchDownloadedByName('Shadow_Ka skimpy', new Set(['shadow_ka skimpy 1.2']))).toBe(false);
    expect(matchDownloadedByName('Shadow_Ka skimpy 1.2', new Set(['shadow_ka skimpy']))).toBe(false);
  });

  it('对不上时返回 false（不硬猜）', () => {
    expect(matchDownloadedByName('Shadow_Ka skimpy', new Set(['other file']))).toBe(false);
  });

  it('空集合与空名字都返回 false', () => {
    expect(matchDownloadedByName('Shadow_Ka skimpy', new Set())).toBe(false);
    expect(matchDownloadedByName('', new Set(['shadow_ka skimpy']))).toBe(false);
  });
});

/**
 * 按 fileId 判已下载。
 *
 * 真实场景（离线存档实测）：同一个 mod 有两个同名文件行，
 *   fileId 1555（v1.1）与 fileId 41（v1.0.0），站点只在 41 那行标了已下载。
 * 按名字判会把两行都标上，用户会以为新版也下过了。
 */
describe('按 fileId 判已下载', () => {
  const MOD_STAT_BAR = `<ul class="stats"><li class="stat-downloaded"><div class="titlestat">Downloaded</div></li></ul>`;

  beforeEach(() => {
    document.body.innerHTML = `
      ${MOD_STAT_BAR}
      <dl class="file-expander">
        <dt class="file-expander-header" data-id="1555">
          <p>Shadow_Ka skimpy</p>
          <div class="file-download-stats"></div>
        </dt>
        <dt class="file-expander-header" data-id="41">
          <p>Shadow_Ka skimpy</p>
          <i class="material-icons" title="You downloaded this mod file on 14 Jan 2024">cloud_download</i>
        </dt>
      </dl>`;
  });

  it('只认被标记的那一行，同名不同版本不会一起点亮', () => {
    const marks = readDownloadedMarks();
    expect([...marks.ids]).toEqual(['41']);
    expect(matchDownloaded({ fileId: '41', name: 'Shadow_Ka skimpy' }, marks)).toBe(true);
    expect(matchDownloaded({ fileId: '1555', name: 'Shadow_Ka skimpy' }, marks)).toBe(false);
  });

  it('文件行内的 li.stat-downloaded 也算已下载', () => {
    document.body.innerHTML = `
      <dl>
        <dt class="file-expander-header" data-id="77">
          <p>Some File</p>
          <ul class="stats"><li class="stat-downloaded">1</li></ul>
        </dt>
      </dl>`;
    expect([...readDownloadedMarks().ids]).toEqual(['77']);
  });

  it('页面顶部的 mod 统计栏不会被当成文件行（它不在 data-id 行内）', () => {
    document.body.innerHTML = MOD_STAT_BAR;
    expect(readDownloadedMarks().ids.size).toBe(0);
  });

  it('页面给了 fileId 时就不再按名字兜底', () => {
    const marks = readDownloadedMarks();
    // 名字一样，但 fileId 不在标记集合里 → 判未下载
    expect(matchDownloaded({ fileId: '9001', name: 'Shadow_Ka skimpy' }, marks)).toBe(false);
  });

  it('页面完全没有 fileId 标记时才按名字兜底', () => {
    document.body.innerHTML = `
      <div><p>Shadow_Ka skimpy</p><i class="material-icons" title="You downloaded this mod file">cloud_download</i></div>`;
    const marks = readDownloadedMarks();
    expect(marks.ids.size).toBe(0);
    expect(matchDownloaded({ fileId: '1555', name: 'Shadow_Ka skimpy' }, marks)).toBe(true);
  });
});
