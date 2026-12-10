import { describe, expect, it } from 'vitest';
import { EVENTS } from '../src/core/events';
import { eventName } from '../src/core/brand';
import { findViolations } from './helpers/source-scan';

describe('事件名集中', () => {
  it('所有事件名都带上统一前缀', () => {
    for (const [key, value] of Object.entries(EVENTS)) {
      expect(value, key).toContain(eventName(''));
    }
  });

  it('事件名互不重复（重复会让两个动作抢同一个监听）', () => {
    const values = Object.values(EVENTS);
    expect(new Set(values).size).toBe(values.length);
  });

  it('自定义事件不许手写字符串，必须走 EVENTS', () => {
    // 守的是实际踩过的坑：派发名由生成器拼出、监听处却写成裸字符串，
    // 结果「按钮点了没反应」且不报任何错。
    //
    // 只查「带连字符」的事件名：原生 DOM 事件（click / pointerdown / visibilitychange）
    // 本来就该直接写字符串，把它们也拦下会让规则变成噪音。
    // 失败信息会直接给出「文件:行号 命中内容」，不需要再手动 grep。
    const bareHooked =
      /(?:addEventListener|removeEventListener)\s*\(\s*['"`][^'"`]*-[^'"`]*['"`]|new\s+CustomEvent\s*\(\s*['"`][^'"`]*-[^'"`]*['"`]/;
    expect(findViolations(bareHooked, { skip: ['events.ts'] })).toEqual([]);
  });
});
