// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import {
  ABORT_WHEN_HIDDEN,
  PAUSE_WHEN_HIDDEN,
  isDocumentHidden,
  waitWhileHidden,
} from '../src/channel/pause-policy';

describe('切后台策略', () => {
  it('默认不干预：不暂停、也不中止', () => {
    // 桌面浏览器切标签页时页面不冻结，主动暂停会让用户回来发现「一点没动」
    expect(PAUSE_WHEN_HIDDEN).toBe(false);
    expect(ABORT_WHEN_HIDDEN).toBe(false);
  });

  it('关闭暂停时，即使页面在后台也立即返回', async () => {
    const hidden = vi.fn(() => true);
    await expect(waitWhileHidden(undefined, hidden, false)).resolves.toBeUndefined();
    // 关闭时不该去问可见性，连一次都不查更省事
    expect(hidden).toHaveBeenCalledTimes(0);
  });

  it('页面在前台时立即返回', async () => {
    const hidden = vi.fn(() => false);
    await expect(waitWhileHidden(undefined, hidden, true)).resolves.toBeUndefined();
    expect(hidden).toHaveBeenCalledTimes(1);
  });

  it('打开暂停且页面在后台时，等到回到前台才继续', async () => {
    let isHidden = true;
    const hidden = (): boolean => isHidden;

    let finished = false;
    const pending = waitWhileHidden(undefined, hidden, true).then(() => {
      finished = true;
    });

    await Promise.resolve();
    expect(finished).toBe(false);

    isHidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
    await pending;
    expect(finished).toBe(true);
  });

  it('打开暂停时，中止信号能打断等待（不会卡在等不到的可见事件上）', async () => {
    const controller = new AbortController();
    const pending = waitWhileHidden(controller.signal, () => true, true);

    controller.abort();
    await expect(pending).rejects.toThrow();
  });

  it('isDocumentHidden 读的是真实可见性', () => {
    expect(typeof isDocumentHidden()).toBe('boolean');
  });
});
