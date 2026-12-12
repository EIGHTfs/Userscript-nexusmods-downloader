/**
 * 文件列表面板：详情页与合集页共用的一套「列表 → 下载」实现。
 *
 * 两个页面要做的事本质相同：拿一份文件清单、渲染成行、按行发起下载、把进度写回行与总进度、
 * aria2 在跑的任务刷新后认领回来。差别只有三处，都收敛成 FilePanelSource 的几个函数：
 *   - 清单从哪来（load）
 *   - 每个文件属于哪个 mod（modIdFor，换直链要用）
 *   - 每个文件落到哪个目录（folderFor）
 *
 * 组件只负责显示、通道只负责搬运、接口只负责取数，串法与状态机都在这里。
 */

import { scopedId, tag } from '../core/brand';
import { loadDownloaded, markDownloaded } from '../core/downloaded';
import { EVENTS } from '../core/events';
import { sanitizeFileName } from '../core/filename';
import { formatBytes, formatSpeed, percentOf } from '../core/format';
import { extensionOf, fileNameFromUrl, parseNexusCdnUrl } from '../core/url';
import { SpeedMeter, formatSourceLabel } from '../core/speed-meter';
import { DEFAULT_SETTINGS, aria2Connections, loadSettings, type Settings } from '../core/settings';
import { createGmPost } from '../channel/aria2-rpc';
import {
  type ClaimFile,
  claimTasks,
  matchByPath,
  pickFileIdByUrl,
  summarizeSkipReasons,
} from '../channel/aria2-claim';
import { createSender, type Aria2SenderLike } from '../channel/aria2-send';
import { type Aria2Task, getGlobalStat, listActive, listWaiting, listStoppedRange, ping } from '../channel/aria2-tasks';
import { type DownloadPlan, type DownloadResult, downloadWithRetry } from '../channel/browser';
import { downloadWithoutArchive } from '../channel/fallback';
import { downloadViaGm, hasGmDownloadApi, probeFileName } from '../channel/gm-download';
import { clearRootHandle, hasRootPermission, loadRootHandle, requestRootPermission, saveRootHandle } from '../channel/handle-store';
import { canPickDirectory, pickerApi } from '../core/safe-window';
// 副作用导入：只写 `import type` 会被编译器擦掉，自定义元素就永远不会注册，
// 于是 createElement 拿到的是 HTMLUnknownElement，调它的方法直接抛错。
import '../components/panel';
import { type Aria2State, type FileRowElement } from '../components/file-row';
import { type PanelDownloadDetail, type PanelElement, type ToolAction } from '../components/panel';
import { DownloadUrlError, resolveDownloadUrl } from './download-url';
import { createImageBatch } from './image-batch';
import { type GqlTransport, createGqlTransport, fetchModFiles } from './gql';
import { resolveViewer } from './viewer-remote';

/** 一行要显示与下载的全部信息，由各页面自己组出来 */
export interface PanelFileSeed {
  fileId: string;
  /** 行标题 */
  name: string;
  /** 不带 v 前缀的说明文本（合集里放「合集指定的文件名」） */
  note?: string;
  version?: string;
  sizeInBytes: number;
  category?: string;
  /**
   * 接口给的原始下载直链。
   *
   * aria2 认领要靠它做二级精确匹配（URL 文件名与接口给的一致），
   * 传丢了就只剩标题+版本这类弱判据，认领会大面积失败。
   */
  uri?: string;
  /**
   * 文件所属 mod。
   *
   * 认领 aria2 任务时按 modId 兜底：合集里一个 mod 只有一个文件，
   * 而用户可能下的是该 mod 的另一个文件，fileId 对不上但 modId 对得上。
   */
  modId?: number;
  /** 页面自己判断的已下载（详情页读站点标记；合集页没有这一项） */
  downloaded?: boolean;
}

export interface FilePanelSource {
  /** 面板顶部那行文字 */
  summary: () => string;
  /** 取清单；每次 reload 都会调 */
  load: () => Promise<{
    gameId: string;
    files: PanelFileSeed[];
  }>;
  /** 该文件用哪个 modId 换直链：详情页固定是当前 mod，合集页每个文件各不相同 */
  modIdFor: (file: PanelFileSeed) => number;
  /** 归档目录（相对归档根）：详情页「游戏/Mod」，合集页「游戏/合集 rN/Mod」 */
  folderFor: (file: PanelFileSeed) => string;
  /**
   * 认领与自动回填只处理属于这个 mod 的任务；**不传或传 0 表示不限 mod**。
   *
   * 详情页填当前 mod；合集页跨多个 mod，一个 id 框不住整份清单，所以不传 ——
   * 传 0 而不是「不传」会被当成一个真实 modId，把全部任务判成「不属于当前 mod」。
   */
  backfillModId?: number;
  /** 页面额外的工具条动作（返回 true 表示这个动作已被页面处理，如整批下载） */
  onTool?: (tool: ToolAction) => boolean | Promise<boolean>;
  /**
   * 这个页面的图片地址清单；不提供则图片按钮点下去会提示没有图。
   *
   * 详情页来自页面缩略图墙 + mod 封面，合集页来自合集的媒体图，其余流程完全共用。
   */
  images?: () => Promise<string[]> | string[];
  /** 图片落到的目录（相对归档根），不含 mod 层；不提供则用第一个文件的目录 */
  imageFolder?: () => string;
}

export interface FilePanelDeps {
  gqlTransport?: GqlTransport;
  fetchImpl?: typeof fetch;
  /** 选目录：默认弹系统的目录选择器；测试可注入假的句柄 */
  pickDirectory?: () => Promise<FileSystemDirectoryHandle>;
  /** 下载实现：默认走浏览器通道；测试可注入桩 */
  downloadFile?: (
    directory: FileSystemDirectoryHandle,
    plan: DownloadPlan,
    hooks: {
      onProgress?: (done: number, total: number) => void;
      onRetry?: (attempt: number, maxAttempts: number, reason: string) => void;
      /** 中断信号：暂停/停止时要能打断正在写的这一段 */
      signal?: AbortSignal;
    },
  ) => Promise<DownloadResult>;
  /** aria2 发送器：默认按设置创建；测试可注入假实现 */
  aria2Sender?: Aria2SenderLike | null;
  /** 设置快照：默认从存储读；测试直接给，省去准备 GM 存储 */
  /**
   * 设置快照：默认从存储读；测试或调用方可以只给要覆盖的字段。
   * 类型放宽成 Partial，缺的字段一律用默认值补齐 —— 否则每加一个设置项，
   * 所有构造 Settings 的地方都要跟着改一遍。
   */
  settings?: Partial<Settings>;
  /** aria2 是否已连上：给了就跳过真实探测（测试用） */
  aria2Ready?: boolean;
  /** aria2 连通性探测：默认走真实 RPC；测试可注入以控制时序 */
  probeAria2?: () => Promise<boolean>;
  /** 取 aria2 当前活动任务：默认走真实 RPC；测试可注入 */
  listActiveTasks?: () => Promise<Aria2Task[]>;
}

