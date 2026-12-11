// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tag } from '../src/core/brand';
import '../src/components/panel';
import type { PanelElement } from '../src/components/panel';

/**
 * 状态行文案的生命周期。
 *
 * 关键是错误提示不能长期驻留：网络抖动一次就挂一条红字，
 * 之后即使一切正常，用户也会以为还在出错。
 */

function makePanel(): PanelElement {
  document.body.innerHTML = '';
  const panel = document.createElement(tag('panel')) as PanelElement;
  document.body.append(panel);
  return panel;
}

function statusOf(panel: PanelElement): { text: string; tone: string | null } {
  const node = panel.shadowRoot?.querySelector('.status') as HTMLElement;
  return { text: node.textContent ?? '', tone: node.getAttribute('data-tone') };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('状态行', () => {
  it('普通与成功提示不会被自动清掉', () => {
    vi.useFakeTimers();
    const panel = makePanel();

    panel.setStatus('正在下载', 'info');
    panel.setStatus('已保存', 'ok');
    vi.advanceTimersByTime(20_000);

    expect(statusOf(panel).text).toBe('已保存');
  });

  it('错误提示过一段时间自动消失，不会永久挂在面板上', () => {
    vi.useFakeTimers();
    const panel = makePanel();

    panel.setStatus('network error', 'error');
    expect(statusOf(panel)).toEqual({ text: 'network error', tone: 'error' });

    vi.advanceTimersByTime(8000);
    expect(statusOf(panel).text).toBe('');
  });

  it('错误期间来了新消息，旧定时器不会把新消息清掉', () => {
    vi.useFakeTimers();
    const panel = makePanel();

    panel.setStatus('network error', 'error');
    vi.advanceTimersByTime(4000);
    panel.setStatus('已保存', 'ok');
    // 原来的 8 秒点到了，但消息已经被替换，不该清空
    vi.advanceTimersByTime(6000);

    expect(statusOf(panel).text).toBe('已保存');
  });

  it('连续两次错误只保留最后一条，且计时从最后一条算起', () => {
    vi.useFakeTimers();
    const panel = makePanel();

    panel.setStatus('第一个错误', 'error');
    vi.advanceTimersByTime(6000);
    panel.setStatus('第二个错误', 'error');
    vi.advanceTimersByTime(4000);

    // 距离第二条才 4 秒，应该还在
    expect(statusOf(panel).text).toBe('第二个错误');

    vi.advanceTimersByTime(4000);
    expect(statusOf(panel).text).toBe('');
  });

  it('组件移除后定时器不再改 DOM', () => {
    vi.useFakeTimers();
    const panel = makePanel();
    panel.setStatus('network error', 'error');
    panel.remove();

    // 移除时已清掉定时器：这里不该抛错，也不该有未处理的定时任务
    expect(() => vi.advanceTimersByTime(20_000)).not.toThrow();
  });
});
