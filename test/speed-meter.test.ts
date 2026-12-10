import { describe, expect, it } from 'vitest';
import { SpeedMeter, formatSourceLabel } from '../src/core/speed-meter';

describe('速度计量', () => {
  it('单次采样算不出速度（需要窗口至少两个点）', () => {
    const meter = new SpeedMeter();
    expect(meter.push(1000, 0)).toBe(0);
  });

  it('窗口内按两端差值与时间差求平均', () => {
    const meter = new SpeedMeter();
    meter.push(0, 0);
    // 1 秒内推进 1000 字节 → 约 1000 B/s
    expect(Math.round(meter.push(1000, 1000))).toBe(1000);
    // 2 秒内推进 2000 字节 → 仍然约 1000 B/s
    expect(Math.round(meter.push(2000, 2000))).toBe(1000);
  });

  it('累计值没前进时不采样，同一进度反复喂入不会把速度算小', () => {
    const meter = new SpeedMeter();
    meter.push(0, 0);
    const speed = meter.push(1000, 1000);
    expect(Math.round(speed)).toBe(1000);
    // 同一累计值在不同时刻重复喂入：既有样本不变，速度应保持一致
    expect(Math.round(meter.push(1000, 1500))).toBe(1000);
    expect(Math.round(meter.push(1000, 3000))).toBe(1000);
  });

  it('窗口外的老样本被丢掉，速度跟着最近一段走', () => {
    const meter = new SpeedMeter();
    meter.push(0, 0);
    expect(Math.round(meter.push(5000, 1000))).toBe(5000);
    // 8 秒后再来一次：0 时刻的样本已出窗口，只剩 (1s,5000) 与 (8s,10000)
    const speed = meter.push(10_000, 8000);
    expect(speed).toBeGreaterThan(0);
    expect(speed).toBeLessThan(5000);
  });

  it('reset 后重新开始，不带上一轮的速度', () => {
    const meter = new SpeedMeter();
    meter.push(0, 0);
    meter.push(5000, 1000);
    meter.reset();
    expect(meter.push(100, 2000)).toBe(0);
  });

  it('非法输入按 0 处理，不产生 NaN', () => {
    const meter = new SpeedMeter();
    meter.push(Number.NaN as unknown as number, 0);
    meter.push(-500, 1000);
    expect(Number.isFinite(meter.push(0, 2000))).toBe(true);
  });
});

describe('来源标注', () => {
  it('只有一种来源时只说那一种', () => {
    expect(formatSourceLabel(2, 0)).toBe('2 浏览器');
    expect(formatSourceLabel(0, 3)).toBe('3 aria2');
  });

  it('两种都有时拆开写，让人知道谁是谁', () => {
    expect(formatSourceLabel(1, 2)).toBe('1 浏览器 · 2 aria2');
  });

  it('都没有时返回空串，交给调用方决定不显示', () => {
    expect(formatSourceLabel(0, 0)).toBe('');
    expect(formatSourceLabel(-1, -2)).toBe('');
  });
});
