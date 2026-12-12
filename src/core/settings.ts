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
  /**
   * 从页面最多收集多少张图（0 = 不限）。
   *
   * 与 imageBatchLimit 是两件事：前者决定「收多少」，后者决定「一次投多少」。
   * 合成一个值时，把批量调大（图少时更顺）会连带截断收集数量。
   */
  imageCollectLimit: number;
  /** 图片是否单独放进 images/ 子目录；关掉就与 mod 文件落在同一个目录 */
  imageFolder: boolean;
  /**
   * 合集整批下载时每个文件之间的间隔（秒）。
   *
   * 每个文件都要单独换一次下载直链，整份合集就是几百次同一个接口调用；
   * 间隔太小（旧版实测 0.3s）免费账号很容易被站点限流甚至临时封。
   */
  collectionGapSeconds: number;
}

export const DEFAULT_SETTINGS: Settings = {
  archiveRoot: '',
  autoArchive: true,
  aria2Url: '',
  aria2Token: '',
  aria2Connections: 8,
  imageBatchLimit: 20,
  imageCollectLimit: 0,
  imageFolder: true,
  collectionGapSeconds: 5,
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

/** 从页面最多收集多少张图（0-50，0 = 不限） */
export function imageCollectLimit(): number {
  return normalizeInteger(loadSettings().imageCollectLimit, DEFAULT_SETTINGS.imageCollectLimit, 0, 50);
}

/** 合集整批下载的文件间隔（毫秒）：1-60 秒，默认 5 秒 */
export function collectionGapMs(): number {
  const seconds = normalizeInteger(
    loadSettings().collectionGapSeconds,
    DEFAULT_SETTINGS.collectionGapSeconds,
    1,
    60,
  );
  return seconds * 1000;
}
