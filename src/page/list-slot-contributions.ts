/**
 * 列表页槽位贡献者集合。
 *
 * 每个控件都声明自己进哪个槽、怎么画、怎么更新、怎么清理，
 * 由 `list-panel.ts` 统一注册到面板上。面板本身不认识这些控件。
 */

import { writeJson } from '../core/storage';
import { FILTER_LABELS, type ListFilter, type PanelSlotContext, type PanelSlotContribution } from './list-slots';
import { filterItems } from './list-updates';

const FILTER_STORAGE_KEY = 'list-filters';
/** 四种筛选的默认选择：保持原行为，打开面板只看「有更新」的 */
const DEFAULT_FILTERS: ListFilter[] = ['updateAvailable'];

/** 贡献者 mount 可能早于首次扫描，用 WeakMap 给它保存最新的上下文 */
const contextByHost = new WeakMap<HTMLElement, PanelSlotContext>();

/** 筛选 chip：进 filters 槽 */
export function createFilterChips(): PanelSlotContribution {
  return {
    slot: 'filters',
    mount(host, ctx) {
      contextByHost.set(host, ctx);
      for (const filter of Object.keys(FILTER_LABELS) as ListFilter[]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'chip';
        button.dataset.filter = filter;
        button.setAttribute('aria-pressed', 'false');
        button.append(document.createTextNode(FILTER_LABELS[filter]));
        const count = document.createElement('span');
        count.className = 'chip-count';
        button.append(count);
        button.addEventListener('click', () => {
          const current = contextByHost.get(host);
          if (!current) return;
          const next = new Set(current.active);
          if (next.has(filter)) next.delete(filter);
          else next.add(filter);
          writeJson(FILTER_STORAGE_KEY, [...next]);
          current.setFilters(next);
        });
        host.append(button);
      }
    },
    update(ctx, host) {
      contextByHost.set(host, ctx);
      for (const button of host.querySelectorAll<HTMLButtonElement>('button[data-filter]')) {
        const filter = button.dataset.filter as ListFilter;
        button.setAttribute('aria-pressed', String(ctx.active.has(filter)));
        const count = button.querySelector('.chip-count');
        if (count) count.textContent = String(ctx.result.counts[filter]);
      }
    },
  };
}

/** 状态行：进 status 槽 */
export function createStatusLine(): PanelSlotContribution {
  return {
    slot: 'status',
    mount(host) {
      host.textContent = '';
    },
    update(ctx, host) {
      const { total, items } = ctx.result;
      const shown = filterItems(items, ctx.active).length;
      host.textContent = ctx.active.size === 0
        ? `显示全部 ${shown} 个 · 点标题在新标签打开`
        : `显示 ${shown}/${total} · 点标题在新标签打开`;
    },
  };
}

/** 翻页控件：进 head-actions 槽，`‹` ｜ `15 / 32`（15 可编辑）｜ `›` */
export function createPageNav(): PanelSlotContribution {
  return {
    slot: 'head-actions',
    mount(host, ctx) {
      contextByHost.set(host, ctx);
      const wrap = document.createElement('div');
      wrap.className = 'page-nav';
      wrap.hidden = true;

      const prev = document.createElement('button');
      prev.type = 'button';
      prev.className = 'page-nav-btn';
      prev.dataset.dir = 'prev';
      prev.title = '上一页';
      prev.setAttribute('aria-label', '上一页');
      prev.textContent = '‹';
      prev.addEventListener('click', () => {
        const current = contextByHost.get(host);
        if (current) current.goToPage(current.result.page.current - 1);
      });

      const indicator = document.createElement('span');
      indicator.className = 'page-nav-indicator';
      const input = document.createElement('input');
      input.type = 'number';
      input.className = 'page-nav-input';
      input.min = '1';
      input.setAttribute('aria-label', '当前页码');
      const jump = (): void => {
        const current = contextByHost.get(host);
        if (!current) return;
        const value = Number.parseInt(input.value, 10);
        if (Number.isFinite(value) && value >= 1 && value <= current.result.page.total) {
          current.goToPage(value);
        } else {
          input.value = String(current.result.page.current);
        }
      };
      // 平板/手机软键盘的「前往 / 完成」通常不是 keydown Enter，
      // 而是走表单 submit 或 change。包一层 form + 隐藏提交按钮，让软键盘显示「前往」，
      // 三条入口（submit / change / Enter）都落到同一个 jump。
      const form = document.createElement('form');
      form.className = 'page-nav-form';
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        jump();
        input.blur();
      });
      input.addEventListener('change', jump);
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          jump();
          input.blur();
        }
      });
      const submitButton = document.createElement('button');
      submitButton.type = 'submit';
      submitButton.hidden = true;
      form.append(input, submitButton);

      const totalLabel = document.createElement('span');
      totalLabel.className = 'page-nav-total';
      indicator.append(form, document.createTextNode(' / '), totalLabel);

      const next = document.createElement('button');
      next.type = 'button';
      next.className = 'page-nav-btn';
      next.dataset.dir = 'next';
      next.title = '下一页';
      next.setAttribute('aria-label', '下一页');
      next.textContent = '›';
      next.addEventListener('click', () => {
        const current = contextByHost.get(host);
        if (current) current.goToPage(current.result.page.current + 1);
      });

      wrap.append(prev, indicator, next);
      host.append(wrap);
    },
    update(ctx, host) {
      contextByHost.set(host, ctx);
      const wrap = host.querySelector<HTMLElement>('.page-nav');
      if (!wrap) return;
      const { current, total, canPrev, canNext } = ctx.result.page;
      // 站点没有分页控件时整块收起，不留死按钮
      wrap.hidden = total <= 0;
      const prev = wrap.querySelector<HTMLButtonElement>('button[data-dir="prev"]');
      const next = wrap.querySelector<HTMLButtonElement>('button[data-dir="next"]');
      const input = wrap.querySelector<HTMLInputElement>('.page-nav-input');
      const totalLabel = wrap.querySelector<HTMLElement>('.page-nav-total');
      if (prev) prev.disabled = !canPrev;
      if (next) next.disabled = !canNext;
      if (input) {
        input.max = String(Math.max(1, total));
        // 用户正在输入时别覆盖他敲到一半的数字
        if (document.activeElement !== input) input.value = String(current);
      }
      if (totalLabel) totalLabel.textContent = String(total);
    },
  };
}

/** 给面板安装默认的一套贡献者 */
export function defaultListSlots(): PanelSlotContribution[] {
  return [createStatusLine(), createFilterChips(), createPageNav()];
}

/** 供测试与装配层读取默认筛选 */
export function defaultFilters(): ListFilter[] {
  return [...DEFAULT_FILTERS];
}
