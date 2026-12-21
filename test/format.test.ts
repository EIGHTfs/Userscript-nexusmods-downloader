import { describe, expect, it } from 'vitest';
import { progressColor, progressGradient, progressHue } from '../src/core/format';

/**
 * 进度配色：面板进度条（渐变）与悬浮球环形（单色）必须共用同一套色相，
 * 否则同一个进度在两处颜色不一样。这里把「同源」钉死。
 */
describe('进度配色', () => {
  it('色相从 0% 的红走到 100% 的绿', () => {
    expect(progressHue(0)).toBe(0);
    expect(progressHue(50)).toBe(60);
    expect(progressHue(100)).toBe(120);
  });

  it('越界值夹在 0-100', () => {
    expect(progressHue(-10)).toBe(0);
    expect(progressHue(150)).toBe(120);
  });

  it('环形单色与面板渐变用的是同一个色相', () => {
    for (const percent of [0, 25, 50, 75, 100]) {
      const hue = progressHue(percent);
      expect(progressColor(percent)).toBe(`hsl(${hue}, 72%, 46%)`);
      expect(progressGradient(percent)).toContain(`hsl(${hue}, 72%, 46%)`);
    }
  });
});
