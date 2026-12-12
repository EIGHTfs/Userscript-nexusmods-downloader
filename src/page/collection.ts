/**
 * 合集页装配：读清单、显示、逐个下载。
 *
 * 数据只走接口，不解析页面那张表：表里每行只有 mod 名字与作者，
 * 连 modId 都没有（展开是客户端点击后才有的行为），拿不到下载所需的标识。
 *
 * 归档结构比零散下载多一层合集名：`<归档根>/<游戏>/<合集名 r编号>/<Mod 名>/<文件名>`。
 */

import { collectionFolderPath } from '../core/archive';
import { eventName, scopedId, tag } from '../core/brand';
import { formatBytes, percentOf } from '../core/format';
import { pickerApi } from '../core/safe-window';
import { fileNameFromUrl, normalizeFileName } from '../core/url';
import { downloadWithRetry } from '../channel/browser';
import { hasRootPermission, loadRootHandle, requestRootPermission, saveRootHandle } from '../channel/handle-store';
import { PanelElement, type PanelDownloadDetail, type PanelFile } from '../components/panel';
import type { FileRowElement } from '../components/file-row';
import { type PageContext, parsePageContext } from './context';
import { resolveDownloadUrl } from './download-url';
import { type CollectionDetail, type CollectionFile, type GqlTransport, createGqlTransport, fetchCollection } from './gql';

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
}

function messageOf(error: unknown): string {
  return (error as Error | null)?.message ?? String(error);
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

  let detail: CollectionDetail | null = null;
  let rootHandle: FileSystemDirectoryHandle | null = deps.rootHandle ?? null;
  let stopped = false;
  /** 串行排队：同一条通道同时开多个写盘会把页面拖住，进度也说不清是哪个文件的 */
  let queue: Promise<void> = Promise.resolve();

  panel.setSummary('合集');
  panel.setStatus('正在读取合集清单…');
  panel.setAccountHidden(true);
  panel.setAuthState({ channel: 'fsa' });

  /** 合集页也要能当场指定归档目录，否则用户得先跑去某个 mod 详情页点一次 */
  async function pickArchiveRoot(): Promise<void> {
    const picker = pickerApi();
    if (!picker) {
      panel.setStatus('当前环境不提供目录选择器，合集下载需要归档目录', 'error');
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
    await refreshAuth();
  }

  async function downloadOne(file: CollectionFile, row: FileRowElement | undefined): Promise<void> {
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

  panel.addEventListener(eventName('download'), (event) => {
    const payload = (event as CustomEvent<PanelDownloadDetail>).detail;
    const file = detail?.files.find((item) => item.fileId === payload.fileId);
    if (!file) return;
    if (payload.channel === 'aria2') {
      panel.setStatus('合集下载目前只走浏览器通道，aria2 通道还没接', 'info');
      return;
    }
    queue = queue.then(() => downloadOne(file, payload.row)).catch(() => undefined);
  });

  panel.addEventListener(eventName('toolbar'), (event) => {
    const tool = (event as CustomEvent<{ tool?: string }>).detail?.tool;
    if (tool === 'refresh') void reload();
    if (tool === 'pair') void pickArchiveRoot();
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
