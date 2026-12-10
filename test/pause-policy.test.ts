// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import {
  ABORT_WHEN_HIDDEN,
  PAUSE_WHEN_HIDDEN,
  isDocumentHidden,
  waitWhileHidden,
} from '../src/channel/pause-policy';

describe('切后台策略', () => {
  it('默认是「暂停但不放弃」，不彻底中止', () => {
    expect(PAUSE_WHEN_HIDDEN).toBe(true);
    expect(ABORT_WHEN_HIDDEN).toBe(false);
  });

  it('页面在前台时立即返回，不额外等一次事件', async () => {
    const hidden = vi.fn(() => false);
    await expect(waitWhileHidden(undefined, hidden)).resolves.toBeUndefined();
    expect(hidden).toHaveBeenCalledTimes(1);
  });

  it('在后台时等到回到前台才继续', async () => {
    let isHidden = true;
    const hidden = (): boolean => isHidden;

    let waited = false;
    const pending = waitWhileHidden(undefined, hidden).then(() => {
      waited = true;
    });

    // 还在后台：不应结束
    await Promise.resolve();
    expect(waited).toBe(false);

    // 回到前台：发一次可见性事件，等待结束
    isHidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
    await pending;
    expect(waited).toBe(true);
  });

  it('中止信号能打断等待（不会卡在永远等不到的可见事件上）', async () => {
    const controller = new AbortController();
    const pending = waitWhileHidden(controller.signal, () => true);

    controller.abort();
    await expect(pending).rejects.toThrow();
  });

  it('isDocumentHidden 读的是真实可见性', () => {
    expect(typeof isDocumentHidden()).toBe('boolean');
  });
});
