import { describe, expect, it } from 'vitest';
import { parseRetryAfterMs } from '../src/core/retry-after';

/**
 * `Retry-After` 头解析。
 *
 * 站点限流时用它换出「多少秒后再试」。两种合法格式都要认：
 * 纯秒数（常见）与 HTTP-date（较少见但 RFC 允许）。
 * 解析不出来必须返回 0（表示「没有提示」），不能抛错 —— 缺这个头是常态。
 */
describe('Retry-After 解析', () => {
  it('纯秒数按秒换算成毫秒', () => {
    expect(parseRetryAfterMs('120')).toBe(120_000);
    expect(parseRetryAfterMs(' 30 ')).toBe(30_000);
    expect(parseRetryAfterMs('0')).toBe(0);
  });

  it('HTTP-date 按与当前时间的差换算', () => {
    const now = Date.parse('Wed, 21 Oct 2026 07:28:00 GMT');
    expect(parseRetryAfterMs('Wed, 21 Oct 2026 07:29:00 GMT', now)).toBe(60_000);
  });

  it('已经过去的绝对时间算 0，不返回负数', () => {
    const now = Date.parse('Wed, 21 Oct 2026 07:30:00 GMT');
    expect(parseRetryAfterMs('Wed, 21 Oct 2026 07:28:00 GMT', now)).toBe(0);
  });

  it('空值与无法识别的值都返回 0', () => {
    expect(parseRetryAfterMs('')).toBe(0);
    expect(parseRetryAfterMs(null)).toBe(0);
    expect(parseRetryAfterMs(undefined)).toBe(0);
    expect(parseRetryAfterMs('soon')).toBe(0);
  });
});
