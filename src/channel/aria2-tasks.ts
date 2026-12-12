import { type Aria2Config, type HttpPost, callRpc } from './aria2-rpc';
import { fileNameFromUrl } from '../core/url';

/**
 * aria2 业务层：发送、查询、取消。
 *
 * 三条硬规则，每条都对应一次踩坑：
 *
 * 1. **dir 必须是绝对路径**。传相对路径时 aria2 会按它自己的进程工作目录落盘，
 *    结果文件跑到意料之外的目录里，而且没有任何报错。
 * 2. **out 只在文件名带扩展名时才传**。把接口里的「显示标题」当文件名传过去，
 *    下出来的文件没有扩展名，本地播放器/解压工具全都不认。
 * 3. **tellStopped 的 offset 0 是最早那条**，要最近的一批得用负 offset。
 *    历史超过上限时，从 0 取会恰好漏掉最新完成的任务。
 */

/** 只取用得上的字段：响应体积能小一截，跨局域网时差别明显 */
export const TASK_KEYS = ['gid', 'status', 'files', 'completedLength', 'totalLength', 'downloadSpeed', 'errorCode', 'errorMessage'];

/**
 * 订阅轮询用的窄字段集。
 *
 * 每秒问一次，没必要把整个 files 数组（每个来源一条 uri）拉回来 ——
 * 认领/回填才需要 files，进度回显只要状态与字节数。
 *
 * `gid` 必须在里面：解析任务时它是必填字段，缺了会让每一轮解析都失败，
 * 而失败又被轮询的 catch 静默吞掉 —— 表现就是「行内进度永远停在发送中」。
 */
export const STATUS_KEYS = [
  'gid',
  'status',
  'completedLength',
  'totalLength',
  'downloadSpeed',
  'errorCode',
  'errorMessage',
];

/** 已结束任务只要状态与文件 */
export const STOPPED_KEYS = ['gid', 'status', 'files'];

export interface Aria2FileRef {
  /** aria2 实际落盘路径（绝对路径） */
  path: string;
  /** 请求用的地址，可能一个文件有多条（多源） */
  uri: string;
  length?: string;
}

export interface Aria2Task {
  gid: string;
  status: string;
  completedLength: number;
  totalLength: number;
  downloadSpeed: number;
  files: Aria2FileRef[];
  errorCode?: string;
  errorMessage?: string;
}

function toNumber(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

/** 把 RPC 返回的一条任务归一化；字段缺失或被塞成字符串都能兜住 */
export function parseTask(raw: unknown): Aria2Task | null {
  const record = raw as Record<string, unknown> | null;
  if (!record || typeof record.gid !== 'string') return null;

  const filesRaw = Array.isArray(record.files) ? record.files : [];
  const files: Aria2FileRef[] = filesRaw.map((entry) => {
    const file = (entry ?? {}) as Record<string, unknown>;
    const uris = Array.isArray(file.uris) ? file.uris : [];
    const firstUri = (uris[0] ?? {}) as Record<string, unknown>;
    return {
      path: String(file.path ?? ''),
      uri: String(firstUri.uri ?? ''),
      length: file.length === undefined ? undefined : String(file.length),
    };
  });

  return {
    gid: record.gid,
    status: String(record.status ?? ''),
    completedLength: toNumber(record.completedLength),
    totalLength: toNumber(record.totalLength),
    downloadSpeed: toNumber(record.downloadSpeed),
    files,
    errorCode: record.errorCode === undefined ? undefined : String(record.errorCode),
    errorMessage: record.errorMessage === undefined ? undefined : String(record.errorMessage),
  };
}

/**
 * 任务对应的 URL 末段。
 *
 * 用来和文件列表对上号：**不能靠 aria2 落盘的文件名判断是哪个文件**，
 * 因为 out 可能没传（aria2 自己从 URL 推导），名字未必等于接口里的文件名。
 */
export function taskUriLeaf(task: Aria2Task): string {
  const first = task.files.find((file) => file.uri);
  return first ? fileNameFromUrl(first.uri) : '';
}

export interface SendOptions {
  url: string;
  /** 归档目录：必须是绝对路径，否则会落到 aria2 进程的工作目录 */
  dir?: string;
  /** 期望的磁盘文件名；不带扩展名时不要传，交给 aria2 从 URL 推导 */
  out?: string;
  /** 单任务连接数 */
  connections?: number;
}

/** 只保留带扩展名的 out：没有扩展名会让下出来的文件不认类型 */
export function normalizeOut(out: string | undefined): string | undefined {
  const name = String(out ?? '').trim();
  if (!name) return undefined;
  return /\.[A-Za-z0-9]{1,8}$/.test(name) ? name : undefined;
}

/** 绝对路径判断：POSIX 的 / 开头，或 Windows 的盘符开头 */
export function isAbsolutePath(input: string): boolean {
  const path = String(input ?? '').trim();
  if (!path) return false;
  return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path);
}

