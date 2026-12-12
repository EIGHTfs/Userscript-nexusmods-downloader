/**
 * 合集页装配：读清单、显示、逐个下载。
 *
 * 数据只走接口，不解析页面那张表：表里每行只有 mod 名字与作者，
 * 连 modId 都没有（展开是客户端点击后才有的行为），拿不到下载所需的标识。
 *
 * 归档结构比零散下载多一层合集名：`<归档根>/<游戏>/<合集名 r编号>/<Mod 名>/<文件名>`。
 *
 * 通道按 aria2 优先、没配就退浏览器直写；两条通道的落盘位置一致，
 * 换通道不需要用户改目录结构。
 */

import { collectionFolderPath } from '../core/archive';
import { eventName, scopedId, tag } from '../core/brand';
import { formatBytes, percentOf } from '../core/format';
import { pickerApi } from '../core/safe-window';
import { aria2Connections, loadSettings } from '../core/settings';
import { fileNameFromUrl, normalizeFileName } from '../core/url';
import { createGmPost } from '../channel/aria2-rpc';
import { type Aria2SenderLike, createSender } from '../channel/aria2-send';
import type { Aria2Task } from '../channel/aria2-tasks';
import { downloadWithRetry } from '../channel/browser';
import { hasRootPermission, loadRootHandle, requestRootPermission, saveRootHandle } from '../channel/handle-store';
import { PanelElement, type PanelDownloadDetail, type PanelFile } from '../components/panel';
import type { FileRowElement } from '../components/file-row';
import { type PageContext, parsePageContext } from './context';
import { resolveDownloadUrl } from './download-url';
import { type CollectionDetail, type CollectionFile, type GqlTransport, createGqlTransport, fetchCollection } from './gql';
import { pickViewer } from './viewer';

/**
 * 两次「换直链」之间的间隔。
 *
 * 每个文件都要单独调一次 GenerateDownloadUrl，整份合集就是几十上百次同一个接口；
 * 这个接口按账号限速，阈值未知，只能先保守留间隔，失败再退避。
 */
const SEND_GAP_MS = 300;

export interface CollectionController {
  reload(): Promise<void>;
  /** 换路由时调用：停止后续排队，摘掉面板 */
  stop(): void;
}

export interface CollectionDeps {
  href?: string;
  gqlTransport?: GqlTransport;
  fetchImpl?: typeof fetch;
  downloadFile?: typeof downloadWithRetry;
  /** 测试直接给句柄，跳过 IndexedDB 与权限弹窗 */
  rootHandle?: FileSystemDirectoryHandle | null;
  /** 测试注入 aria2 发送器；不给就按设置里的 RPC 地址决定有无 */
  sender?: Aria2SenderLike | null;
}

