/**
 * 把数组切成固定大小的批。
 *
 * 批量投递到外部下载器时必须分批：一次把几十上百个任务塞进去，
 * 队列会被瞬间填满、进度回显也会挤成一团，出错时还分不清是哪一批。
 * 分批之后还能在批与批之间更新「已发 M/N」。
 */
export function splitIntoBatches<T>(items: readonly T[], size: number): T[][] {
  const batchSize = Math.max(1, Math.floor(size) || 1);
  const batches: T[][] = [];
  for (let index = 0; index < items.length; index += batchSize) {
    batches.push(items.slice(index, index + batchSize));
  }
  return batches;
}