/** 组装 addUri 的第二个参数（aria2 的 per-task options） */
export function buildSendOptions(options: SendOptions): Record<string, string> {
  const aria2Options: Record<string, string> = {};

  // 相对路径不能传：aria2 会按它自己的进程工作目录落盘，文件跑到意料之外的地方且不报错
  const dir = String(options.dir ?? '').trim();
  if (dir && isAbsolutePath(dir)) aria2Options.dir = dir.replace(/\/+$/, '');

  const out = normalizeOut(options.out);
  if (out) aria2Options.out = out;

  const connections = Number(options.connections);
  if (Number.isFinite(connections) && connections >= 1) {
    const value = String(Math.trunc(connections));
    // 两个键必须一起设：aria2 的实际连接数 = min(split, max-connection-per-server)，
    // 只设后者时 split 仍是服务端默认值（常见为 5），用户调大也看不出变化
    aria2Options.split = value;
    aria2Options['max-connection-per-server'] = value;
  }
  return aria2Options;
}

export async function addUri(post: HttpPost, config: Aria2Config, options: SendOptions): Promise<string> {
  if (!options.url) throw new Error('没有可下载的地址');
  const result = await callRpc(post, config, 'aria2.addUri', [[options.url], buildSendOptions(options)]);
  const gid = typeof result === 'string' ? result : '';
  if (!gid) throw new Error('aria2 没有返回任务 id');
  return gid;
}

/**
 * aria2 是否明确说了「没有这个 gid」。
 *
 * 只有这一种情况算任务消失（被删、或 aria2 重启后历史清空）；
 * 网络失败、超时、HTTP 错误都属于「暂时读不到」，必须区分开 ——
 * 标签页切到后台时浏览器会挂起请求，把超时当成消失会把还在跑的任务标成「中断」。
 */
function isGidMissing(error: unknown): boolean {
  const message = (error as Error | null)?.message ?? '';
  return /not\s*found/i.test(message);
}

/**
 * 查单个任务。
 *
 * 返回 null 仅代表「aria2 说这个 gid 不在了」；其它失败一律抛出，让调用方知道是读不到，
 * 而不是任务没了。
 */
export async function tellStatus(
  post: HttpPost,
  config: Aria2Config,
  gid: string,
  // 默认窄字段：这个方法主要被每秒一次的订阅轮询调用；要 files 的地方显式传 TASK_KEYS
  keys: string[] = STATUS_KEYS,
): Promise<Aria2Task | null> {
  try {
    const result = await callRpc(post, config, 'aria2.tellStatus', [gid, keys]);
    const parsed = parseTask(result);
    // 解析失败必须抛出，不能返回 null：null 的语义是「aria2 说这个任务不在了」，
    // 一旦混用，字段集少一个（比如漏了 gid）就会让轮询以为任务消失而自我停止，
    // 表现是「进度只更新一次就再也不动」。
    if (!parsed) throw new Error(`aria2 返回的任务数据无法解析（请求字段：${keys.join(',')}）`);
    return parsed;
  } catch (error) {
    if (isGidMissing(error)) return null;
    throw error;
  }
}

export async function listActive(post: HttpPost, config: Aria2Config): Promise<Aria2Task[]> {
  const result = await callRpc(post, config, 'aria2.tellActive', [TASK_KEYS]);
  const list = Array.isArray(result) ? result : [];
  return list.map(parseTask).filter((task): task is Aria2Task => task !== null);
}

