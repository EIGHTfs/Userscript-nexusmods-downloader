import { readJson, writeJson } from './storage';

/**
 * 用户设置。
 *
 * 一律「读全量 → 合并 → 整份写回」，调用方只交要改的那几个字段。
 * 不要先改内存对象再调保存：保存时读的是磁盘上的旧快照，刷新后设置又回去了。
 * 这种一次性写入 API 从根上避开了顺序问题。
 */

export interface Settings {
  /** 归档根：aria2 用绝对路径，浏览器通道用目录句柄（句柄本身不能序列化，只记展示名） */
  archiveRoot: string;
  /** 浏览器通道是否按「游戏名/Mod名」建子目录 */
  autoArchive: boolean;
  aria2Url: string;
  aria2Token: string;
  /** aria2 单任务连接数：实测 8 连接比单连接快约 6 倍 */
  aria2Connections: number;
  /** 一次最多投递多少张图片，避免把 aria2 队列瞬间塞满 */
  imageBatchLimit: number;
  /** 图片是否单独放进 images/ 子目录；关掉就与 mod 文件落在同一个目录 */
  imageFolder: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  archiveRoot: '',
  autoArchive: true,
  aria2Url: '',
  aria2Token: '',
  aria2Connections: 8,
  imageBatchLimit: 20,
  imageFolder: true,
};

const SETTINGS_KEY = 'settings';

/**
 * 读设置：与默认值合并，缺字段用默认值补。
 * 不合并的话，以后新增一个字段，老用户的配置里没有它 → 读到 undefined，
 * 而这个值一旦参与运算（比如算术、字符串拼接）就会静默产生 NaN 或 "undefined"。
 */
export function loadSettings(): Settings {
  const stored = readJson<Partial<Settings>>(SETTINGS_KEY, {});
  return { ...DEFAULT_SETTINGS, ...stored };
}

/** 保存：只合并传入的字段，其余保持原样；返回合并后的完整设置 */
export function saveSettings(patch: Partial<Settings>): Settings {
  const next: Settings = { ...loadSettings(), ...patch };
  writeJson(SETTINGS_KEY, next);
  return next;
}

/** 数值字段的兜底：配置里可能存着字符串、NaN 或负数，落到使用处会很难查 */
export function normalizeInteger(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

/** 配置里能直接用的连接数（1-16，默认 8） */
export function aria2Connections(): number {
  return normalizeInteger(loadSettings().aria2Connections, DEFAULT_SETTINGS.aria2Connections, 1, 16);
}

/** 配置里能直接用的图片批量（1-50，默认 20） */
export function imageBatchLimit(): number {
  return normalizeInteger(loadSettings().imageBatchLimit, DEFAULT_SETTINGS.imageBatchLimit, 1, 50);
}
