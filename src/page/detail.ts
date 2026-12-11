import { archiveFolderPath } from '../core/archive';
import { splitIntoBatches } from '../core/batch';
import { tag, scopedId } from '../core/brand';
import { loadDownloaded, markDownloaded } from '../core/downloaded';
import { EVENTS } from '../core/events';
import { sanitizeFileName } from '../core/filename';
import { extensionOf, fileNameFromUrl, parseNexusCdnUrl } from '../core/url';
import { formatBytes, formatSpeed, percentOf } from '../core/format';
import { SpeedMeter, formatSourceLabel } from '../core/speed-meter';
import { imageBatchLimit, aria2Connections, loadSettings, type Settings } from '../core/settings';
import { createGmPost } from '../channel/aria2-rpc';
import { type ClaimFile, backfillFromFinished, claimTasks, pickFileIdByUrl, summarizeSkipReasons } from '../channel/aria2-claim';
import { createSender, type Aria2SenderLike } from '../channel/aria2-send';
import { type Aria2Task, getGlobalStat, listActive, listStopped, listStoppedRange, ping } from '../channel/aria2-tasks';
import { type DownloadPlan, type DownloadResult, downloadWithRetry } from '../channel/browser';
import { downloadWithoutArchive } from '../channel/fallback';
import { downloadViaGm, hasGmDownloadApi, probeFileName } from '../channel/gm-download';
import { clearRootHandle, hasRootPermission, loadRootHandle, requestRootPermission, saveRootHandle } from '../channel/handle-store';
import { canPickDirectory, pickerApi } from '../core/safe-window';
// 副作用导入：只写 `import type` 会被编译器擦掉，自定义元素就永远不会注册，
// 于是 createElement 拿到的是 HTMLUnknownElement，调它的方法直接抛错。
import '../components/panel';
import { type Aria2State, type FileRowElement } from '../components/file-row';
import { type PanelElement, type ToolAction } from '../components/panel';
import { isModDetailPage, parsePageContext, type PageContext } from './context';
import { DownloadUrlError, resolveDownloadUrl } from './download-url';
import { type GqlTransport, type ModFileEntry, createGqlTransport, fetchDetailFiles, fetchModFiles } from './gql';
import { collectImageUrls, imageFileName } from './images';
import { matchDownloadedByName, readDownloadedFileNames } from './downloaded-mark';
import { pickViewer } from './viewer';

/**
 * 详情页装配：把「文件列表 / 工具条 → 面板 → 下载通道」接起来。
 *
 * 这一层是唯一知道「业务怎么串」的地方：组件只管显示、通道只管搬运、
 * 接口只管取数，串法与状态机都在这里，便于单独替换其中任何一块。
 */

export interface DetailDeps {
  gqlTransport?: GqlTransport;
  fetchImpl?: typeof fetch;
  /** 选目录：默认弹系统的目录选择器；测试可注入假的句柄 */
  pickDirectory?: () => Promise<FileSystemDirectoryHandle>;
  /** 下载实现：默认走浏览器通道；测试可注入桩 */
  downloadFile?: (
    directory: FileSystemDirectoryHandle,
    plan: DownloadPlan,
    hooks: { onProgress?: (done: number, total: number) => void },
  ) => Promise<DownloadResult>;
  /** aria2 发送器：默认按设置创建；测试可注入假实现 */
  aria2Sender?: Aria2SenderLike | null;
  /** 设置快照：默认从存储读；测试直接给，省去准备 GM 存储 */
  settings?: Settings;
  /** aria2 是否已连上：给了就跳过真实探测（测试用） */
  aria2Ready?: boolean;
  /** aria2 连通性探测：默认走真实 RPC；测试可注入以控制时序 */
  probeAria2?: () => Promise<boolean>;
  /** 取 aria2 当前活动任务：默认走真实 RPC；测试可注入 */
  listActiveTasks?: () => Promise<Aria2Task[]>;
  /** 取 aria2 已完成任务（最近一批）：默认走真实 RPC；测试可注入 */
  listStoppedTasks?: () => Promise<Aria2Task[]>;
  href?: string;
}

