/**
 * 速度计量：滑动窗口采样。
 *
 * 为什么不直接用「本次 bytes - 上次 bytes / 间隔」：进度回调的频率并不均匀
 * （快网速时几十毫秒一次、慢时几秒一次），逐次相除会让速度数字剧烈跳动。
 * 旧实现的做法是保留窗口内 `(时间, 累计字节)` 采样，取窗口两端求平均，
 * 时间窗口取 5 秒——太短会跳，太长反应慢。
 */

/** 采样窗口：慢速链路下至少要跨过几个到达块，才能算出一个稳定的平均值 */
export const SPEED_WINDOW_MS = 5000;

/** 采样点上限：防止高频率回调把数组撑爆（5000ms 内最多保留这么多点） */
const MAX_SAMPLES = 64;

interface Sample {
  at: number;
  bytes: number;
}

export class SpeedMeter {
  #samples: Sample[] = [];
  #lastValue = 0;

  /**
   * 喂入一个累计字节数，返回窗口内的平均速度（bytes/s）。
   *
   * 累计值没前进时**不采样**：并发下载会高频调用，重复样本会把增量摊薄、
   * 速度被算出偏小（旧实现踩过这个坑）。
   */
  push(bytes: number, now = Date.now()): number {
    const value = Math.max(0, Number(bytes) || 0);
    if (value === this.#lastValue && this.#samples.length) return this.#speed(now);
    this.#lastValue = value;

    this.#samples.push({ at: now, bytes: value });
    // 丢掉窗口外的老样本，但**至少要留一个窗口外的**作为基准：
    // 只留窗口内的点，一旦只剩一个就算不出增量，速度会突然归零。
    while (this.#samples.length > 2 && now - this.#samples[1].at > SPEED_WINDOW_MS) {
      this.#samples.shift();
    }
    if (this.#samples.length > MAX_SAMPLES) this.#samples.splice(0, this.#samples.length - MAX_SAMPLES);

    return this.#speed(now);
  }

  /** 复位（新任务开始时调用，避免把上一轮的速度带进来） */
  reset(): void {
    this.#samples = [];
    this.#lastValue = 0;
  }

  #speed(_now: number): number {
    if (this.#samples.length < 2) return 0;
    const first = this.#samples[0];
    const last = this.#samples[this.#samples.length - 1];
    // 用「最后一个采样点的时间」而不是当前时间：累计值没前进时不应让速度随时间衰减，
    // 否则并发高频调用会让同一个进度被算出越来越慢的速度
    const elapsed = (last.at - first.at) / 1000;
    // 窗口刚建立时 elapsed 可能极小，除出来会得到夸张数字，至少按 1 秒算
    const seconds = Math.max(1, elapsed);
    const delta = last.bytes - first.bytes;
    return delta > 0 ? delta / seconds : 0;
  }
}

export interface TotalProgressState {
  /** 有没有正在下的任务；没有时总进度条整条隐藏 */
  active: boolean;
  loaded: number;
  total: number;
  speedBytesPerSecond: number;
  /** 各来源的任务数：浏览器与 aria2 同时在下时要分开写 */
  browserCount: number;
  aria2Count: number;
}

/** 汇总文案：只有一种来源就只说那一种，两种都有才拆开写 */
export function formatSourceLabel(browserCount: number, aria2Count: number): string {
  const browser = Math.max(0, browserCount);
  const aria2 = Math.max(0, aria2Count);
  if (browser && aria2) return `${browser} 浏览器 · ${aria2} aria2`;
  if (aria2) return `${aria2} aria2`;
  if (browser) return `${browser} 浏览器`;
  return '';
}
