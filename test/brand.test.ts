import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PREFIX, eventName, rootAttr, storageKey, tag } from '../src/core/brand';

const SOURCE_ROOT = fileURLToPath(new URL('../src', import.meta.url));

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return listSourceFiles(full);
    return entry.endsWith('.ts') ? [full] : [];
  });
}

describe('前缀集中在一处', () => {
  it('生成的标签名 / 存储键 / 事件名 / 属性名都带同一前缀', () => {
    expect(tag('dock')).toBe(`${PREFIX}-dock`);
    expect(storageKey('settings')).toBe(`${PREFIX}.settings`);
    expect(eventName('open')).toBe(`${PREFIX}-open`);
    expect(rootAttr('booted')).toBe(`data-${PREFIX}-booted`);
  });

  it('除 brand.ts 外，源码里没有硬编码的前缀字面量（注释也算）', () => {
    // 这条守的是「改前缀只改一处」这个承诺。旧版把前缀散在几十个选择器里，
    // 换前缀得全仓替换、漏一处就和别的脚本撞。注释也一并查：
    // 注释里写死的示例不会跟着常量改，留着就是将来的错误文档。
    const offenders: string[] = [];
    for (const file of listSourceFiles(SOURCE_ROOT)) {
      if (file.endsWith('brand.ts')) continue;
      const text = readFileSync(file, 'utf8');
      if (new RegExp(`${PREFIX}[-.]`).test(text)) offenders.push(file.slice(SOURCE_ROOT.length));
    }
    expect(offenders).toEqual([]);
  });
});
