import { beforeEach, describe, expect, it } from 'vitest';
import {
  isDownloaded,
  loadDownloaded,
  markDownloaded,
  pruneSize,
  unmarkDownloaded,
} from '../src/core/downloaded';
import {
  DEFAULT_SETTINGS,
  loadSettings,
  normalizeInteger,
  saveSettings,
} from '../src/core/settings';
import { __resetMemoryStore, readJson, writeJson, writeRawText } from '../src/core/storage';
import { storageKey } from '../src/core/brand';

beforeEach(() => {
  // 每条用例从干净存储开始：模块级内存实现是跨用例共享的
  __resetMemoryStore();
});

describe('存储适配层', () => {
  it('没有 GM_* 时退回内存实现，读回自己写的值', () => {
    writeJson('probe', { a: 1 });
    expect(readJson('probe', { a: 0 })).toEqual({ a: 1 });
  });

  it('坏 JSON 当没有处理，不让一个坏值卡住脚本', () => {
    // 直接写坏内容，模拟历史遗留或别的脚本写脏
    writeRawText('broken', '{ 这不是 JSON');
    expect(readJson('broken', { fallback: true })).toEqual({ fallback: true });
  });

  it('存储键带统一前缀，不与别的脚本抢同一份存储', () => {
    writeJson('probe', 1);
    expect(storageKey('probe')).toContain('.');
  });
});

describe('设置读写', () => {
  it('没存过时返回默认值', () => {
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it('只改传入的字段，其余保持原样', () => {
    saveSettings({ aria2Token: 'secret' });
    const next = saveSettings({ aria2Connections: 4 });
    expect(next.aria2Token).toBe('secret');
    expect(next.aria2Connections).toBe(4);
    expect(next.imageBatchLimit).toBe(DEFAULT_SETTINGS.imageBatchLimit);
  });

  it('老配置缺字段时用默认值补齐（不会读到 undefined）', () => {
    // 模拟旧版本只存过 aria2Url 的配置
    writeJson('settings', { aria2Url: 'http://aria2.local:6800/jsonrpc' });
    const settings = loadSettings();
    expect(settings.aria2Url).toBe('http://aria2.local:6800/jsonrpc');
    expect(settings.aria2Connections).toBe(DEFAULT_SETTINGS.aria2Connections);
    expect(settings.autoArchive).toBe(DEFAULT_SETTINGS.autoArchive);
  });

  it('数值字段做范围归一，字符串与 NaN 都能兜住', () => {
    expect(normalizeInteger('12', 8, 1, 16)).toBe(12);
    expect(normalizeInteger('abc', 8, 1, 16)).toBe(8);
    expect(normalizeInteger(undefined, 8, 1, 16)).toBe(8);
    expect(normalizeInteger(99, 8, 1, 16)).toBe(16);
    expect(normalizeInteger(-5, 8, 1, 16)).toBe(1);
    expect(normalizeInteger(3.9, 8, 1, 16)).toBe(3);
  });
});

describe('已下载记录', () => {
  it('标记后可查到，取消后查不到', () => {
    markDownloaded('2092');
    expect(isDownloaded('2092')).toBe(true);
    unmarkDownloaded('2092');
    expect(isDownloaded('2092')).toBe(false);
  });

  it('空 id 不记也不查（防止把 undefined 写成一个键）', () => {
    markDownloaded('');
    markDownloaded(undefined as unknown as string);
    expect(Object.keys(loadDownloaded())).toHaveLength(0);
  });

  it('重复标记只更新时间戳，不会重复占位', () => {
    markDownloaded('2092', 1000);
    markDownloaded('2092', 2000);
    const record = loadDownloaded();
    expect(Object.keys(record)).toHaveLength(1);
    expect(record['2092']).toBe(2000);
  });

  it('超过上限时淘汰最旧的，保留最新的', () => {
    const limit = pruneSize();
    // 一次写入预置满额记录：逐条 mark 会触发上千次全量序列化，把测试拖到秒级
    const seeded: Record<string, number> = {};
    for (let index = 0; index < limit; index += 1) seeded[`old${index}`] = index;
    writeJson('downloaded', seeded);

    markDownloaded('newest', limit + 100);

    const record = loadDownloaded();
    expect(Object.keys(record)).toHaveLength(limit);
    expect(record['old0']).toBeUndefined();      // 时间戳最小的被淘汰
    expect(record['newest']).toBe(limit + 100);  // 新记的必须留下
  });
});
