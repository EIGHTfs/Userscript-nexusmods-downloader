/**
 * 详情页装配。
 *
 * 面板、行渲染、下载通道、aria2、总进度、刷新认领这些都已经在 file-panel 里，
 * 这里只负责详情页独有的三件事：
 *   1. 清单从 mod 的文件接口取（`fetchDetailFiles`）
 *   2. 每个文件都属于当前 mod、都落到「游戏/Mod」这一层
 *   3. 图片批量下载（靠页面封面与 mod 的图片清单）
 */

import { splitIntoBatches } from '../core/batch';
import { imageBatchLimit, type Settings } from '../core/settings';
import { canPickDirectory } from '../core/safe-window';
import type { DownloadPlan, DownloadResult } from '../channel/browser';
import type { Aria2SenderLike } from '../channel/aria2-send';
import type { Aria2Task } from '../channel/aria2-tasks';
import { type Aria2State } from '../components/file-row';
import type { PanelElement } from '../components/panel';
import { archiveFolderPath } from '../core/archive';
import { isModDetailPage, parsePageContext, type PageContext } from './context';
import {
  type FilePanelController,
  type FilePanelDeps,
  type PanelFileSeed,
  mountFilePanel,
} from './file-panel';
import { type ModFileEntry, createGqlTransport, fetchDetailFiles } from './gql';
import { collectImageUrls, imageFileName } from './images';
import { matchDownloadedByName, readDownloadedFileNames } from './downloaded-mark';
import { downloadWithRetry } from '../channel/browser';

export { buildFileName } from './file-panel';

