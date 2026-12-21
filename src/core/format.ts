/**
 * 容量、速度、剩余时间的格式化。
 *
 * 单独成文件是因为这些数字要在三处出现（行内进度、总进度条、日志），
 * 口径一旦分叉就会出现「进度条说 1.2MB/s、日志说 1200KB/s」这种自相矛盾。
 */

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

/** 1024 进制；小于 1 KB 不显示小数（"512B" 比 "0.5KB" 更好读） */
export function formatBytes(bytes: number): string {
  const value = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (value < 1024) return `${Math.round(value)}B`;

  let size = value;
  let unitIndex = 0;
  while (size >= 1024 && unitIndex < BYTE_UNITS.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }
  const digits = size >= 100 ? 0 : 1;
  return `${size.toFixed(digits)}${BYTE_UNITS[unitIndex]}`;
}

/** 速度：始终带单位后缀，0 也写成 0B/s 而不是空字符串 */
export function formatSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '0B/s';
  return `${formatBytes(bytesPerSecond)}/s`;
}

/** 剩余时间：超过 1 小时就只说小时，避免出现 "01:23:45" 这种读不出量级的串 */
export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '--';
  if (seconds < 60) return `${Math.ceil(seconds)}秒`;

  const totalMinutes = Math.round(seconds / 60);
  if (totalMinutes < 60) return `${totalMinutes}分`;

  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes ? `${hours}小时${minutes}分` : `${hours}小时`;
}

/** 百分比：整数显示；总大小为 0 时返回 0（不要给出 NaN%） */
export function percentOf(done: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 0;
  const ratio = (done / total) * 100;
  return Math.min(100, Math.max(0, Math.floor(ratio)));
}

/**
 * 进度色相：0% 红 → 50% 黄 → 100% 绿。
 *
 * 抽成单独函数，让面板进度条（渐变）与悬浮球环形（单一 stroke）共用同一套色相 ——
 * 两处各写公式，迟早会有一个改了另一个没改。
 */
export function progressHue(percent: number): number {
  const value = Math.min(100, Math.max(0, Number(percent) || 0));
  return Math.round((value / 100) * 120);
}

/**
 * 进度条配色：随百分比从红走到绿（0% 红 → 50% 黄 → 100% 绿）。
 *
 * 固定单一颜色只能看出「条变长了」，色相变化能让人余光扫一眼就知道大概进度，
 * 多个任务同时跑时尤其明显。
 */
export function progressGradient(percent: number): string {
  const hue = progressHue(percent);
  return `linear-gradient(90deg, hsl(${hue}, 72%, 46%), hsl(${hue + 18}, 80%, 58%))`;
}

/** 环形进度条用的单一颜色，色相与面板进度条起点一致 */
export function progressColor(percent: number): string {
  return `hsl(${progressHue(percent)}, 72%, 46%)`;
}
