/**
 * 切到后台时的下载策略。
 *
 * 默认**不干预**：桌面浏览器切标签页时页面并不冻结，下载照常继续；
 * 主动暂停反而会让用户回来发现「离开两分钟一点没动」。
 * 移动端被浏览器冻结时会抛 AbortError，那种情况由上层当「暂停」处理、回前台续传即可。
 */

/** 切后台时是否暂停下载。默认关——不要凭直觉设成 true */
export const PAUSE_WHEN_HIDDEN = false;

/** 切后台时是否彻底中止下载（默认关；开了会丢掉当前段的进度） */
export const ABORT_WHEN_HIDDEN = false;

/** 当前页面是否在后台。抽成函数便于测试注入，不直接读 document */
export function isDocumentHidden(): boolean {
  if (typeof document === 'undefined') return false;
  return document.visibilityState === 'hidden';
}

/**
 * 若页面在后台，就等到它回到前台再继续。
 *
 * @param enabled 是否启用暂停；默认跟随 PAUSE_WHEN_HIDDEN（当前为关），
 *   留出参数是为了让两种行为都能被测试，而不是把常量写死在逻辑里。
 * @param hidden 可见性来源，测试可注入
 */
export async function waitWhileHidden(
  signal?: AbortSignal,
  hidden: () => boolean = isDocumentHidden,
  enabled: boolean = PAUSE_WHEN_HIDDEN,
): Promise<void> {
  if (!enabled) return;

  while (hidden()) {
    signal?.throwIfAborted();
    await new Promise<void>((resolve) => {
      const finish = (): void => {
        document.removeEventListener('visibilitychange', finish);
        signal?.removeEventListener('abort', finish);
        resolve();
      };
      document.addEventListener('visibilitychange', finish);
      signal?.addEventListener('abort', finish, { once: true });
    });
  }
}