export interface FilePanelController {
  reload: () => Promise<void>;
  files: () => PanelFileSeed[];
  /** 统计快照：目前不上 UI，留给以后的筛选/角标接线 */
  stats: () => { total: number; downloaded: number };
  /** 手动全量回填 */
  backfill: () => Promise<void>;
  panel: PanelElement;
  /** 页面自建入口（如整批下载）按 fileId 发一个文件，走与点行按钮完全相同的通道 */
  downloadFile: (fileId: string) => Promise<void>;
  /**
   * 换页时调用：停掉所有 aria2 订阅、摘掉 window/document 监听、移除面板。
   *
   * 不做这件事的话，站内换几次页就有几套 1Hz 轮询在后台跑，同一个 gid 还会被
   * 两个面板同时订阅，进度互相覆盖。
   */
  stop: () => void;
  /**
   * 批量任务的运行控制。两条通道一起管：
   *   pause  —— 浏览器当前段中断 + aria2 任务 pause（保留队列位置）
   *   resume —— aria2 unpause + 被中断的浏览器下载从断点重新发起
   *   stop   —— 浏览器当前段中断 + aria2 任务 remove（终止）
   */
  control: {
    pause: () => Promise<void>;
    resume: () => Promise<void>;
    stop: () => Promise<void>;
    isPaused: () => boolean;
    isStopped: () => boolean;
  };
}

/**
 * 落盘文件名。
 *
 * 优先用 CDN 直链末段——那里是站点自己生成的真名（形如
 * `标题-<modId>-<fileId>-<版本>-<时间戳>.zip`），带正确扩展名。
 * 接口返回的文件名只是显示标题，常不带扩展名，直接当文件名会落出一个
 * 双击打不开的无后缀文件（实测踩过）。
 */
export function buildFileName(
  file: { fileId: string; name: string; uri?: string },
  resolvedUrl: string,
): string {
  const fromUrl = fileNameFromUrl(resolvedUrl);
  if (/\.[A-Za-z0-9]{1,8}$/.test(fromUrl)) return sanitizeFileName(fromUrl, `file-${file.fileId}.zip`);

  // 直链末段也没有扩展名（少见）：用标题接上从直链借来的扩展名
  const base = sanitizeFileName(file.name, `file-${file.fileId}`);
  const extension = extensionOf(fromUrl) || extensionOf(file.uri ?? '') || '.zip';
  return `${base}${extension}`;
}

/** 错误码 → 用户能照着做的提示 */
function describeError(error: unknown): string {
  if (error instanceof DownloadUrlError) return error.message;
  const code = (error as DownloadUrlError | null)?.code;
  if (code) return String((error as Error).message || code);
  const message = (error as Error | null)?.message ?? String(error);
  return message || '下载失败';
}

/** 探测超时：比正式请求短，别让面板一直挂着等 aria2 */
const ARIA2_PROBE_TIMEOUT_MS = 5_000;

/**
 * 回填条数硬上限。
 *
 * 下载可能很久以前就完成了，只取最近一批会正好漏掉「早就下完、但本地记录丢了」的文件。
 * 这个上限只防极端情况（历史记录异常多）把一次刷新拖慢。
 */
const BACKFILL_HARD_LIMIT = 2000;

/**
 * 自动回填只看最近这么多条。
 *
 * 刷新页面时顺手做，没必要为「几十秒的刷新」去翻几千条历史；
 * 更早的记录由设置面板的手动回填负责（那里扫全部）。
 */
const AUTO_BACKFILL_LOOKBACK = 100;

/** 同文件连点保护：重复触发会反复要直链，白耗站点配额并可能触发限流 */
const REPEAT_GUARD_MS = 30_000;

/**
 * 探测 aria2 是否连得上。
 *
 * 只用来决定按钮是可用还是置灰，所以任何失败都算「连不上」，不往外抛：
 * 连不上不该影响浏览器通道，也不该让整个面板报错。
 */
async function probeAria2(url: string, token: string): Promise<boolean> {
  const timeout = new Promise<never>((_resolve, reject) => {
    setTimeout(() => reject(new Error('探测超时')), ARIA2_PROBE_TIMEOUT_MS);
  });
  try {
    await Promise.race([ping(createGmPost(), { url, token }), timeout]);
    return true;
  } catch {
    return false;
  }
}

/**
 * 把行数据转成认领用的文件描述。
 *
 * 单独成函数是为了能被测试钉住：`uri` 一旦漏传，认领就只剩标题+版本这类弱判据，
 * 表现是「刷新页面后 aria2 在跑的任务接不回来」，而且不报任何错。
 */
export function toClaimFiles(files: PanelFileSeed[]): ClaimFile[] {
  return files.map((file) => ({
    fileId: file.fileId,
    name: file.name,
    version: file.version ?? '',
    ...(file.uri ? { uri: file.uri } : {}),
    ...(file.modId ? { modId: file.modId } : {}),
  }));
}