function messageOf(error: unknown): string {
  return (error as Error | null)?.message ?? String(error);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/** 合集里的一行：标题用 mod 名，副文本用合集指定的那个文件名（它常被当版本看，但不是版本号） */
function toPanelFile(file: CollectionFile): PanelFile {
  return {
    fileId: file.fileId,
    name: file.modName,
    note: file.fileName || undefined,
    sizeLabel: file.sizeInBytes ? formatBytes(file.sizeInBytes) : undefined,
    category: file.optional ? 'OPTIONAL' : 'MAIN',
  };
}

export async function mountCollectionPanel(
  container: HTMLElement,
  deps: CollectionDeps = {},
): Promise<CollectionController | null> {
  const parsed = parsePageContext(deps.href ?? location.href);
  if (!parsed || parsed.mode !== 'collection') return null;
  // 单独赋给带类型的常量：内层闭包里 TS 不会沿用外层的空值收窄
  const context: PageContext = parsed;

  const panel = document.createElement(tag('panel')) as PanelElement;
  if (!(panel instanceof PanelElement)) {
    // 组件没用值导入就会在这里现形：元素退化成 HTMLUnknownElement，面板静默空白
    throw new Error('panel 未注册');
  }
  container.append(panel);

  const transport = deps.gqlTransport ?? createGqlTransport({ fetchImpl: deps.fetchImpl });
  const downloadFile = deps.downloadFile ?? downloadWithRetry;
  const settings = loadSettings();
  const sender: Aria2SenderLike | null =
    deps.sender !== undefined
      ? deps.sender
      : settings.aria2Url.trim()
        ? createSender(
            createGmPost(),
            { url: settings.aria2Url, token: settings.aria2Token },
            { connections: aria2Connections() },
          )
        : null;

  let detail: CollectionDetail | null = null;
  let rootHandle: FileSystemDirectoryHandle | null = deps.rootHandle ?? null;
  let stopped = false;
  let downloadAllRunning = false;
  /** 串行排队：浏览器通道同时开多个写盘会把页面拖住，进度也说不清是哪个文件的 */
  let queue: Promise<void> = Promise.resolve();

  panel.setSummary('合集');
  panel.setStatus('正在读取合集清单…');
  // 账号与身份从页面 DOM 解析，与页面类型无关：合集页一样要能看出当前是谁在登录
  const viewer = pickViewer();
  panel.setAccount(viewer.name, viewer.role);
  panel.setAuthState({ channel: 'fsa' });

  /** 合集页也要能当场指定归档目录，否则用户得先跑去某个 mod 详情页点一次 */
  async function pickArchiveRoot(): Promise<void> {
    const picker = pickerApi();
    if (!picker) {
      panel.setStatus('当前环境不提供目录选择器，浏览器通道需要归档目录', 'error');
      return;
    }
    try {
      const handle = await picker({ id: scopedId('archive'), mode: 'readwrite' });
      if (!handle) return;
      rootHandle = handle;
      await saveRootHandle(handle);
      await refreshAuth();
      panel.setStatus(`归档目录：${handle.name}`, 'ok');
    } catch (error) {
      panel.setStatus(`选择目录失败：${messageOf(error)}`, 'error');
    }
  }

  async function refreshAuth(): Promise<void> {
    if (!rootHandle) rootHandle = await loadRootHandle().catch(() => null);
    if (!rootHandle) {
      panel.setAuthState({ channel: 'fsa' });
      return;
    }
    const permitted = await hasRootPermission(rootHandle).catch(() => false);
    panel.setAuthState({
      authorized: permitted,
      expired: !permitted,
      channel: 'fsa',
      folder: rootHandle.name,
    });
  }

  async function reload(): Promise<void> {
    panel.setStatus('正在读取合集清单…');
    let loaded: CollectionDetail;
    try {
      loaded = await fetchCollection(transport, context.collectionSlug, context.domain);
    } catch (error) {
      panel.setStatus(`读取合集失败：${messageOf(error)}`, 'error');
      return;
    }
    if (stopped) return;
    detail = loaded;
    panel.setSummary(`${loaded.collectionName} r${loaded.revisionNumber}`);
    // 先把总量摆出来：合集动辄几十 GB，点下载之前用户有权知道要下多少
    panel.setStatus(`共 ${loaded.modCount} 个 mod · 合计 ${formatBytes(loaded.totalSize)}`);
    panel.setFiles(loaded.files.map(toPanelFile));
    panel.setDownloadAll(`全部下载 ${loaded.files.length}`);
    await refreshAuth();
  }

  /** 浏览器通道：写进已授权的归档目录 */
  async function downloadToFs(file: CollectionFile, row: FileRowElement | undefined): Promise<void> {
    if (!detail) return;
    if (!rootHandle) {
      panel.setStatus('还没有归档目录：请先在任意 mod 详情页选一次目录', 'error');
      return;
    }
    const permitted =
      (await hasRootPermission(rootHandle).catch(() => false)) ||
      (await requestRootPermission(rootHandle).catch(() => false));
    if (!permitted) {
      panel.setStatus('归档目录没有写入权限，请重新授权', 'error');
      return;
    }
    // 权限是点下载时才重新要到的，徽章还停在「需重新授权」会与正在下载的事实冲突
    await refreshAuth();

    row?.setAttribute('state', 'downloading');
    row?.setProgress(0, '正在获取下载地址…');
    panel.setStatus('正在获取下载地址…');

    try {
      const url = await resolveDownloadUrl(
        { fetchImpl: deps.fetchImpl },
        { domain: context.domain, modId: file.modId, fileId: file.fileId, gameId: detail.gameId },
      );
      const directoryPath = collectionFolderPath(
        detail.gameName,
        detail.collectionName,
        detail.revisionNumber,
        file.modName,
      );
      const fileName = fileNameFromUrl(url) || normalizeFileName(file.fileName) || 'download.bin';

      panel.setStatus(`正在下载 ${file.modName}…`);
      const result = await downloadFile(
        rootHandle,
        {
          url,
          directoryPath,
          fileName,
          // 不传总大小通道就只能一次 GET 到底：分段、续传、进度全部失效
          totalBytes: file.sizeInBytes || undefined,
        },
        {
          onProgress: (done, total) => {
            const percent = percentOf(done, total);
            row?.setProgress(percent, `${formatBytes(done)} / ${formatBytes(total)} · ${percent}%`);
          },
          onRetry: (attempt, maxAttempts, reason) => {
            panel.setStatus(`第 ${attempt}/${maxAttempts} 次重试（${reason}）`, 'info');
          },
        },
      );

      row?.setAttribute('state', 'done');
      row?.setProgress(100, `${formatBytes(result.bytesWritten)} · 已归档`);
      row?.setInfo({ ...toPanelFile(file), downloaded: true });
      panel.setStatus(`已归档：${directoryPath}/${fileName}`, 'ok');
    } catch (error) {
      row?.setAttribute('state', 'error');
      row?.setProgress(0, '下载失败');
      panel.setStatus(`下载失败：${messageOf(error)}`, 'error');
    }
  }

  /** aria2 通道：换直链后交给 RPC，进度由 watch 回写 */
  async function sendToAria2(file: CollectionFile, row: FileRowElement | undefined): Promise<void> {
    if (!detail || !sender) return;
    row?.setAttribute('state', 'downloading');
    row?.setProgress(0, '正在获取下载地址…');

    try {
      const url = await resolveDownloadUrl(
        { fetchImpl: deps.fetchImpl },
        { domain: context.domain, modId: file.modId, fileId: file.fileId, gameId: detail.gameId },
      );
      // aria2 只认绝对路径：这里拼的是 aria2 那台机器上的归档根，不是浏览器的目录句柄
      const remoteRoot = settings.archiveRoot.trim().replace(/\/+$/, '');
      const folder = collectionFolderPath(
        detail.gameName,
        detail.collectionName,
        detail.revisionNumber,
        file.modName,
      );
      const gid = await sender.send({
        url,
        dir: remoteRoot ? `${remoteRoot}/${folder}` : undefined,
        out: fileNameFromUrl(url) || normalizeFileName(file.fileName) || undefined,
      });

      row?.setProgress(0, '已交给 aria2');
      panel.setStatus(`已交给 aria2（gid ${gid}）`, 'ok');

      sender.watch(gid, (task: Aria2Task) => {
        const done = task.completedLength;
        const total = task.totalLength || file.sizeInBytes || 0;
        if (task.status === 'complete') {
          row?.setAttribute('state', 'done');
          row?.setProgress(100, `${formatBytes(done)} · 已归档`);
          row?.setInfo({ ...toPanelFile(file), downloaded: true });
          return;
        }
        if (task.status === 'error') {
          row?.setAttribute('state', 'error');
          row?.setProgress(0, task.errorMessage || 'aria2 下载失败');
          return;
        }
        const percent = percentOf(done, total);
        row?.setProgress(percent, `${formatBytes(done)} / ${formatBytes(total)} · ${percent}%`);
      });
    } catch (error) {
      row?.setAttribute('state', 'error');
      row?.setProgress(0, '提交失败');
      panel.setStatus(`提交 aria2 失败：${messageOf(error)}`, 'error');
    }
  }

  async function downloadOne(file: CollectionFile, row: FileRowElement | undefined): Promise<void> {
    if (sender) return sendToAria2(file, row);
    return downloadToFs(file, row);
  }

  /** 整批：按清单顺序逐个发起，已完成的跳过，直链之间留间隔 */
  async function downloadAll(): Promise<void> {
    if (!detail || downloadAllRunning) return;
    const files = detail.files;
    downloadAllRunning = true;
    panel.setDownloadAll('下载中…', true);
    let started = 0;

    try {
      for (const file of files) {
        const row = panel.rowOf(file.fileId);
        // 已完成的不再重下一遍：合集重跑是很常见的操作
        if (row?.getAttribute('state') === 'done') continue;
        await downloadOne(file, row);
        started += 1;
        panel.setStatus(`已发起 ${started}/${files.length}：${file.modName}`);
        if (started < files.length) await delay(SEND_GAP_MS);
      }
      panel.setStatus(`已全部交给 ${sender ? 'aria2' : '浏览器通道'}（${started} 个）`, 'ok');
    } finally {
      downloadAllRunning = false;
      panel.setDownloadAll(`全部下载 ${files.length}`);
    }
  }

  panel.addEventListener(eventName('download'), (event) => {
    const payload = (event as CustomEvent<PanelDownloadDetail>).detail;
    const file = detail?.files.find((item) => item.fileId === payload.fileId);
    if (!file) return;
    // 行上的两个按钮就是通道选择：点 aria2 那个就走 aria2，点一键下载就走当前默认通道
    if (payload.channel === 'aria2' && sender) {
      void sendToAria2(file, payload.row);
      return;
    }
    queue = queue.then(() => downloadOne(file, payload.row)).catch(() => undefined);
  });

  panel.addEventListener(eventName('toolbar'), (event) => {
    const tool = (event as CustomEvent<{ tool?: string }>).detail?.tool;
    if (tool === 'refresh') void reload();
    if (tool === 'pair') void pickArchiveRoot();
    if (tool === 'download-all') void downloadAll();
  });

  await reload();
  return {
    reload,
    stop(): void {
      stopped = true;
      panel.remove();
    },
  };
}