export interface DetailController {
  reload: () => Promise<void>;
  files: () => ModFileEntry[];
  /** 统计快照：目前不上 UI，留给以后的筛选/角标接线 */
  stats: () => DetailStats;
  /** 手动全量回填（设置面板的按钮会调它） */
  backfill: () => Promise<void>;
  panel: PanelElement;
}

/** 文件列表的统计信息 */
export interface DetailStats {
  total: number;
  downloaded: number;
  /** 站点自己记的「你下载过这个 mod」 */
  viewerDownloaded: boolean;
  modName: string;
}

/**
 * 落盘文件名。
 *
 * 优先用 CDN 直链末段——那里是站点自己生成的真名（形如
 * `标题-<modId>-<fileId>-<版本>-<时间戳>.zip`），带正确扩展名。
 * 接口返回的 `file.name` 只是显示标题，常不带扩展名，直接当文件名会落出一个
 * 双击打不开的无后缀文件（实测踩过）。
 */
export function buildFileName(file: ModFileEntry, resolvedUrl: string): string {
  const fromUrl = fileNameFromUrl(resolvedUrl);
  if (/\.[A-Za-z0-9]{1,8}$/.test(fromUrl)) return sanitizeFileName(fromUrl, `file-${file.fileId}.zip`);

  // 直链末段也没有扩展名（少见）：用标题接上从直链借来的扩展名
  const base = sanitizeFileName(file.name, `file-${file.fileId}`);
  const extension = extensionOf(fromUrl) || extensionOf(file.uri) || '.zip';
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
 * 回填时扫多少条已完成记录。
 *
 * 100 条实测约 170KB / 3ms，足够覆盖「关页面期间下完」的常见情况；
 * 再多就要考虑分页，收益不大。
 */
const FINISHED_LOOKBACK = 100;

/**
 * 手动回填时扫多少条。
 *
 * 比自动回填大一个数量级：自动是刷新时顺手做，手动是用户主动补救
 * 「很久以前下完、但记录丢了」的情况。1000 与 aria2 默认 --max-download-result 对齐。
 */
const BACKFILL_LOOKBACK = 1000;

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

export async function mountDetailPanel(
  container: HTMLElement,
  deps: DetailDeps = {},
): Promise<DetailController | null> {
  const parsed = parsePageContext(deps.href ?? location.href);
  if (!isModDetailPage(parsed)) return null;
  // 单独赋给带类型的常量：内层闭包里 TS 不会沿用外层的空值收窄
  const context: PageContext = parsed;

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

  let currentFiles: ModFileEntry[] = [];
  let gameId = '';
  let folderPrefix = '';
  let pictureUrl = '';
  let viewerDownloaded = false;
  /** mod 标题：顶部那行要显示它（与站点一致），而不是统计文本 */
  let modName = '';
  /** 统计信息：先算着不上 UI，留给以后的筛选/角标接线 */
  let stats: DetailStats = { total: 0, downloaded: 0, viewerDownloaded: false, modName: '' };
  /** 站点在文件页上标的「已下载」文件名（已归一化），与本地记录互补 */
  let pageDownloaded = new Set<string>();

  /** 当前页面打开期间已确认可写的目录 */
  let activeDirectory: FileSystemDirectoryHandle | null = null;

  /**
   * 落盘文件名缓存（fileId → 名字）。
   *
   * 浏览器通道与 aria2 是两条独立入口，若各算一次名字，同一文件可能因为
   * 直链签名不同而得到两个名字；先下后发就会在磁盘上留下两份。
   * 名字只在这里算一次，其余地方都取缓存。
   */
  const fileNameCache = new Map<string, string>();

  function fileNameFor(file: ModFileEntry, resolvedUrl: string): string {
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
  // 名字与身份一起取：身份决定徽章配色，分开取容易漏掉其中一个
  const viewer = pickViewer();
  panel.setAccount(viewer.name, viewer.role);

  const settings = deps.settings ?? loadSettings();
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
    // 已完成的任务不在活动列表里，得单独扫一遍补记
    void backfillFinishedTasks();
  }

  if (deps.aria2Ready !== undefined) {
    // 测试或其他调用方已经知道连通性时，没必要再发一次真实请求
    aria2State = deps.aria2Ready ? 'ready' : 'offline';
    aria2Connected = deps.aria2Ready;
    panel.setAria2Ready(deps.aria2Ready);
    maybeClaimActiveTasks();
  } else if (settings.aria2Url) {
    const probe = deps.probeAria2 ?? (() => probeAria2(settings.aria2Url, settings.aria2Token));
    void probe().then((reachable) => {
      aria2State = reachable ? 'ready' : 'offline';
      aria2Connected = reachable;
      panel.setAria2Ready(reachable);
      // 探测结果回来再刷一遍行状态：首屏可能已经画好了
      if (currentFiles.length) renderRows(currentFiles);
      if (!reachable) {
        panel.setStatus('aria2 连不上：请检查设置里的地址与 token', 'error');
        return;
      }
      maybeClaimActiveTasks();
    });
  }

  function syncAuthState(): void {
    panel.setAuthState({
      channel: archiveChannel,
      authorized: Boolean(activeDirectory),
      expired: rootExpired,
      folder: folderPrefix,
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

  function renderRows(files: ModFileEntry[]): void {
    const done = loadDownloaded();
    panel.setFiles(
      files.map((file) => ({
        fileId: file.fileId,
        name: file.name || `文件 ${file.fileId}`,
        version: file.version,
        sizeLabel: file.sizeInBytes ? formatBytes(file.sizeInBytes) : '',
        category: file.category,
        // 本地记录 + 站点自己的「已下载」标记：换设备或清过存储时本地是空的，
        // 站点标记能把「这台机器没下过、但你其实下过」的情况补上
        downloaded: Boolean(done[file.fileId]) || matchDownloadedByName(file.name, pageDownloaded),
        aria2State,
      })),
    );
    const doneCount = files.filter(
      (file) => done[file.fileId] || matchDownloadedByName(file.name, pageDownloaded),
    ).length;
    // 统计先算好留着：顶部要显示 mod 标题（与站点一致），这些数字暂时不上 UI，
    // 以后做筛选/角标时直接接 stats() 就行，不用再翻一遍列表
    stats = { total: files.length, downloaded: doneCount, viewerDownloaded, modName };
    panel.setSummary(modName || `${files.length} 个文件`);
  }

  async function reload(): Promise<void> {
    panel.setStatus('正在读取文件列表…');
    try {
      const detail = await fetchDetailFiles(transport, context.domain, context.modId);
      currentFiles = detail.files;
      gameId = detail.gameId;
      pictureUrl = detail.pictureUrl;
      viewerDownloaded = detail.viewerDownloaded;
      modName = detail.modName || `Mod ${context.modId}`;
      // 站点的逐文件「已下载」标记：每次重读，切页/刷新后站点会重画这段 DOM
      pageDownloaded = readDownloadedFileNames();
      // 归档目录：游戏名/Mod名；接口没给名字时退回 modId，至少不会把文件扔在根目录
      folderPrefix = archiveFolderPath(detail.gameName, detail.modName || `Mod ${context.modId}`);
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

    panel.setStatus('归档目录权限已失效，请点工具条的「选目录」重新授权', 'error');
    return { channel: 'none', directory: null };
  }

  /** 同文件连点保护：重复触发会反复要直链，白耗站点配额并可能触发限流 */
  const REPEAT_GUARD_MS = 30_000;
  const recentDownloads = new Map<string, number>();

  function isTooSoon(fileId: string): boolean {
    const last = recentDownloads.get(fileId);
    return last !== undefined && Date.now() - last < REPEAT_GUARD_MS;
  }

  async function startDownload(file: ModFileEntry, row: FileRowElement | undefined): Promise<void> {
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
        { domain: context.domain, modId: context.modId, fileId: file.fileId, gameId },
      );
      const fileName = fileNameFor(file, url);

      if (target.channel === 'fsa' && target.directory) {
        panel.setStatus('正在下载…');
        const result = await downloadFile(
          target.directory,
          {
            url,
            directoryPath: folderPrefix,
            fileName,
            // 不传总大小的话通道只能「一次 GET 到底」：分段、续传、进度全部失效
            totalBytes: file.sizeInBytes || undefined,
          },
          {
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
        // 能走到这里说明通道已确认写满：0 字节与残缺都会在通道内抛错
        markDownloaded(file.fileId);
        row?.setAttribute('state', 'done');
        untrackTask(file.fileId);
        renderRows(currentFiles);
        panel.setStatus(`已保存：${folderPrefix}/${result.fileName}`, 'ok');
        return;
      }

      if (target.channel === 'gm') {
        // GM_download 是 URL 直传、下载完不能改名，落盘前先探一次真实文件名
        const probedName = await probeFileName(url, fileName, deps.fetchImpl);
        await downloadViaGm(url, `${folderPrefix}/${probedName}`);
        markDownloaded(file.fileId);
        row?.setAttribute('state', 'done');
        untrackTask(file.fileId);
        renderRows(currentFiles);
        panel.setStatus(`已交给浏览器下载：${folderPrefix}/${probedName}`, 'ok');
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
      recentDownloads.delete(file.fileId);
      untrackTask(file.fileId);
      row?.setAttribute('state', 'error');
      panel.setStatus(describeError(error), 'error');
    }
  }

  /**
   * aria2 任务的统一更新入口。
   *
   * 发送后订阅与刷新后认领都走这里：进度回显与收尾只有一份实现，
   * 否则两条路径各写一遍必然漏掉其中一半动作。
   */
  function onAria2Update(file: ModFileEntry, row: FileRowElement | undefined, task: Aria2Task): void {
    if (task.status === 'complete') {
      finishAria2(file, row, { ok: true, message: `aria2 已完成：${file.name}` });
      return;
    }
    if (task.status === 'error' || task.status === 'removed') {
      finishAria2(file, row, { ok: false, message: `aria2 中断：${task.errorMessage || task.status}` });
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
    file: ModFileEntry,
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
  async function startAria2Task(file: ModFileEntry, row: FileRowElement | undefined): Promise<void> {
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
        { domain: context.domain, modId: context.modId, fileId: file.fileId, gameId },
      );
      const fileName = fileNameFor(file, url);
      // aria2 的 dir 必须是绝对路径；没配就交给它自己的 --dir，别传相对路径
      const root = settings.archiveRoot.trim().replace(/\/+$/, '');
      const dir = root ? `${root}/${folderPrefix}` : undefined;

      const gid = await aria2Sender.send({ url, dir, out: fileName });
      const handle = aria2Sender.watch(gid, (task: Aria2Task) => onAria2Update(file, row, task));
      aria2Tasks.set(file.fileId, { gid, stop: handle.stop });
      panel.setStatus(`已交给 aria2（gid ${gid}）`, 'ok');
    } catch (error) {
      finishAria2(file, row, { ok: false, message: describeError(error) });
    }
  }

  /** 图片批量：逐张下载到 mod 目录下的 images/，一张一张汇报进度 */
  async function downloadImages(): Promise<void> {
    if (archiveChannel !== 'fsa') {
      // 降级通道逐张投递会被浏览器的并发上限拦住，几百张图会排成一条长队，
      // 所以在没有目录能力的环境先不做，明确说明而不是假装支持
      panel.setStatus('当前环境不支持归档目录，图片批量暂不可用', 'error');
      return;
    }
    const urls = collectImageUrls({ pictureUrl, limit: imageBatchLimit() });
    if (!urls.length) {
      panel.setStatus('这个 mod 没找到可下载的图片', 'error');
      return;
    }
    const root = await ensureRoot();
    if (!root.handle) {
      panel.setStatus(
        root.reason === 'never'
          ? '批量存图前需要先选一次归档目录（点工具条的「选目录」）'
          : '归档目录权限已失效，请点「选目录」重新授权',
        'error',
      );
      return;
    }
    const directory = root.handle;

    // 图片是否单独放 images/ 由设置决定：关掉就与 mod 文件同目录
    const imagesFolder = settings.imageFolder ? `${folderPrefix}/images` : folderPrefix;
    let saved = 0;
    for (let index = 0; index < urls.length; index += 1) {
      panel.setStatus(`下载图片 ${index + 1}/${urls.length}…`);
      try {
        await downloadFile(
          directory,
          { url: urls[index], directoryPath: imagesFolder, fileName: imageFileName(urls[index], index) },
          {},
        );
        saved += 1;
      } catch (error) {
        panel.setStatus(`第 ${index + 1} 张失败：${describeError(error)}`, 'error');
      }
    }
    panel.setStatus(saved ? `图片已存 ${saved}/${urls.length} 张 → ${imagesFolder}` : '图片下载失败', saved ? 'ok' : 'error');
  }

  /**
   * 图片 → aria2：分批投递，批间更新「已发 M/N」。
   *
   * 分批不是可选项：一次把几十张塞进队列，aria2 的待下载列表与进度回显会一起被压垮，
   * 出错时也分不清是哪一张。批与批之间让出一拍，队列才跟得上。
   */
  async function sendImagesToAria2(): Promise<void> {
    if (!aria2Sender) {
      panel.setStatus('先在设置里填 aria2 地址', 'error');
      return;
    }
    if (aria2State !== 'ready') {
      panel.setStatus('aria2 连不上：请检查设置里的地址与 token', 'error');
      return;
    }
    const urls = collectImageUrls({ pictureUrl, limit: imageBatchLimit() });
    if (!urls.length) {
      panel.setStatus('这个 mod 没找到可下载的图片', 'error');
      return;
    }

    // 图片统一进 images 子目录，与浏览器通道的落点保持一致
    const root = settings.archiveRoot.trim().replace(/\/+$/, '');
    const imageSubfolder = settings.imageFolder ? `${folderPrefix}/images` : folderPrefix;
    const dir = root ? `${root}/${imageSubfolder}` : undefined;

    const batches = splitIntoBatches(urls, imageBatchLimit());
    let sent = 0;
    for (let index = 0; index < batches.length; index += 1) {
      panel.setStatus(`发送图片 ${sent}/${urls.length}…`);
      for (const url of batches[index]) {
        try {
          await aria2Sender.send({ url, dir, out: imageFileName(url, sent) });
          // 发送成功才计数：失败的那张下次还能重投
          sent += 1;
        } catch (error) {
          panel.setStatus(`第 ${sent + 1} 张发送失败：${describeError(error)}`, 'error');
        }
      }
      if (index < batches.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
    }

    panel.setStatus(
      `已交给 aria2 ${sent}/${urls.length} 张图片${dir ? `（${dir}）` : ''}`,
      sent === urls.length ? 'ok' : 'error',
    );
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
      tasks = deps.listActiveTasks
        ? await deps.listActiveTasks()
        : await listActive(createGmPost(), { url: settings.aria2Url, token: settings.aria2Token });
    } catch {
      // 认领是锦上添花：连不上不该影响文件列表显示
      return;
    }

    const { claimed, skipped } = claimTasks({ tasks, files: currentFiles, modId: context.modId });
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
   * 补记「已完成」的任务。
   *
   * 活动任务认领不到已完成的：任务一结束就离开活动列表。
   * 所以「关页面期间下完了」只能靠扫最近一批已完成记录补回来。
   */
  async function backfillFinishedTasks(): Promise<void> {
    if (!aria2Sender || !settings.aria2Url || aria2State !== 'ready' || !currentFiles.length) return;

    let stopped: Aria2Task[] = [];
    try {
      stopped = deps.listStoppedTasks
        ? await deps.listStoppedTasks()
        : await listStopped(
            createGmPost(),
            { url: settings.aria2Url, token: settings.aria2Token },
            FINISHED_LOOKBACK,
          );
    } catch {
      return;
    }

    const done = loadDownloaded();
    const result = backfillFromFinished({
      tasks: stopped,
      files: currentFiles,
      modId: context.modId,
      isDownloaded: (fileId) => Boolean(done[fileId]),
    });

    for (const fileId of result.marked) {
      markDownloaded(fileId);
      panel.rowOf(fileId)?.setAttribute('state', 'done');
    }
    if (result.marked.length) {
      renderRows(currentFiles);
      panel.setStatus(`已补记 ${result.marked.length} 个 aria2 完成的文件`, 'ok');
    }
    if (result.skipped.length) {
      console.debug('[aria2] 回填跳过：', summarizeSkipReasons(result.skipped));
    }
  }

  /**
   * 手动全量回填：把 aria2 历史里「已完成但本地没记录」的文件补回来。
   *
   * 与自动回填共用同一套匹配规则，区别只在范围：
   *   - 自动：刷新时顺手扫最近 100 条，只处理当前 mod；
   *   - 手动：用户主动触发，扫最近 1000 条，**跨 mod** 补历史。
   *
   * 起点必须倒推：tellStopped 的 offset 从最早那条数起，直接取 0..1000 拿到的是最老的一批，
   * 恰好丢掉用户最想补的最新记录。
   */
  async function backfillAll(): Promise<void> {
    if (!aria2Sender || !settings.aria2Url) {
      panel.setStatus('先在设置里填 aria2 地址', 'error');
      return;
    }
    if (aria2State !== 'ready') {
      panel.setStatus('aria2 连不上：请检查设置里的地址与 token', 'error');
      return;
    }

    const post = createGmPost();
    const config = { url: settings.aria2Url, token: settings.aria2Token };
    panel.setStatus('正在读取 aria2 已完成记录…');

    let start = 0;
    try {
      const stat = await getGlobalStat(post, config);
      start = Math.max(0, stat.numStopped - BACKFILL_LOOKBACK);
    } catch {
      // 拿不到总数就从头取：最多漏掉最新那批，不比原来更差
    }

    let tasks: Aria2Task[] = [];
    try {
      tasks = await listStoppedRange(post, config, start, BACKFILL_LOOKBACK);
    } catch (error) {
      panel.setStatus(`回填失败：${describeError(error)}`, 'error');
      return;
    }

    // 同一 URL 在 uris 里会重复多份（aria2 为每个连接记一条），按 URL 去重
    const urls: string[] = [];
    for (const task of tasks) {
      if (task.status !== 'complete') continue;
      for (const file of task.files) {
        if (file.uri && !urls.includes(file.uri)) urls.push(file.uri);
      }
    }
    if (!urls.length) {
      panel.setStatus('aria2 里没有已完成任务', 'error');
      return;
    }

    // 同一个 mod 只查一次文件列表；失败也缓存，
    // 免得同 mod 的后续文件反复重试同一个坏请求
    const fileCache = new Map<string, ClaimFile[] | null>();
    const done = loadDownloaded();
    const seen = new Set<string>();
    const marked: string[] = [];
    const already: string[] = [];
    let skipped = 0;
    let failed = 0;

    for (let index = 0; index < urls.length; index += 1) {
      if (index % 5 === 0) panel.setStatus(`回填 ${index + 1}/${urls.length}…`);

      const parsed = parseNexusCdnUrl(urls[index]);
      if (!parsed) {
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
    panel.setStatus(
      `回填完成：新增 ${marked.length}、已存在 ${already.length}、跳过 ${skipped}、失败 ${failed}`,
      'ok',
    );
  }

  async function handleTool(tool: ToolAction | 'settings'): Promise<void> {
    switch (tool) {
      case 'refresh':
        await reload();
        return;
      case 'images':
        await downloadImages();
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
      case 'images-aria2':
        await sendImagesToAria2();
        return;
      default:
        // settings 交给外层（入口层才知道设置面板放在哪）
        return;
    }
  }

  panel.addEventListener(EVENTS.download, (event) => {
    const detail = (event as CustomEvent<{ fileId: string; channel: 'browser' | 'aria2' }>).detail;
    const file = currentFiles.find((entry) => entry.fileId === detail?.fileId);
    if (!file) return;
    const row = panel.rowOf(file.fileId);
    if (detail.channel === 'aria2') {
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
  // 认领由 reload 与 aria2 探测两侧共同触发（见 maybeClaimActiveTasks），这里不再单独调用
  syncAuthState();
  return {
    reload,
    files: () => currentFiles,
    stats: () => stats,
    backfill: () => backfillAll(),
    panel,
  };
}
