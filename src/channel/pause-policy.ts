/**
 * 切到后台时的下载策略。
 *
 * 为什么要有策略而不是简单粗暴地中止：来回切标签页是很常见的动作，
 * 每次切走就断连、切回来再重连，反而比让它在后台慢慢跑更慢。
 * 所以默认是「暂停但不放弃」——停在那一段上，回前台从原地继续；
 * 真要彻底中止得显式打开开关。
 *
 * 两个开关都写成代码常量而不是设置项：这类参数一改就会显著影响耗电与流量，
 * 不适合让用户在不知道后果的情况下随手拨。
 */

/** 切后台时是否暂停下载（暂停但不放弃，回前台继续） */
export const PAUSE_WHEN_HIDDEN = true;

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
 * 中止信号会一并打断等待：用户取消时不该卡在一个永远等不到的可见事件上。
 */
export async function waitWhileHidden(
  signal?: AbortSignal,
  hidden: () => boolean = isDocumentHidden,
): Promise<void> {
  if (!PAUSE_WHEN_HIDDEN) return;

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
