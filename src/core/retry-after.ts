/**
 * 解析 Retry-After 响应头的纯函数。
 *
 * 站点限流（HTTP 429）时会在 `Retry-After` 里给一个等待时长，格式有两种：
 *   - 纯秒数：`Retry-After: 120`
 *   - HTTP-date：`Retry-After: Wed, 21 Oct 2026 07:28:00 GMT`
 * 两种都要认，认不出来就当「没有提示」，回退到自己的退避节奏。
 *
 * 这里只做解析，不做冷却调度：拿到秒数之后怎么用（提示用户 / 停整批 / 延后重试）
 * 由调用方决定，避免把策略写死在工具函数里。
 */

/**
 * 把 `Retry-After` 头解析成毫秒。
 *
 * 解析不出来返回 0（调用方据此回退到默认退避），不要把 0 当成错误抛出去 ——
 * 缺这个头是很常见的情况，不是异常。
 */
export function parseRetryAfterMs(headerValue: string | null | undefined, now = Date.now()): number {
  const raw = String(headerValue ?? '').trim();
  if (!raw) return 0;

  // 纯秒数：最常见的形式
  if (/^\d+$/.test(raw)) {
    const seconds = Number.parseInt(raw, 10);
    return Number.isFinite(seconds) ? Math.max(0, seconds * 1000) : 0;
  }

  // HTTP-date：`Date.parse` 认得 RFC 7231 的几种写法
  const when = Date.parse(raw);
  if (!Number.isFinite(when)) return 0;
  return Math.max(0, when - now);
}