export async function mountFilePanel(
  container: HTMLElement,
  source: FilePanelSource,
  deps: FilePanelDeps = {},
): Promise<FilePanelController> {
  const transport = deps.gqlTransport ?? createGqlTransport({ fetchImpl: deps.fetchImpl });
  // 默认带退避重试：卡死与断流靠磁盘断点续，不会把已下好的部分丢掉
  const downloadFile = deps.downloadFile ?? downloadWithRetry;
  const pickDirectory =
    deps.pickDirectory ??
    // 必须用绑定过真实 window 的选择器：直接调会抛 Illegal invocation
    (() => {
      const picker = pickerApi();
      if (!picker) throw new Error('当前环境不提供目录选择器');
      return picker({ id: scopedId('archive'), mode: 'readwrite' });
    });

  /**
   * 归档能力按**运行时探测**分档，不按平台判断：
   *   fsa  —— 探测到目录选择器：能自建目录、能分段续传（实测 Android Edge 也支持）
   *   gm   —— 探测不到时靠 GM_download 的 name 带子目录
   *   none —— 两条都没有：只能普通下载，界面上必须如实说明
   */
  const archiveChannel: 'fsa' | 'gm' | 'none' = canPickDirectory()
    ? 'fsa'
    : hasGmDownloadApi()
      ? 'gm'
      : 'none';

  const panel = document.createElement(tag('panel')) as PanelElement;
  container.append(panel);

  /**
   * 横竖屏由外层判断后写进属性，组件只按属性切 CSS。
   * 放到组件里自己读 innerWidth 会让「同一份组件」在不同容器里表现不一致，
   * 也没法在预览页里直接摆出横屏效果。
   */
  function applyLayout(): void {
    panel.setLayout(window.innerWidth > window.innerHeight ? 'landscape' : 'portrait');
  }
  applyLayout();
  window.addEventListener('resize', applyLayout);
  window.addEventListener('orientationchange', applyLayout);

  let currentFiles: PanelFileSeed[] = [];
  let gameId = '';

  /** 当前页面打开期间已确认可写的目录 */
  let activeDirectory: FileSystemDirectoryHandle | null = null;

  /**
   * 落盘文件名缓存（fileId → 名字）。
   *
   * 浏览器通道与 aria2 是两条独立入口，若各算一次名字，同一文件可能因为
   * 直链签名不同而得到两个名字；先下后发就会在磁盘上留下两份。
   */
  const fileNameCache = new Map<string, string>();

  function fileNameFor(file: PanelFileSeed, resolvedUrl: string): string {
    const cached = fileNameCache.get(file.fileId);
    if (cached) return cached;
    const name = buildFileName(file, resolvedUrl);
    fileNameCache.set(file.fileId, name);
    return name;
  }
  /** 从库里读到、可能已失效的旧句柄：下载时在手势里续一次权限 */
  let rememberedHandle: FileSystemDirectoryHandle | null = null;
  /** 旧句柄存在但权限失效，界面要提示「需重新授权」 */
  let rootExpired = false;

  panel.setSummary('正在读取文件列表…');
  // 名字走公共入口：老站直接读 DOM，新站用头像里的 memberId 反查
  void resolveViewer(transport).then((viewer) => panel.setAccount(viewer.name, viewer.role));

  const settings: Settings = { ...DEFAULT_SETTINGS, ...(deps.settings ?? loadSettings()) };
  // 没配 aria2 → 不显示按钮；配了但还没探测完 → 先置灰，避免用户点了才报错
  let aria2State: Aria2State = settings.aria2Url ? 'offline' : 'hidden';
  panel.setAria2Ready(false);

  /** aria2 发送器；没配地址就不创建，按钮也不会出现 */
  const aria2Sender: Aria2SenderLike | null =
    deps.aria2Sender !== undefined
      ? deps.aria2Sender
      : settings.aria2Url
        ? createSender(
            createGmPost(),
            { url: settings.aria2Url, token: settings.aria2Token },
            { connections: aria2Connections() },
          )
        : null;

  /**
   * 文件 → 进行中的 aria2 任务。
   *
   * 防重复必须按文件判、不能按 gid：同一个文件能拿到多个 gid，
   * 两条轮询会抢同一行进度条，总进度还会被先完成的那条提前摘掉。
   */
  const aria2Tasks = new Map<string, { gid: string; stop: () => void }>();

  /**
   * 认领需要两个前置条件同时满足：文件列表已就绪 + aria2 已连通。
   *
   * 这两个都是异步的（列表要请求接口、连通性要探测），谁先谁后不确定。
   * 只在某一侧完成时认领，会出现「探测先回来→列表还空」或「列表先好→状态还是 offline」，
   * 两种都会静默失败——所以用两个标记在两边各推一次。
   */
  let filesReady = false;
  let aria2Connected = false;

  function maybeClaimActiveTasks(): void {
    if (!filesReady || !aria2Connected) return;
    void claimActiveTasks();
    // 已完成的任务不在活动列表里：自动路径只扫最近 100 条，静默执行
    void backfillAll({ silent: true, limit: AUTO_BACKFILL_LOOKBACK, onlyCurrentMod: true });
  }

  /** 是否已经跑过一次真实探测：用来区分「还没探」与「探过且失败」 */
  let aria2Probed = false;

  /** 连通性结果统一在这里落地：状态、行渲染、以及「可以认领了」的通知 */
  function applyAria2Reachable(reachable: boolean): void {
    aria2Probed = true;
    aria2State = reachable ? 'ready' : 'offline';
    aria2Connected = reachable;
    panel.setAria2Ready(reachable);
    // 探测结果回来再刷一遍行状态：首屏可能已经画好了
    if (currentFiles.length) renderRows(currentFiles);
    if (!reachable) {
      // 只降级按钮，不覆盖状态行：aria2 重启期间短暂探不到是常态，
      // 把红字钉在面板上会盖掉「正在下载 / 已保存」这类更该被看到的信息
      const busy = /正在下载|已交给 aria2|已发起|正在获取下载地址/.test(panel.statusText());
      if (!busy) panel.setStatus('aria2 连不上：稍后点面板「刷新」可重试', 'info');
      return;
    }
    maybeClaimActiveTasks();
  }

  /**
   * 重新对一遍 aria2：探测连通性 + 认领在跑的任务。
   *
   * 除启动时调用，也在「页面回到前台」时调用 —— 切后台期间请求会被浏览器挂起、
   * 定时器也被节流，而服务端的下载照旧在跑；回前台重新对一次，进度就接上了，
   * 不必让用户手动刷新页面。
   */
  async function refreshAria2(): Promise<void> {
    if (!settings.aria2Url) return;
    const probe = deps.probeAria2 ?? (() => probeAria2(settings.aria2Url, settings.aria2Token));
    const reachable = await probe().catch(() => false);
    applyAria2Reachable(reachable);
  }

  if (deps.aria2Ready !== undefined) {
    // 测试或其他调用方已经知道连通性时，没必要再发一次真实请求
    applyAria2Reachable(deps.aria2Ready);
  } else if (settings.aria2Url) {
    void refreshAria2();
  }

  function syncAuthState(): void {
    panel.setAuthState({
      channel: archiveChannel,
      authorized: Boolean(activeDirectory),
      expired: rootExpired,
      folder: currentFiles.length ? source.folderFor(currentFiles[0]) : '',
    });
  }

  /** 进行中的任务：fileId → 已下字节 / 总字节 / 来源 */
  const activeTasks = new Map<string, { loaded: number; total: number; source: 'browser' | 'aria2' }>();
  const totalMeter = new SpeedMeter();
  let lastTotalAt = 0;

  /** 容器的可选能力：悬浮球能显示「环形进度 + 总速度」，普通容器没有就跳过 */
  const dockLike = container as unknown as {
    setDownloadState?: (state: { active: boolean; percent: number; speedLabel: string }) => void;
  };

  /**
   * 汇总总进度。
   *
   * 500ms 节流：进度回调在大文件下每秒几十次，每次都改 DOM 会把页面拖卡。
   * 速度只在汇总字节真的推进时采样，重复样本会把增量摊薄。
   */
  function refreshTotal(force = false): void {
    const now = Date.now();
    if (!force && now - lastTotalAt < 500) return;
    lastTotalAt = now;

    let loaded = 0;
    let total = 0;
    let browserCount = 0;
    let aria2Count = 0;
    for (const task of activeTasks.values()) {
      loaded += task.loaded;
      total += task.total;
      if (task.source === 'aria2') aria2Count += 1;
      else browserCount += 1;
    }
    const active = activeTasks.size > 0;
    const speed = active ? totalMeter.push(loaded) : 0;
    const speedLabel = active ? formatSpeed(speed) : '';
    panel.setTotal({
      active,
      loaded,
      total,
      speedLabel,
      sourceLabel: formatSourceLabel(browserCount, aria2Count),
    });

    // 悬浮球同步显示整体进度：有任务时变环形进度，结束后回到图标
    dockLike.setDownloadState?.({
      active,
      percent: total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0,
      speedLabel,
    });
  }

  function trackTask(fileId: string, loaded: number, total: number, source: 'browser' | 'aria2' = 'browser'): void {
    activeTasks.set(fileId, { loaded, total, source });
    refreshTotal();
  }

  function untrackTask(fileId: string): void {
    if (!activeTasks.delete(fileId)) return;
    // 全部结束时复位速度采样，免得上一轮的速度被带进下一轮
    if (!activeTasks.size) totalMeter.reset();
    refreshTotal(true);
  }

  function isDownloaded(file: PanelFileSeed): boolean {
    // 正在跑的不算「已下载」。
    //
    // 同一个文件可以再下一次（暂停后继续、或者手动再点一次），本地记录里还留着
    // 上次的完成痕迹；这时若照旧标「已下载」，行上就会同时出现徽章和进度条 ——
    // 一个说下完了、一个说才 2%，自相矛盾。
    if (activeTasks.has(file.fileId) || aria2Tasks.has(file.fileId)) return false;
    // 其余只有两个来源：本地记录（fileId 键）与页面自己的标记（seed 上已经算好）
    return Boolean(loadDownloaded()[file.fileId]) || Boolean(file.downloaded);
  }

  function renderRows(files: PanelFileSeed[]): void {
    panel.setFiles(
      files.map((file) => ({
        fileId: file.fileId,
        name: file.name || `文件 ${file.fileId}`,
        version: file.version,
        note: file.note,
        sizeLabel: file.sizeInBytes ? formatBytes(file.sizeInBytes) : '',
        category: file.category,
        // 本地记录 + 页面自己的「已下载」标记：换设备或清过存储时本地是空的，
        // 页面标记能把「这台机器没下过、但你其实下过」的情况补上
        downloaded: isDownloaded(file),
        aria2State,
      })),
    );
    panel.setSummary(source.summary());
  }

  /** 页面在 reload 里准备好的「已下载」标记由 load 一并交回来，这里只负责接住 */

  /** 描述文件属于哪个 mod / 落到哪个目录：两个页面实现不同，其余全共用 */
  function modIdOf(file: PanelFileSeed): number {
    const modId = source.modIdFor(file);
    if (!Number.isFinite(modId) || modId <= 0) throw new Error('这个文件没有对应的 mod，无法取下载地址');
    return modId;
  }

  async function reload(): Promise<void> {
    panel.setStatus('正在读取文件列表…');
    // 上次探测过且失败，就顺带重探一次：用户常常是「先把 aria2 起来，再回来点刷新」，
    // 只改文件列表、不重探连通性的话，面板会一直停在 offline，像是点刷新没用
    if (settings.aria2Url && aria2Probed && aria2State === 'offline') void refreshAria2();
    try {
      const loaded = await source.load();
      currentFiles = loaded.files;
      gameId = loaded.gameId;
      renderRows(currentFiles);
      syncAuthState();
      panel.setStatus('');
      // 文件列表就绪：如果 aria2 也已经连通，这一刻就去认领在跑的任务
      filesReady = true;
      maybeClaimActiveTasks();
    } catch (error) {
      panel.setSummary('读取失败');
      panel.setStatus(describeError(error), 'error');
    }
  }

  /**
   * 启动时恢复上次授权的目录。
   *
   * 只查询权限、不申请：刷新后用户不一定还在手势窗口里，申请必失败。
   * 权限已回落时记下来，等用户真正点下载时在手势里续一次。
   */
  async function restoreDirectory(): Promise<void> {
    if (archiveChannel !== 'fsa' || activeDirectory) return;
    const handle = await loadRootHandle();
    if (!handle) return;
    if (await hasRootPermission(handle)) {
      activeDirectory = handle;
      rememberedHandle = handle;
      rootExpired = false;
    } else {
      rememberedHandle = handle;
      rootExpired = true;
    }
    syncAuthState();
  }

  /**
   * 下载链路用：确保有可用目录，**绝不弹目录选择器**。
   *
   * reason 的区分很重要：
   *   never  —— 从来没选过：首次可以从下载链路里弹一次选择器
   *   denied —— 选过但权限拿不回来：**不允许再弹**，只提示去工具条重选
   *              （否则每次刷新/每次点下载都弹一次系统目录框，非常烦）
   *   ok     —— 可用
   */
  async function ensureRoot(): Promise<{
    handle: FileSystemDirectoryHandle | null;
    reason: 'ok' | 'never' | 'denied';
  }> {
    if (activeDirectory) return { handle: activeDirectory, reason: 'ok' };

    const handle = rememberedHandle ?? (await loadRootHandle());
    if (!handle) return { handle: null, reason: 'never' };

    if ((await hasRootPermission(handle)) || (await requestRootPermission(handle))) {
      activeDirectory = handle;
      rememberedHandle = handle;
      rootExpired = false;
      syncAuthState();
      return { handle, reason: 'ok' };
    }
    rememberedHandle = handle;
    rootExpired = true;
    syncAuthState();
    return { handle: null, reason: 'denied' };
  }

  /**
   * 图片批量。
   *
   * 与文件下载共用同一套目录授权与 aria2 发送器，页面只提供「图片从哪来」与「落到哪」。
   */
  const imageBatch = createImageBatch({
    panel,
    settings,
    collect: () => source.images?.() ?? [],
    folder: () => source.imageFolder?.() ?? (currentFiles.length ? source.folderFor(currentFiles[0]) : ''),
    ensureDirectory: ensureRoot,
    downloadFile,
    get aria2() {
      // 用取值器：aria2 发送器与连通性都是可变状态，取快照会把「后配上的」漏掉
      return { sender: aria2Sender, ready: () => aria2State === 'ready' };
    },
    channel: archiveChannel,
  });

  /** 只有工具条「选目录」会走这里：弹一次目录选择器并落库 */
  async function pickRoot(): Promise<FileSystemDirectoryHandle | null> {
    try {
      const handle = await pickDirectory();
      activeDirectory = handle;
      rememberedHandle = handle;
      rootExpired = false;
      // 落库失败不影响本次下载，只是刷新后要重选
      const saved = await saveRootHandle(handle);
      if (!saved) panel.setStatus('目录已选，但浏览器没能记住（刷新后需重选）', 'info');
      syncAuthState();
      return handle;
    } catch (error) {
      if ((error as Error | null)?.name === 'AbortError') {
        panel.setStatus('已取消目录授权');
        return null;
      }
      panel.setStatus(describeError(error), 'error');
      return null;
    }
  }

  /**
   * 决定这次用哪条通道。
   *
   * 弹目录选择器的条件只有一个：**从来没选过目录**。
   * 选过之后即使权限失效也不再弹系统目录框（每次刷新都弹一次太烦），
   * 改为提示用户去工具条点「选目录」。
   */
  async function resolveChannel(): Promise<{ channel: 'fsa' | 'gm' | 'none'; directory: FileSystemDirectoryHandle | null }> {
    if (archiveChannel !== 'fsa') return { channel: archiveChannel, directory: null };

    const root = await ensureRoot();
    if (root.handle) return { channel: 'fsa', directory: root.handle };

    if (root.reason === 'never') {
      const picked = await pickRoot();
      if (picked) return { channel: 'fsa', directory: picked };
      return { channel: 'none', directory: null };
    }

    // 权限失效：不再弹目录框（每次刷新都弹一次太烦），但 GM 档仍能带子目录归档，
    // 掉到「none」会让文件全落进浏览器下载根目录、名字也不保证 —— 那才是真的功能坏了
    const fallbackChannel = hasGmDownloadApi() ? 'gm' : 'none';
    panel.setStatus(
      fallbackChannel === 'gm'
        ? '归档目录权限已失效，本次交给浏览器下载：请点工具条的「选目录」重新授权'
        : '归档目录权限已失效，请点工具条的「选目录」重新授权',
      'error',
    );
    return { channel: fallbackChannel, directory: null };
  }

  const recentDownloads = new Map<string, number>();

  /**
   * 暂停 / 停止要能真的打断在跑的东西，不能只让批量循环别再发起。
   *
   * 两条通道分别处理：
   *   - 浏览器通道：AbortSignal 中断当前这一段（已落盘的字节保留，续传从磁盘大小接着来）
   *   - aria2：暂停用 `pause`（保留队列位置）、停止用 `remove`（终止任务）
   */
  let paused = false;
  let stopped = false;
  /** 当前浏览器通道的下载控制器：暂停/停止要能打断正在写的这一段 */
  let browserController: AbortController | null = null;
  /** 当前浏览器通道正在写的文件：判断「这一行是不是它」 */
  let downloadingFileId: string | null = null;
  /** 被暂停打断的文件：继续时从断点重新发起 */
  let interruptedFileId: string | null = null;
  /**
   * 这一次中断是「行内暂停/停止」还是「批量暂停」。
   *
   * 行内按钮必须用独立标记：直接把批量用的 paused/stopped 置位会让之后所有下载
   * 都被当成「用户要停」，得等整页刷新才恢复。
   */
  let singleInterrupt: 'pause' | 'stop' | null = null;

  function isTooSoon(fileId: string): boolean {
    const last = recentDownloads.get(fileId);
    return last !== undefined && Date.now() - last < REPEAT_GUARD_MS;
  }

  async function startDownload(file: PanelFileSeed, row: FileRowElement | undefined): Promise<void> {
    if (isTooSoon(file.fileId)) {
      panel.setStatus('刚刚已发起过同一个文件，请稍候再试', 'info');
      return;
    }
    recentDownloads.set(file.fileId, Date.now());

    row?.setAttribute('state', 'downloading');
    row?.setProgress(0, '准备中…');
    panel.setStatus('正在获取下载地址…');
    // 先登记进总进度：即使拿地址失败，用户也能看到「有一个任务在准备」
    trackTask(file.fileId, 0, file.sizeInBytes || 0, 'browser');

    try {
      const target = await resolveChannel();
      const url = await resolveDownloadUrl(
        { fetchImpl: deps.fetchImpl },
        { domain: '', modId: modIdOf(file), fileId: file.fileId, gameId },
      );
      const fileName = fileNameFor(file, url);
      const folder = source.folderFor(file);

      if (target.channel === 'fsa' && target.directory) {
        panel.setStatus('正在下载…');
        browserController = new AbortController();
        downloadingFileId = file.fileId;
        const result = await downloadFile(
          target.directory,
          {
            url,
            directoryPath: folder,
            fileName,
            // 不传总大小的话通道只能「一次 GET 到底」：分段、续传、进度全部失效
            totalBytes: file.sizeInBytes || undefined,
          },
          {
            // 暂停/停止靠它打断当前段：已落盘的字节不会丢，续传从磁盘大小接着来
            signal: browserController.signal,
            onProgress: (done, total) => {
              const percent = percentOf(done, total);
              row?.setProgress(percent, `${formatBytes(done)} / ${formatBytes(total)} · ${percent}%`);
              trackTask(file.fileId, done, total, 'browser');
            },
            onRetry: (attempt, maxAttempts, reason) => {
              // 明确告诉用户是在重试而不是卡死：重试会从已落盘的位置继续
              panel.setStatus(`第 ${attempt}/${maxAttempts} 次重试（${reason}）`, 'info');
            },
          },
        );
        browserController = null;
        downloadingFileId = null;
        // 能走到这里说明通道已确认写满：0 字节与残缺都会在通道内抛错
        markDownloaded(file.fileId);
        row?.setAttribute('state', 'done');
        untrackTask(file.fileId);
        renderRows(currentFiles);
        panel.setStatus(`已保存：${folder}/${result.fileName}`, 'ok');
        return;
      }

      if (target.channel === 'gm') {
        // GM_download 是 URL 直传、下载完不能改名，落盘前先探一次真实文件名；
        // 探测结果来自响应头，必须在这里过一遍清洗才能拼进路径（命名逻辑只有这一处）
        const probed = await probeFileName(url, fileName, deps.fetchImpl);
        const probedName = sanitizeFileName(probed, fileName);
        await downloadViaGm(url, `${folder}/${probedName}`);
        markDownloaded(file.fileId);
        row?.setAttribute('state', 'done');
        untrackTask(file.fileId);
        renderRows(currentFiles);
        panel.setStatus(`已交给浏览器下载：${folder}/${probedName}`, 'ok');
        return;
      }

      // 两条归档通道都没有：普通下载，文件名由浏览器决定，界面上照实说
      const fallbackResult = await downloadWithoutArchive(url, fileName);
      if (!fallbackResult.ok) throw new Error(fallbackResult.message);
      markDownloaded(file.fileId);
      row?.setAttribute('state', 'done');
      untrackTask(file.fileId);
      renderRows(currentFiles);
      panel.setStatus(fallbackResult.message, 'ok');
    } catch (error) {
      // 失败后解除连点保护：用户想立刻重试不该被 30 秒挡在外面（断点还在）
      browserController = null;
      downloadingFileId = null;
      untrackTask(file.fileId);
      // 行内暂停/停止：只影响这一次，不影响批量状态与后续下载
      if (singleInterrupt && interruptedFileId === file.fileId) {
        const reason = singleInterrupt;
        singleInterrupt = null;
        interruptedFileId = null;
        row?.setAttribute('state', 'idle');
        row?.setProgress(0, reason === 'pause' ? '已暂停' : '已停止');
        panel.setStatus(
          reason === 'pause' ? '已暂停这一行：点「一键下载」可从断点续' : '已停止这一行',
          'info',
        );
        return;
      }
      // 批量暂停/停止打断：行回到可再点的状态，已落盘字节保留
      if (paused || stopped) {
        interruptedFileId = paused ? file.fileId : null;
        row?.setAttribute('state', 'idle');
        row?.setProgress(0, paused ? '已暂停' : '已停止');
        panel.setStatus(
          paused ? '已暂停这一行：点「一键下载」可从断点续' : '已停止这一行',
          'info',
        );
        return;
      }
      recentDownloads.delete(file.fileId);
      row?.setAttribute('state', 'error');
      panel.setStatus(describeError(error), 'error');
    }
  }

  /** 继续某一个被暂停的 aria2 任务 */
  async function resumeOne(fileId: string): Promise<void> {
    const entry = aria2Tasks.get(fileId);
    if (!entry || !aria2Sender) {
      panel.setStatus('这一行没有可继续的任务', 'info');
      return;
    }
    const ok = await aria2Sender.unpause(entry.gid).then(() => true).catch(() => false);
    if (ok) panel.rowOf(fileId)?.removeAttribute('paused');
    panel.setStatus(ok ? `已继续（gid ${entry.gid}）` : '继续失败：aria2 拒绝了请求', ok ? 'info' : 'error');
  }

  /** 暂停某一个文件的任务：浏览器中断当前段 / aria2 任务暂停（保留队列位置） */
  async function pauseOne(fileId: string): Promise<void> {
    const entry = aria2Tasks.get(fileId);
    if (entry && aria2Sender) {
      const ok = await aria2Sender.pause(entry.gid).then(() => true).catch(() => false);
      panel.setStatus(ok ? `已暂停（gid ${entry.gid}）` : '暂停失败：aria2 拒绝了请求', ok ? 'info' : 'error');
      return;
    }
    if (browserController && downloadingFileId === fileId) {
      // 行内暂停：不动批量的 paused，只标这一次中断的原因
      singleInterrupt = 'pause';
      interruptedFileId = fileId;
      browserController.abort();
      return;
    }
    panel.setStatus('这一行现在没有在跑的任务', 'info');
  }

  /** 停止某一个文件的任务：浏览器中断 / aria2 任务移除（终止，不是暂停） */
  async function stopOne(fileId: string): Promise<void> {
    const entry = aria2Tasks.get(fileId);
    if (entry) {
      entry.stop();
      aria2Tasks.delete(fileId);
      await aria2Sender?.remove(entry.gid).catch(() => undefined);
      untrackTask(fileId);
      const row = panel.rowOf(fileId);
      row?.setAttribute('state', 'idle');
      row?.setProgress(0, '已停止');
      panel.setStatus('已停止，并移除了 aria2 任务', 'info');
      return;
    }
    if (browserController && downloadingFileId === fileId) {
      singleInterrupt = 'stop';
      browserController.abort();
      return;
    }
    panel.setStatus('这一行现在没有在跑的任务', 'info');
  }

  /** 暂停：批量循环停在新任务之前 + 浏览器当前段中断 + aria2 任务暂停 */
  async function pauseAll(): Promise<void> {
    paused = true;
    browserController?.abort();
    let pausedTasks = 0;
    if (aria2Sender && aria2State === 'ready') {
      for (const { gid } of aria2Tasks.values()) {
        const ok = await aria2Sender.pause(gid).then(() => true).catch(() => false);
        if (ok) pausedTasks += 1;
      }
    }
    panel.setStatus(`已暂停（aria2 ${pausedTasks} 个任务暂停，保留队列位置）`, 'info');
  }

  /** 继续：批量循环恢复 + aria2 任务 unpause + 被中断的浏览器下载从断点重新发起 */
  async function resumeAll(): Promise<void> {
    paused = false;
    if (aria2Sender && aria2State === 'ready') {
      for (const { gid } of aria2Tasks.values()) {
        await aria2Sender.unpause(gid).catch(() => undefined);
      }
    }
    const interrupted = interruptedFileId;
    interruptedFileId = null;
    if (interrupted) {
      const file = currentFiles.find((entry) => entry.fileId === interrupted);
      if (file) void startDownload(file, panel.rowOf(interrupted));
    }
    panel.setStatus('已继续', 'info');
  }

  /** 停止：浏览器当前段中断 + aria2 在跑的任务移除（不只是停止轮询） */
  async function stopAll(): Promise<void> {
    paused = false;
    stopped = true;
    interruptedFileId = null;
    browserController?.abort();
    const entries = [...aria2Tasks.entries()];
    aria2Tasks.clear();
    for (const [, entry] of entries) {
      entry.stop();
      await aria2Sender?.remove(entry.gid).catch(() => undefined);
    }
    activeTasks.clear();
    refreshTotal(true);
    panel.setStatus(`已停止：${entries.length} 个 aria2 任务已移除`, 'info');
  }

  /**
   * aria2 任务的统一更新入口。
   *
   * 发送后订阅与刷新后认领都走这里：进度回显与收尾只有一份实现，
   * 否则两条路径各写一遍必然漏掉其中一半动作。
   */
  function onAria2Update(file: PanelFileSeed, row: FileRowElement | undefined, task: Aria2Task): void {
    // 暂停状态要落到行上：按钮据此在「暂停 / 继续」之间切换
    row?.toggleAttribute('paused', task.status === 'paused');
    if (task.status === 'complete') {
      finishAria2(file, row, { ok: true, message: `aria2 已完成：${file.name}` });
      return;
    }
    if (task.status === 'error' || task.status === 'removed') {
      // removed = aria2 里这个 gid 已经查不到了。可能是「下完出队」（磁盘上就是完整文件），
      // 也可能真被删了：以本地是否已记为完成来判，别把下好的文件标成失败
      const finished = Boolean(loadDownloaded()[file.fileId]);
      finishAria2(file, row, {
        ok: finished,
        message: finished
          ? `aria2 里已没有这个任务（${file.name} 应当已下完，已记为完成）`
          : `aria2 中断：${task.errorMessage || '任务已不在 aria2 里'}`,
      });
      return;
    }
    const percent = percentOf(task.completedLength, task.totalLength);
    row?.setProgress(
      percent,
      `${formatBytes(task.completedLength)} / ${formatBytes(task.totalLength)} · ${percent}%`,
    );
    // 来源标成 aria2：与浏览器通道共用同一张总进度表，界面上能分清谁在下
    trackTask(file.fileId, task.completedLength, task.totalLength, 'aria2');
  }

  /**
   * aria2 任务收尾：摘登记、写已下载、点亮行、清总进度 —— 全部只在这里。
   *
   * 这几件事分散在发送与轮询两处各写一遍，必然漏掉一两个，
   * 表现就是「下完了徽章不亮」或「总进度条不消失」。
   */
  function finishAria2(
    file: PanelFileSeed,
    row: FileRowElement | undefined,
    outcome: { ok: boolean; message: string },
  ): void {
    const entry = aria2Tasks.get(file.fileId);
    if (entry) {
      entry.stop();
      aria2Tasks.delete(file.fileId);
    }
    untrackTask(file.fileId);

    if (outcome.ok) {
      markDownloaded(file.fileId);
      row?.setAttribute('state', 'done');
      renderRows(currentFiles);
    } else {
      row?.setAttribute('state', 'error');
    }
    panel.setStatus(outcome.message, outcome.ok ? 'ok' : 'error');
  }

  /**
   * 把单个文件交给 aria2 下载。
   *
   * 两道判重都在发送前：已完整下载过的不发（aria2 会立刻判完成，只白刷状态行）；
   * 同一文件已在跑的不发（多一个 gid = 多一条轮询抢同一行进度）。
   */
  async function startAria2Task(file: PanelFileSeed, row: FileRowElement | undefined): Promise<void> {
    if (!aria2Sender) {
      panel.setStatus('先在设置里填 aria2 地址', 'error');
      return;
    }
    if (aria2State !== 'ready') {
      panel.setStatus('aria2 连不上：请检查设置里的地址与 token', 'error');
      return;
    }
    if (loadDownloaded()[file.fileId]) {
      panel.setStatus(`已下载过：${file.name}，未重复发送`, 'info');
      return;
    }
    const running = aria2Tasks.get(file.fileId);
    if (running) {
      panel.setStatus(`已在 aria2 下载中（gid ${running.gid}），未重复发送`, 'info');
      return;
    }

    row?.setAttribute('state', 'downloading');
    row?.setProgress(0, '发送中…');
    panel.setStatus('正在获取下载地址…');

    try {
      const url = await resolveDownloadUrl(
        { fetchImpl: deps.fetchImpl },
        { domain: '', modId: modIdOf(file), fileId: file.fileId, gameId },
      );
      const fileName = fileNameFor(file, url);
      // aria2 的 dir 必须是绝对路径；没配就交给它自己的 --dir，别传相对路径
      const root = settings.archiveRoot.trim().replace(/\/+$/, '');
      const dir = root ? `${root}/${source.folderFor(file)}` : undefined;

      const gid = await aria2Sender.send({ url, dir, out: fileName });
      const handle = aria2Sender.watch(gid, (task: Aria2Task) => onAria2Update(file, row, task));
      aria2Tasks.set(file.fileId, { gid, stop: handle.stop });
      panel.setStatus(`已交给 aria2（gid ${gid}）`, 'ok');
    } catch (error) {
      finishAria2(file, row, { ok: false, message: describeError(error) });
    }
  }

  /**
   * 认领 aria2 里已经在跑的任务。
   *
   * 刷新页面后本地的订阅表是空的，但 aria2 那边的下载还在继续。
   * 不认领的话界面上什么都看不到 —— 用户会以为任务丢了，甚至再发一遍造成重复下载。
   * 匹配规则与跳过原因分类都在 channel/aria2-claim 里，这一层只负责接订阅与画界面。
   */
  async function claimActiveTasks(): Promise<void> {
    if (!aria2Sender || !settings.aria2Url || aria2State !== 'ready') return;

    let tasks: Aria2Task[] = [];
    try {
      if (deps.listActiveTasks) {
        tasks = await deps.listActiveTasks();
      } else {
        const config = { url: settings.aria2Url, token: settings.aria2Token };
        // 同时取在跑的和等待/暂停的：tellActive 不含 paused，只查它会让暂停的任务
        // 在刷新后从界面消失，连「继续」都点不到
        const [active, waiting] = await Promise.all([
          listActive(createGmPost(), config),
          listWaiting(createGmPost(), config).catch(() => [] as Aria2Task[]),
        ]);
        tasks = [...active, ...waiting];
      }
    } catch {
      // 认领是锦上添花：连不上不该影响文件列表显示
      return;
    }

    // 合集页的 backfillModId 是 0（跨多个 mod）：这里传 undefined 表示不限 mod。
    // 传 0 会被认领逻辑当成「只认 modId=0 的任务」，结果一条都认不回来且不报错
    const modId = source.backfillModId && source.backfillModId > 0 ? source.backfillModId : undefined;
    const { claimed, skipped } = claimTasks({
      tasks,
      files: toClaimFiles(currentFiles),
      ...(modId === undefined ? {} : { modId }),
    });
    let recovered = 0;

    for (const item of claimed) {
      const file = currentFiles.find((entry) => entry.fileId === item.fileId);
      if (!file) continue;
      const row = panel.rowOf(item.fileId);

      // 已完成但页面还不知道：补记录 + 点亮徽章，与手动下载完工同一套收尾
      if (item.completed) {
        markDownloaded(item.fileId);
        row?.setAttribute('state', 'done');
        recovered += 1;
        continue;
      }

      if (aria2Tasks.has(item.fileId)) continue;
      const task = tasks.find((entry) => entry.gid === item.gid);
      if (!task) continue;

      row?.setAttribute('state', 'downloading');
      const handle = aria2Sender.watch(item.gid, (update) => onAria2Update(file, row, update));
      aria2Tasks.set(item.fileId, { gid: item.gid, stop: handle.stop });
      // 立刻按已有进度画一次，不必等第一次轮询
      onAria2Update(file, row, task);
      recovered += 1;
    }

    if (recovered) {
      renderRows(currentFiles);
      panel.setStatus(`已恢复 ${recovered} 个 aria2 任务的进度`, 'ok');
    }
    if (skipped.length) {
      // 明细只进控制台：状态行里几十条跳过原因没人看得完
      console.debug('[aria2] 认领跳过：', summarizeSkipReasons(skipped));
    }
  }

  /**
   * 回填：把 aria2 历史里「已完成但本地没记录」的文件补成已下载。
   *
   * 两条触发路径共用这一套实现，只是参数不同：
   *   - 自动（刷新页面时）：扫最近 100 条、只筛当前 mod、静默不刷状态行；
   *   - 手动（设置面板的按钮）：扫全部（上限 BACKFILL_HARD_LIMIT 条）、跨所有 mod。
   *
   * 起点必须倒推：tellStopped 的 offset 从最早那条数起，直接取 0..N 拿到的是最老的一批。
   */
  async function backfillAll(
    options: { silent?: boolean; onlyCurrentMod?: boolean; limit?: number } = {},
  ): Promise<void> {
    const { silent = false, onlyCurrentMod = false } = options;
    if (!aria2Sender || !settings.aria2Url) {
      if (!silent) panel.setStatus('先在设置里填 aria2 地址', 'error');
      return;
    }
    if (aria2State !== 'ready') {
      if (!silent) panel.setStatus('aria2 连不上：请检查设置里的地址与 token', 'error');
      return;
    }
    // 自动触发只看当前 mod：还没有文件列表就没有可标的行
    if (onlyCurrentMod && !currentFiles.length) return;

    const post = createGmPost();
    const config = { url: settings.aria2Url, token: settings.aria2Token };
    if (!silent) panel.setStatus('正在读取 aria2 已完成记录…');

    let tasks: Aria2Task[] = [];
    try {
      // 取**最近**一批已完成记录：起点必须倒推，tellStopped 的 offset 从最早那条数起
      const stat = await getGlobalStat(post, config);
      const available = Math.max(0, stat.numStopped);
      const take = Math.min(available, options.limit ?? BACKFILL_HARD_LIMIT);
      const start = Math.max(0, available - take);
      tasks = take > 0 ? await listStoppedRange(post, config, start, take) : [];
    } catch (error) {
      if (!silent) panel.setStatus(`回填失败：${describeError(error)}`, 'error');
      return;
    }

    // 同一 URL 在 uris 里会重复多份（aria2 为每个连接记一条），按 URL 去重
    // 同时留下落盘路径：站点会给内容哈希直链（URL 里没有 mod/file 信息），
    // 那种只能靠路径认，与认领用的是同一套判据
    const entries: Array<{ uri: string; path: string }> = [];
    for (const task of tasks) {
      if (task.status !== 'complete') continue;
      for (const file of task.files) {
        const uri = file.uri ?? '';
        if (!uri) continue;
        if (entries.some((entry) => entry.uri === uri)) continue;
        entries.push({ uri, path: file.path ?? '' });
      }
    }
    if (!entries.length) {
      if (!silent) panel.setStatus('aria2 里没有已完成任务', 'error');
      return;
    }

    // 同一个 mod 只查一次文件列表；失败也缓存，
    // 免得同 mod 的后续文件反复重试同一个坏请求
    const fileCache = new Map<string, ClaimFile[] | null>();
    const done = loadDownloaded();
    const seen = new Set<string>();
    const marked: string[] = [];
    const already: string[] = [];
    const currentModId = source.backfillModId ?? 0;
    let skipped = 0;
    let failed = 0;

    for (let index = 0; index < entries.length; index += 1) {
      if (!silent && index % 5 === 0) panel.setStatus(`回填 ${index + 1}/${entries.length}…`);

      const parsed = parseNexusCdnUrl(entries[index].uri);
      if (!parsed) {
        // 内容哈希直链：URL 里没有 mod/file 信息，退回用落盘路径在当前清单里认
        const byPath = matchByPath(
          { files: [{ path: entries[index].path }] } as unknown as Aria2Task,
          toClaimFiles(currentFiles),
        );
        if (!byPath) {
          skipped += 1;
          continue;
        }
        if (done[byPath] || seen.has(byPath)) {
          already.push(byPath);
          continue;
        }
        seen.add(byPath);
        markDownloaded(byPath);
        marked.push(byPath);
        panel.rowOf(byPath)?.setAttribute('state', 'done');
        continue;
      }

      // 自动触发只处理当前 mod：别的 mod 的文件不该在这个页面标徽章。
      // 合集页没有「当前 mod」（currentModId 为 0），这里改成不过滤，
      // 否则每一条都会被「不属于当前 mod」挡掉，回填等于没跑
      if (onlyCurrentMod && currentModId > 0 && String(parsed.modId) !== String(currentModId)) {
        skipped += 1;
        continue;
      }

      const cacheKey = `${parsed.gameId}/${parsed.modId}`;
      if (!fileCache.has(cacheKey)) {
        try {
          const files = await fetchModFiles(transport, Number(parsed.modId), parsed.gameId);
          fileCache.set(
            cacheKey,
            files.map((entry) => ({
              fileId: entry.fileId,
              name: entry.name,
              version: entry.version,
              uri: entry.uri,
            })),
          );
        } catch {
          fileCache.set(cacheKey, null);
        }
      }
      const files = fileCache.get(cacheKey);
      if (!files) {
        failed += 1;
        continue;
      }

      const fileId = pickFileIdByUrl(files, parsed.fileName, parsed.modId);
      if (!fileId) {
        skipped += 1;
        continue;
      }
      // 按「本次新增」计数：写标记本身幂等，但同一条记录可能在多个任务里重复出现
      if (done[fileId] || seen.has(fileId)) {
        already.push(fileId);
        continue;
      }
      seen.add(fileId);
      markDownloaded(fileId);
      marked.push(fileId);
      panel.rowOf(fileId)?.setAttribute('state', 'done');
    }

    if (marked.some((fileId) => currentFiles.some((file) => file.fileId === fileId))) {
      renderRows(currentFiles);
    }
    // 自动触发时不刷状态行：那条位置要留给「已保存 / 正在下载」这类用户更关心的信息
    if (!silent) {
      panel.setStatus(
        `回填完成：新增 ${marked.length}、已存在 ${already.length}、跳过 ${skipped}、失败 ${failed}`,
        'ok',
      );
    }
  }

  async function handleTool(tool: ToolAction | 'settings'): Promise<void> {
    switch (tool) {
      case 'refresh':
        await reload();
        return;
      case 'pair':
        // 主动换目录：清掉旧句柄与库里的记录再选，用于「换盘 / 换机器」
        activeDirectory = null;
        rememberedHandle = null;
        rootExpired = false;
        await clearRootHandle();
        syncAuthState();
        await pickRoot();
        return;
      case 'images':
        await imageBatch.download();
        return;
      case 'images-aria2':
        await imageBatch.sendToAria2();
        return;
      default: {
        // settings 交给入口层（只有它知道设置面板放在哪），页面自己的动作才交给 source
        if (tool === 'settings') return;
        if (source.onTool && (await source.onTool(tool))) return;
      }
    }
  }

  panel.addEventListener(EVENTS.download, (event) => {
    const payload = (event as CustomEvent<PanelDownloadDetail>).detail;
    const file = currentFiles.find((entry) => entry.fileId === payload?.fileId);
    if (!file) return;
    const row = panel.rowOf(file.fileId);
    // 行内四个按钮各管各的：发起用 browser/aria2，控制用 pause/stop，互不干扰。
    // 「暂停」按钮在已暂停的行上是「继续」，同一个 channel 由行上的 paused 属性区分
    if (payload.channel === 'pause') {
      const pausedRow = panel.rowOf(file.fileId)?.hasAttribute('paused');
      void (pausedRow ? resumeOne(file.fileId) : pauseOne(file.fileId));
      return;
    }
    if (payload.channel === 'stop') {
      void stopOne(file.fileId);
      return;
    }
    if (payload.channel === 'aria2') {
      void startAria2Task(file, row);
      return;
    }
    void startDownload(file, row);
  });

  panel.addEventListener(EVENTS.toolbar, (event) => {
    const tool = (event as CustomEvent<{ tool: ToolAction | 'settings' }>).detail?.tool;
    if (tool) void handleTool(tool);
  });

  await reload();
  // 恢复上次授权的目录（不阻塞首屏：面板先显示文件列表，句柄在后台恢复）
  void restoreDirectory();
  syncAuthState();

  /**
   * 回到前台时重新对一遍 aria2。
   *
   * 切到后台后浏览器会挂起请求、定时器也被节流，订阅可能长时间收不到进度；
   * 而服务端的下载照旧在跑（实测：页面在后台时 aria2 那边字节数仍在涨）。
   * 回前台主动认领一次，进度就接上了，不用让用户手动刷新。
   *
   * 面板被换掉（换路由）后自动解绑：这里挂在 document 上，不清理会随每次换页累积。
   */
  function onVisibilityChange(): void {
    if (document.visibilityState !== 'visible') return;
    if (!panel.isConnected) {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      return;
    }
    void refreshAria2();
  }
  document.addEventListener('visibilitychange', onVisibilityChange);

  return {
    reload,
    files: () => currentFiles,
    stats: () => ({
      total: currentFiles.length,
      downloaded: currentFiles.filter((file) => isDownloaded(file)).length,
    }),
    backfill: () => backfillAll({ silent: false, onlyCurrentMod: false }),
    panel,
    stop(): void {
      // 订阅全部停掉：换页后旧面板的轮询若继续跑，同一个 gid 会被两处同时订阅
      for (const entry of aria2Tasks.values()) entry.stop();
      aria2Tasks.clear();
      window.removeEventListener('resize', applyLayout);
      window.removeEventListener('orientationchange', applyLayout);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      panel.remove();
    },
    control: {
      pause: pauseAll,
      resume: resumeAll,
      stop: stopAll,
      isPaused: () => paused,
      isStopped: () => stopped,
    },
    downloadFile: async (fileId: string) => {
      // 已停止后不再发起：批量循环会退出，但行上的按钮仍可点，这里再兜一道
      if (stopped) return;
      const file = currentFiles.find((entry) => entry.fileId === fileId);
      if (!file) return;
      // 有 aria2 就按通道走 aria2（既定顺序），否则走浏览器通道
      if (aria2Sender && aria2State === 'ready') await startAria2Task(file, panel.rowOf(fileId));
      else await startDownload(file, panel.rowOf(fileId));
    },
  };
}
