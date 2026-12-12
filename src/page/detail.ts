/**
 * 详情页装配。
 *
 * 面板、行渲染、下载通道、aria2、总进度、刷新认领、图片批量都已经在共用层，
 * 这里只负责详情页独有的事：
 *   1. 清单从 mod 的文件接口取（`fetchDetailFiles`）
 *   2. 每个文件都属于当前 mod、都落到「游戏/Mod」这一层
 *   3. 图片来自页面缩略图墙 + mod 封面
 */

import { archiveFolderPath } from '../core/archive';
import { imageCollectLimit } from '../core/settings';
import type { DownloadPlan, DownloadResult } from '../channel/browser';
import { downloadWithRetry } from '../channel/browser';
import type { Aria2SenderLike } from '../channel/aria2-send';
import type { Aria2Task } from '../channel/aria2-tasks';
import type { Aria2State } from '../components/file-row';
import type { PanelElement } from '../components/panel';
import { isModDetailPage, parsePageContext, type PageContext } from './context';
import { matchDownloaded, readDownloadedMarks } from './downloaded-mark';
import {
  type FilePanelController,
  type FilePanelDeps,
  type PanelFileSeed,
  mountFilePanel,
} from './file-panel';
import { type ModFileEntry, createGqlTransport, fetchDetailFiles } from './gql';
import { collectImageUrls } from './images';

export { buildFileName } from './file-panel';

export interface DetailDeps extends FilePanelDeps {
  href?: string;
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
  /** 换页时调用：停掉 aria2 订阅与监听（由共用层负责） */
  stop: () => void;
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

  let rawFiles: ModFileEntry[] = [];
  let gameId = '';
  let pictureUrl = '';
  let viewerDownloaded = false;
  /** mod 标题：顶部那行要显示它（与站点一致），而不是统计数字 */
  let modName = '';
  let folderPrefix = '';
  /** 站点在文件页上标的「已下载」：fileId 集合优先，文件名集合只在没有 fileId 时兜底 */
  let pageMarks: { ids: Set<string>; names: Set<string> } = { ids: new Set(), names: new Set() };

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
      // 站点的逐文件「已下载」标记：按 fileId 判，同名不同版本才分得开
      downloaded: matchDownloaded({ fileId: file.fileId, name: file.name }, pageMarks),
    };
  }

  const controller: FilePanelController = await mountFilePanel(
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
        pageMarks = readDownloadedMarks();
        // 归档目录：游戏名/Mod名；接口没给名字时退回 modId，至少不会把文件扔在根目录
        folderPrefix = archiveFolderPath(detail.gameName, detail.modName || `Mod ${context.modId}`);
        return { gameId, files: rawFiles.map(toSeed) };
      },
      // 详情页所有文件都属于当前 mod，落到同一个目录
      modIdFor: () => context.modId,
      folderFor: () => folderPrefix,
      backfillModId: context.modId,
      // 图片：页面缩略图墙（data-src 是原图）+ 接口封面。
      // 用「收集上限」而不是「投递批量」：把批量调大不该连带截断收集到的张数
      images: () => collectImageUrls({ pictureUrl, limit: imageCollectLimit() }),
      imageFolder: () => folderPrefix,
    },
    {
      gqlTransport: transport,
      fetchImpl: deps.fetchImpl,
      pickDirectory: deps.pickDirectory,
      downloadFile: deps.downloadFile ?? downloadWithRetry,
      aria2Sender: deps.aria2Sender,
      settings: deps.settings,
      aria2Ready: deps.aria2Ready,
      probeAria2: deps.probeAria2,
      listActiveTasks: deps.listActiveTasks,
    },
  );

  // mod 级提示：逐文件标记全空、但站点说这个 mod 你下载过时，只给一句总体说明。
  // 具体是哪个文件接口也查不到，所以绝不能拿它去标单行 —— 标了就是假的。
  if (
    viewerDownloaded &&
    !rawFiles.some((file) => matchDownloaded({ fileId: file.fileId, name: file.name }, pageMarks))
  ) {
    controller.panel.setStatus('你下载过这个 mod（站点没有记录具体是哪个文件）', 'info');
  }

  return {
    reload: () => controller.reload(),
    files: () => rawFiles,
    stats: () => ({
      total: rawFiles.length,
      downloaded: rawFiles.filter((file) => matchDownloaded({ fileId: file.fileId, name: file.name }, pageMarks))
        .length,
      viewerDownloaded,
      modName,
    }),
    backfill: () => controller.backfill(),
    panel: controller.panel,
    stop: () => controller.stop(),
  };
}

/** 仅用于类型收窄的占位：Aria2State 在共用层内部使用 */
export type { Aria2State };
