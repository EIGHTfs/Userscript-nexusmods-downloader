import { archiveFolderPath } from '../core/archive';
import { tag, scopedId } from '../core/brand';
import { loadDownloaded, markDownloaded } from '../core/downloaded';
import { sanitizeFileName } from '../core/filename';
import { formatBytes, percentOf } from '../core/format';
import { loadSettings } from '../core/settings';
import { createGmPost } from '../channel/aria2-rpc';
import { ping } from '../channel/aria2-tasks';
import { type DownloadPlan, type DownloadResult, downloadToFolder } from '../channel/browser';
// 副作用导入：只写 `import type` 会被编译器擦掉，自定义元素就永远不会注册，
// 于是 createElement 拿到的是 HTMLUnknownElement，调它的方法直接抛错。
import '../components/panel';
import { type Aria2State, type FileRowElement } from '../components/file-row';
import { type PanelElement } from '../components/panel';
import { isModDetailPage, parsePageContext, type PageContext } from './context';
import { DownloadUrlError, resolveDownloadUrl } from './download-url';
import { type GqlTransport, type ModFileEntry, createGqlTransport, fetchDetailFiles } from './gql';

/**
 * 详情页装配：把「文件列表 → 面板 → 下载通道」接起来。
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
  downloadFile?: (directory: FileSystemDirectoryHandle, plan: DownloadPlan, hooks: {
    onProgress?: (done: number, total: number) => void;
  }) => Promise<DownloadResult>;
  href?: string;
}

export interface DetailController {
  reload: () => Promise<void>;
  files: () => ModFileEntry[];
  panel: PanelElement;
}

/** 目录句柄只在本次会话内有效：FSA 句柄不能序列化进存储，刷新后需要重新授权 */
let cachedDirectory: FileSystemDirectoryHandle | null = null;

/**
 * 页面真实的 window。
 *
 * 油猴在 @grant 非 none 时把脚本跑在隔离环境里，那里的 window 是个代理对象，
 * File System Access 这类页面级 API 拿不到（表现为调用 undefined 或静默失败）。
 * unsafeWindow 才是页面自己的 window，FSA 操作必须从它取。
 */
function realWindow(): Window & typeof globalThis {
  if (typeof unsafeWindow !== 'undefined' && unsafeWindow) {
    return unsafeWindow as unknown as Window & typeof globalThis;
  }
  return window;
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
  const downloadFile = deps.downloadFile ?? downloadToFolder;
  const pickDirectory =
    deps.pickDirectory ??
    // 必须从页面真实 window 取：沙箱里的 window 上拿不到 FSA（旧实现踩过这个坑）
    (() => realWindow().showDirectoryPicker({ id: scopedId('archive'), mode: 'readwrite' }));

  const panel = document.createElement(tag('panel')) as PanelElement;
  container.append(panel);
  panel.setSummary('正在读取文件列表…');

  let currentFiles: ModFileEntry[] = [];
  let gameId = '';
  let folderPrefix = '';

  const settings = loadSettings();
  // 没配 aria2 → 不显示按钮；配了但还没探测完 → 先置灰，避免用户点了才报错
  let aria2State: Aria2State = settings.aria2Url ? 'offline' : 'hidden';

  if (settings.aria2Url) {
    void probeAria2(settings.aria2Url, settings.aria2Token).then((reachable) => {
      aria2State = reachable ? 'ready' : 'offline';
      // 探测结果回来再刷一遍行状态：首屏可能已经画好了
      if (currentFiles.length) renderRows(currentFiles);
      if (!reachable) panel.setStatus('aria2 连不上：请检查设置里的地址与 token', 'error');
    });
  }

  function renderRows(files: ModFileEntry[]): void {
    const done = loadDownloaded();
    panel.setFiles(
      files.map((file) => ({
        fileId: file.fileId,
        name: file.name || `文件 ${file.fileId}`,
        version: file.version,
        sizeLabel: file.sizeInBytes ? formatBytes(file.sizeInBytes) : '',
        downloaded: Boolean(done[file.fileId]),
        aria2State,
      })),
    );
    const doneCount = files.filter((file) => done[file.fileId]).length;
    panel.setSummary(`${files.length} 个文件${doneCount ? `（已下载 ${doneCount} 个）` : ''}`);
  }

  async function reload(): Promise<void> {
    panel.setStatus('正在读取文件列表…');
    try {
      const detail = await fetchDetailFiles(transport, context.domain, context.modId);
      currentFiles = detail.files;
      gameId = detail.gameId;
      // 归档目录：游戏名/Mod名；接口没给名字时退回 modId，至少不会把文件扔在根目录
      folderPrefix = archiveFolderPath(
        detail.gameName,
        detail.modName || `Mod ${context.modId}`,
      );
      renderRows(currentFiles);
      panel.setStatus('');
    } catch (error) {
      panel.setSummary('读取失败');
      panel.setStatus(describeError(error), 'error');
    }
  }

  async function startDownload(file: ModFileEntry, row: FileRowElement | undefined): Promise<void> {
    row?.setAttribute('state', 'downloading');
    row?.setProgress(0, '准备中…');
    panel.setStatus('正在获取下载地址…');

    try {
      if (!cachedDirectory) {
        panel.setStatus('请选择归档目录（只需授权一次，刷新后需重新选择）');
        cachedDirectory = await pickDirectory();
      }

      const url = await resolveDownloadUrl(
        { fetchImpl: deps.fetchImpl },
        { domain: context.domain, modId: context.modId, fileId: file.fileId, gameId },
      );

      const fileName = sanitizeFileName(file.name, `file-${file.fileId}.bin`);
      panel.setStatus('正在下载…');
      const result = await downloadFile(cachedDirectory, {
        url,
        directoryPath: folderPrefix,
        fileName,
      }, {
        onProgress: (done, total) => {
          const percent = percentOf(done, total);
          row?.setProgress(percent, `${formatBytes(done)} / ${formatBytes(total)} · ${percent}%`);
          panel.setStatus(`下载中 ${percent}%（${formatBytes(done)}）`);
        },
      });

      markDownloaded(file.fileId);
      row?.setAttribute('state', 'done');
      renderRows(currentFiles);
      panel.setStatus(`已保存：${folderPrefix}/${result.fileName}`, 'ok');
    } catch (error) {
      // 用户主动取消目录选择不算失败，别把取消当错误糊在界面上
      const name = (error as Error | null)?.name;
      if (name === 'AbortError') {
        row?.setAttribute('state', 'idle');
        panel.setStatus('已取消');
        return;
      }
      row?.setAttribute('state', 'error');
      panel.setStatus(describeError(error), 'error');
    }
  }

  panel.addEventListener('download', (event) => {
    const detail = (event as CustomEvent<{ fileId: string; channel: 'browser' | 'aria2' }>).detail;
    const file = currentFiles.find((entry) => entry.fileId === detail?.fileId);
    if (!file) return;
    const row = panel.rowOf(file.fileId);
    if (detail.channel === 'aria2') {
      // aria2 通道的编排在下一批接进来；这一版先明确告知，不假装成功
      panel.setStatus('aria2 通道尚未接好（当前版本请用「一键下载」）', 'error');
      return;
    }
    void startDownload(file, row);
  });

  await reload();
  return { reload, files: () => currentFiles, panel };
}
