import { describe, expect, it } from 'vitest';
import { PREFIX, RETIRED_PREFIXES, eventName, rootAttr, scopedId, storageKey, tag } from '../src/core/brand';
import { findViolations } from './helpers/source-scan';

describe('前缀集中在一处', () => {
  it('生成的标签名 / 存储键 / 事件名 / 属性名都带同一前缀', () => {
    expect(tag('dock')).toBe(`${PREFIX}-dock`);
    expect(storageKey('settings')).toBe(`${PREFIX}.settings`);
    expect(eventName('open')).toBe(`${PREFIX}-open`);
    expect(rootAttr('booted')).toBe(`data-${PREFIX}-booted`);
    expect(scopedId('archive')).toBe(`${PREFIX}-archive`);
  });

  it('除 brand.ts 外，源码里没有硬编码的前缀字面量（含注释与旧前缀）', () => {
    // 三类都要查：代码里写死的当前前缀、注释里写死的当前前缀、旧前缀残留。
    // 失败信息会直接给出「文件:行号 命中内容」，不需要再手动 grep。
    const pattern = new RegExp(`(?:${[PREFIX, ...RETIRED_PREFIXES].join('|')})[-.]`);
    expect(findViolations(pattern, { skip: ['brand.ts'] })).toEqual([]);
  });
});
