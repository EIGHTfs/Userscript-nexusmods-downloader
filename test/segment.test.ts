import { describe, expect, it } from 'vitest';
import { formatBytes, formatEta, formatSpeed, percentOf } from '../src/core/format';
import {
  DEFAULT_SEGMENT_BYTES,
  MIN_SEGMENT_BYTES,
  STALL_TIMEOUT_MS,
  effectiveSegmentBytes,
  nextRange,
  rangeHeader,
  resolveStall,
  segmentCount,
} from '../src/core/segment';

describe('格式化', () => {
  it('容量：小于 1KB 不带小数，往上逐级进位', () => {
    expect(formatBytes(0)).toBe('0B');
    expect(formatBytes(512)).toBe('512B');
    expect(formatBytes(1536)).toBe('1.5KB');
    expect(formatBytes(18 * 1024 * 1024)).toBe('18.0MB');
    expect(formatBytes(2.5 * 1024 ** 3)).toBe('2.5GB');
  });

  it('容量：负数与 NaN 都按 0 处理，不显示 NaN', () => {
    expect(formatBytes(-100)).toBe('0B');
    expect(formatBytes(Number.NaN)).toBe('0B');
  });

  it('速度：0 也带单位后缀', () => {
    expect(formatSpeed(0)).toBe('0B/s');
    expect(formatSpeed(1024 * 1024)).toBe('1.0MB/s');
  });

  it('剩余时间：分段读得出量级，不显示 01:23:45', () => {
    expect(formatEta(0)).toBe('--');
    expect(formatEta(45)).toBe('45秒');
    expect(formatEta(300)).toBe('5分');
    expect(formatEta(3600)).toBe('1小时');
    expect(formatEta(5400)).toBe('1小时30分');
  });

  it('百分比：总数为 0 时给 0 而不是 NaN，并夹在 0-100', () => {
    expect(percentOf(0, 0)).toBe(0);
    expect(percentOf(50, 100)).toBe(50);
    expect(percentOf(150, 100)).toBe(100);
  });
});

describe('分段续传', () => {
  it('从已下位置算出下一段，end 是闭区间', () => {
    expect(nextRange(0, 10 * 1024 * 1024, DEFAULT_SEGMENT_BYTES)).toEqual({
      start: 0,
      end: DEFAULT_SEGMENT_BYTES - 1,
    });
  });

  it('最后一段被总大小截断，不会越界请求', () => {
    const total = 5 * 1024 * 1024;
    const range = nextRange(DEFAULT_SEGMENT_BYTES, total, DEFAULT_SEGMENT_BYTES);
    expect(range).toEqual({ start: DEFAULT_SEGMENT_BYTES, end: total - 1 });
  });

  it('已下满时返回 null（不重复请求已经拿到的部分）', () => {
    expect(nextRange(1024, 1024, DEFAULT_SEGMENT_BYTES)).toBeNull();
    expect(nextRange(2048, 1024, DEFAULT_SEGMENT_BYTES)).toBeNull();
    expect(nextRange(0, 0, DEFAULT_SEGMENT_BYTES)).toBeNull();
  });

  it('段长有下限，避免退化成每块都开一次写入句柄', () => {
    const range = nextRange(0, 100 * MIN_SEGMENT_BYTES, 1);
    expect(range && range.end - range.start + 1).toBe(MIN_SEGMENT_BYTES);
  });

  it('小文件不切段，大文件按默认段长', () => {
    expect(effectiveSegmentBytes(1024 * 1024)).toBe(MIN_SEGMENT_BYTES);
    const big = DEFAULT_SEGMENT_BYTES * 10;
    expect(effectiveSegmentBytes(big)).toBe(DEFAULT_SEGMENT_BYTES);
    expect(segmentCount(big, DEFAULT_SEGMENT_BYTES)).toBe(10);
  });

  it('Range 头符合闭区间语法', () => {
    expect(rangeHeader({ start: 0, end: 1023 })).toBe('bytes=0-1023');
    expect(rangeHeader(null)).toBe('');
  });
});

describe('卡死判定', () => {
  const now = 100_000;

  it('内存字节在涨时不算卡住，并刷新推进时间', () => {
    const state = resolveStall(100, 200, 0, now - 60_000, now);
    expect(state.stalled).toBe(false);
    expect(state.lastAdvanceAt).toBe(now);
    expect(state.progress).toBe(200);
  });

  it('磁盘在涨也不算卡住（服务器慢、reader 长时间没返回时靠它兜住）', () => {
    const state = resolveStall(100, 100, 300, now - 60_000, now);
    expect(state.stalled).toBe(false);
    expect(state.progress).toBe(300);
  });

  it('两个来源都不涨且超过静默时长才算卡住', () => {
    const state = resolveStall(100, 100, 100, now - STALL_TIMEOUT_MS - 1, now);
    expect(state.stalled).toBe(true);
    expect(state.lastAdvanceAt).toBe(now - STALL_TIMEOUT_MS - 1);
  });

  it('刚安静一会儿但没超过阈值时不算卡住', () => {
    const state = resolveStall(100, 100, 100, now - 5_000, now);
    expect(state.stalled).toBe(false);
  });
});