/**
 * 取等待中与被暂停的任务。
 *
 * 用 `aria2.tellWaiting`，**不是 `tellPaused`** —— aria2 没有后者，
 * 调用会直接回 `No such method: aria2.tellPaused`。
 * 暂停的任务就落在 waiting 队列里，其 `status` 是 `paused`。
 *
 * 为什么必须查：`tellActive` 不返回 paused 的任务。不查这个，用户暂停后
 * 一刷新页面，那些任务就从界面上消失了 —— 连「继续」都没得点。
 */
export async function listWaiting(post: HttpPost, config: Aria2Config, limit = 100): Promise<Aria2Task[]> {
  const result = await callRpc(post, config, 'aria2.tellWaiting', [0, limit, TASK_KEYS]);
  const list = Array.isArray(result) ? result : [];
  return list.map(parseTask).filter((task): task is Aria2Task => task !== null);
}

/**
 * 取最近结束的一批任务。
 *
 * offset 用负数：实测 tellStopped(0, 20) 拿到的是**最老**的 20 条，
 * 要最近的就必须从末尾倒数。
 */
export async function listStopped(post: HttpPost, config: Aria2Config, limit = 100): Promise<Aria2Task[]> {
  const size = Math.max(1, Math.trunc(limit));
  const result = await callRpc(post, config, 'aria2.tellStopped', [-size, size, STOPPED_KEYS]);
  const list = Array.isArray(result) ? result : [];
  return list.map(parseTask).filter((task): task is Aria2Task => task !== null);
}

export async function removeTask(post: HttpPost, config: Aria2Config, gid: string): Promise<void> {
  await callRpc(post, config, 'aria2.remove', [gid]);
}

/**
 * 暂停一个任务。
 *
 * 与 `remove` 的区别要分清：暂停保留已下字节与队列位置，恢复后接着下；
 * 移除是终止任务。界面上的「暂停」用这个，「停止」才用 remove。
 */
export async function pauseTask(post: HttpPost, config: Aria2Config, gid: string): Promise<void> {
  await callRpc(post, config, 'aria2.pause', [gid]);
}

/** 继续一个被暂停的任务 */
export async function unpauseTask(post: HttpPost, config: Aria2Config, gid: string): Promise<void> {
  await callRpc(post, config, 'aria2.unpause', [gid]);
}

/** 连通性测试：返回版本号，顺手验证 token 是否正确 */
export async function ping(post: HttpPost, config: Aria2Config): Promise<string> {
  const result = (await callRpc(post, config, 'aria2.getVersion')) as { version?: string } | null;
  return String(result?.version ?? 'unknown');
}

/**
 * 全局统计：只取「已完成任务总数」用于倒推起点。
 *
 * tellStopped 的 offset 是从**最早**那条数起的，直接取 0..N 拿到的是最老的一批；
 * 想补最近的记录就得先知道总数，从「总数 - 上限」开始取。
 */
export async function getGlobalStat(
  post: HttpPost,
  config: Aria2Config,
): Promise<{ numStopped: number; numActive: number; numWaiting: number }> {
  const result = await callRpc(post, config, 'aria2.getGlobalStat', []);
  const raw = (result ?? {}) as Record<string, unknown>;
  const toNumber = (value: unknown): number => {
    const parsed = Number.parseInt(String(value ?? '0'), 10);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  return {
    numStopped: toNumber(raw.numStopped),
    numActive: toNumber(raw.numActive),
    numWaiting: toNumber(raw.numWaiting),
  };
}

/** 按正 offset 取已完成记录（用于全量回填时从倒推出来的起点开始扫） */
export async function listStoppedRange(
  post: HttpPost,
  config: Aria2Config,
  start: number,
  limit: number,
): Promise<Aria2Task[]> {
  const offset = Math.max(0, Math.trunc(start) || 0);
  const size = Math.max(1, Math.trunc(limit) || 1);
  const result = await callRpc(post, config, 'aria2.tellStopped', [offset, size, STOPPED_KEYS]);
  const list = Array.isArray(result) ? result : [];
  return list.map(parseTask).filter((task): task is Aria2Task => task !== null);
}