export interface DetailDeps extends Omit<FilePanelDeps, 'settings'> {
  href?: string;
  /** 设置快照：默认从存储读；测试直接给，省去准备 GM 存储 */
  settings?: Settings;
  aria2Sender?: Aria2SenderLike | null;
  aria2Ready?: boolean;
  probeAria2?: () => Promise<boolean>;
  listActiveTasks?: () => Promise<Aria2Task[]>;
  /** 下载实现：默认走浏览器通道；测试可注入桩 */
  downloadFile?: (
    directory: FileSystemDirectoryHandle,
    plan: DownloadPlan,
    hooks: { onProgress?: (done: number, total: number) => void },
  ) => Promise<DownloadResult>;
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

export async function mountDetailPanel(
  container: HTMLElement,
  deps: DetailDeps = {},
): Promise<DetailController | null> {
  const parsed = parsePageContext(deps.href ?? location.href);
  if (!isModDetailPage(parsed)) return null;
  // 单独赋给带类型的常量：内层闭包里 TS 不会沿用外层的空值收窄
  const context: PageContext = parsed;

  const transport = deps.gqlTransport ?? createGqlTransport({ fetchImpl: deps.fetchImpl });
  const downloadFile = deps.downloadFile ?? downloadWithRetry;
  const settings = deps.settings ?? (await importSettings());
  const archiveChannel = canPickDirectory() ? 'fsa' : 'none';

  let rawFiles: ModFileEntry[] = [];
  let gameId = '';
  let pictureUrl = '';
  let viewerDownloaded = false;
  /** mod 标题：顶部那行要显示它（与站点一致），而不是统计数字 */
  let modName = '';
  let folderPrefix = '';
  /** 站点在文件页上标的「已下载」文件名（已归一化），与本地记录互补 */
  let pageDownloaded = new Set<string>();

  let panel: PanelElement | null = null;
  let controller: FilePanelController | null = null;

  /** 详情页的清单 → 共用控制器的行数据 */
  function toSeed(file: ModFileEntry): PanelFileSeed {
    return {
      fileId: file.fileId,
      name: file.name || `文件 ${file.fileId}`,
      version: file.version,
      sizeInBytes: file.sizeInBytes,
      category: file.category,
      // 认领 aria2 任务时要靠直链做精确匹配，这里必须原样带上
      uri: file.uri,
      // 详情页所有文件同属当前 mod；认领按 modId 兜底时要用
      modId: context.modId,
      // 站点的逐文件「已下载」标记：换设备或清过存储时本地是空的，这个能把差额补上
      downloaded: matchDownloadedByName(file.name, pageDownloaded),
    };
  }

  controller = await mountFilePanel(
    container,
    {
      summary: () => modName || `${rawFiles.length} 个文件`,
      load: async () => {
        const detail = await fetchDetailFiles(transport, context.domain, context.modId);
        rawFiles = detail.files;
        gameId = detail.gameId;
        pictureUrl = detail.pictureUrl;
        viewerDownloaded = detail.viewerDownloaded;
        modName = detail.modName || `Mod ${context.modId}`;
        // 站点的逐文件「已下载」标记：每次重读，切页/刷新后站点会重画这段 DOM
        pageDownloaded = readDownloadedFileNames();
        // 归档目录：游戏名/Mod名；接口没给名字时退回 modId，至少不会把文件扔在根目录
        folderPrefix = archiveFolderPath(detail.gameName, detail.modName || `Mod ${context.modId}`);
        return {
          gameId,
          files: rawFiles.map(toSeed),
          pageDownloaded,
        };
      },
      // 详情页所有文件都属于当前 mod，落到同一个目录
      modIdFor: () => context.modId,
      folderFor: () => folderPrefix,
      backfillModId: context.modId,
      onTool: async (tool) => {
        if (tool === 'images') {
          await downloadImages();
          return true;
        }
        if (tool === 'images-aria2') {
          await sendImagesToAria2();
          return true;
        }
        return false;
      },
    },
    {
      gqlTransport: transport,
      fetchImpl: deps.fetchImpl,
      pickDirectory: deps.pickDirectory,
      downloadFile,
      aria2Sender: deps.aria2Sender,
      settings,
      aria2Ready: deps.aria2Ready,
      probeAria2: deps.probeAria2,
      listActiveTasks: deps.listActiveTasks,
    },
  );

  panel = controller.panel;

  /** 图片批量：逐张下载到 mod 目录下的 images/，一张一张汇报进度 */
  async function downloadImages(): Promise<void> {
    if (!panel || !controller) return;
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
    const root = await controller.ensureDirectory();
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
        panel.setStatus(`第 ${index + 1} 张失败：${(error as Error | null)?.message ?? String(error)}`, 'error');
      }
    }
    panel.setStatus(
      saved ? `图片已存 ${saved}/${urls.length} 张 → ${imagesFolder}` : '图片下载失败',
      saved ? 'ok' : 'error',
    );
  }

  /**
   * 图片 → aria2：分批投递，批间更新「已发 M/N」。
   *
   * 分批不是可选项：一次把几十张塞进队列，aria2 的待下载列表与进度回显会一起被压垮，
   * 出错时也分不清是哪一张。批与批之间让出一拍，队列才跟得上。
   */
  async function sendImagesToAria2(): Promise<void> {
    if (!panel || !controller) return;
    const sender = controller.aria2.sender;
    if (!sender) {
      panel.setStatus('先在设置里填 aria2 地址', 'error');
      return;
    }
    if (!controller.aria2.ready()) {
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
          await sender.send({ url, dir, out: imageFileName(url, sent) });
          // 发送成功才计数：失败的那张下次还能重投
          sent += 1;
        } catch (error) {
          panel.setStatus(
            `第 ${sent + 1} 张发送失败：${(error as Error | null)?.message ?? String(error)}`,
            'error',
          );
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

  return {
    reload: () => controller.reload(),
    files: () => rawFiles,
    stats: () => ({
      total: rawFiles.length,
      downloaded: rawFiles.filter((file) => matchDownloadedByName(file.name, pageDownloaded)).length,
      viewerDownloaded,
      modName,
    }),
    backfill: () => controller.backfill(),
    panel,
  };
}

/** 延迟导入设置，避免本模块顶层就去碰 GM 存储（测试里直接注入 deps.settings） */
async function importSettings(): Promise<Settings> {
  const { loadSettings } = await import('../core/settings');
  return loadSettings();
}

/** 仅用于类型收窄的占位：Aria2State 在 file-panel 内部使用 */
export type { Aria2State };
