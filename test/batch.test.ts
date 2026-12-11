import { describe, expect, it } from 'vitest';
import { splitIntoBatches } from '../src/core/batch';

/**
 * 分批的边界：批量投递到外部下载器时，切错会一次塞爆队列或漏投。
 */
describe('分批', () => {
  it('按批大小切分，最后一批可以不满', () => {
    expect(splitIntoBatches([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });

  it('正好整除时不留空批', () => {
    expect(splitIntoBatches([1, 2, 3, 4], 2)).toEqual([
      [1, 2],
      [3, 4],
    ]);
  });

  it('批大小大于总数时只有一批', () => {
    expect(splitIntoBatches([1, 2], 20)).toEqual([[1, 2]]);
  });

  it('空数组返回空批列表（不会返回 [[]]）', () => {
    expect(splitIntoBatches([], 5)).toEqual([]);
  });

  it('非法批大小按 1 处理，不会死循环', () => {
    expect(splitIntoBatches([1, 2], 0)).toEqual([[1], [2]]);
    expect(splitIntoBatches([1, 2], -3)).toEqual([[1], [2]]);
    expect(splitIntoBatches([1, 2], Number.NaN)).toEqual([[1], [2]]);
  });

  it('批内元素顺序与输入一致', () => {
    const items = ['a', 'b', 'c', 'd', 'e'];
    expect(splitIntoBatches(items, 2).flat()).toEqual(items);
  });
});
