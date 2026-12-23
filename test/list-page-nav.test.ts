// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { createPageNav } from '../src/page/list-slot-contributions';
import { type PanelSlotContext } from '../src/page/list-slots';
import { type ListScanResult, navigateToPage, readPageState } from '../src/page/list-updates';

/**
 * 站点分页控件的读取与翻页，以及 head-actions 槽里的翻页贡献者。
 *
 * 实测真实列表页：
 *   nav[aria-label="Pagination navigation"]
 *     button[aria-label="Go to previous page"] / button[aria-label="Go to next page"]
 *     input[aria-label="Jump to page" max="31"]  ← 总页数
 *     button[aria-current="true"]                ← 当前页
 */
function pageNavHtml(current: number, total: number, canPrev = true, canNext = true): string {
  return `<nav aria-label="Pagination navigation">
    <button aria-label="Go to previous page" ${canPrev ? '' : 'disabled'}>‹</button>
    <button aria-current="true">${current}</button>
    <button aria-label="Go to next page" ${canNext ? '' : 'disabled'}>›</button>
    <form><input aria-label="Jump to page" min="1" max="${total}" value="${current}" /></form>
  </nav>`;
}

const BASE_RESULT: ListScanResult = {
  total: 20,
  items: [],
  counts: { downloaded: 0, notDownloaded: 0, updateAvailable: 0, adult: 0 },
  page: { current: 15, total: 32, canPrev: true, canNext: true },
};

function ctxOf(overrides: Partial<ListScanResult> = {}): PanelSlotContext {
  return {
    result: { ...BASE_RESULT, ...overrides },
    active: new Set(['updateAvailable']),
    setFilters: () => undefined,
    goToPage: vi.fn(),
  };
}

describe('站点分页状态', () => {
  it('从 jump 输入框的 max 取总页数，从 aria-current 取当前页', () => {
    document.body.innerHTML = pageNavHtml(9, 31);
    expect(readPageState()).toEqual({ current: 9, total: 31, canPrev: true, canNext: true });
  });

  it('首末页由 prev/next 的 disabled 决定', () => {
    document.body.innerHTML = pageNavHtml(1, 31, false, true);
    expect(readPageState().canPrev).toBe(false);
    document.body.innerHTML = pageNavHtml(31, 31, true, false);
    expect(readPageState().canNext).toBe(false);
  });

  it('没有分页控件时 total 为 0，不显示翻页', () => {
    document.body.innerHTML = '<div class="mods-grid"></div>';
    expect(readPageState().total).toBe(0);
  });

  it('上一页/下一页点站点原生按钮，跳页提交站点表单', () => {
    document.body.innerHTML = pageNavHtml(9, 31);
    const prev = document.querySelector<HTMLButtonElement>('button[aria-label="Go to previous page"]')!;
    const next = document.querySelector<HTMLButtonElement>('button[aria-label="Go to next page"]')!;
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Jump to page"]')!;
    const prevClick = vi.fn();
    const nextClick = vi.fn();
    const submit = vi.fn();
    prev.addEventListener('click', prevClick);
    next.addEventListener('click', nextClick);
    input.closest('form')!.addEventListener('submit', (event) => {
      event.preventDefault();
      submit();
    });

    navigateToPage(8);
    expect(prevClick).toHaveBeenCalledTimes(1);
    navigateToPage(10);
    expect(nextClick).toHaveBeenCalledTimes(1);
    navigateToPage(20);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(input.value).toBe('20');
  });

  it('跳页同步 React 受控 input：派发 input 事件，React 没翻页时 URL 兜底', async () => {
    vi.useFakeTimers();
    document.body.innerHTML = pageNavHtml(9, 31);
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Jump to page"]')!;
    const onInput = vi.fn();
    input.addEventListener('input', onInput);
    // 模拟 React 受控组件：onSubmit 若读不到新值就不更新 aria-current
    const form = input.closest('form')!;
    form.addEventListener('submit', (event) => event.preventDefault());

    const assign = vi.fn();
    const spy = vi.spyOn(window.location, 'assign').mockImplementation(assign as never);
    try {
      navigateToPage(20);
      expect(input.value).toBe('20');
      expect(onInput).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(10);
      // React 没翻页 → 必须走到 URL 兜底，不能变成死按钮
      const jumped = assign.mock.calls.some((call) => String(call[0]).includes('page=20'));
      expect(jumped).toBe(true);
    } finally {
      spy.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe('翻页贡献者（head-actions 槽）', () => {
  it('渲染 ‹ ｜ 15 / 32 ｜ ›，并按分页状态禁用首尾按钮', () => {
    const host = document.createElement('div');
    const contribution = createPageNav();
    const ctx = ctxOf();
    contribution.mount(host, ctx);
    contribution.update?.(ctx, host);

    const wrap = host.querySelector<HTMLElement>('.page-nav')!;
    expect(wrap.hidden).toBe(false);
    expect(host.querySelector<HTMLInputElement>('.page-nav-input')?.value).toBe('15');
    expect(host.querySelector('.page-nav-total')?.textContent).toBe('32');
    expect(host.querySelector<HTMLButtonElement>('button[data-dir="prev"]')?.disabled).toBe(false);
    expect(host.querySelector<HTMLButtonElement>('button[data-dir="next"]')?.disabled).toBe(false);

    const first = ctxOf({ page: { current: 1, total: 32, canPrev: false, canNext: true } });
    contribution.update?.(first, host);
    expect(host.querySelector<HTMLButtonElement>('button[data-dir="prev"]')?.disabled).toBe(true);
  });

  it('点箭头与回车输入都走 ctx.goToPage', () => {
    const host = document.createElement('div');
    const contribution = createPageNav();
    const ctx = ctxOf();
    contribution.mount(host, ctx);
    contribution.update?.(ctx, host);

    host.querySelector<HTMLButtonElement>('button[data-dir="prev"]')!.click();
    expect(ctx.goToPage).toHaveBeenCalledWith(14);

    const input = host.querySelector<HTMLInputElement>('.page-nav-input')!;
    input.value = '20';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(ctx.goToPage).toHaveBeenCalledWith(20);
  });

  it('平板软键盘的 submit / change 也能跳页（不一定发 Enter）', () => {
    const host = document.createElement('div');
    const contribution = createPageNav();
    const ctx = ctxOf();
    contribution.mount(host, ctx);
    contribution.update?.(ctx, host);

    const input = host.querySelector<HTMLInputElement>('.page-nav-input')!;
    const form = host.querySelector<HTMLFormElement>('.page-nav-form')!;
    input.value = '25';
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(ctx.goToPage).toHaveBeenCalledWith(25);

    input.value = '28';
    input.dispatchEvent(new Event('change', { bubbles: true }));
    expect(ctx.goToPage).toHaveBeenCalledWith(28);
  });

  it('站点没有分页时整块隐藏', () => {
    const host = document.createElement('div');
    const contribution = createPageNav();
    const ctx = ctxOf({ page: { current: 1, total: 0, canPrev: false, canNext: false } });
    contribution.mount(host, ctx);
    contribution.update?.(ctx, host);
    expect(host.querySelector<HTMLElement>('.page-nav')?.hidden).toBe(true);
  });
});
