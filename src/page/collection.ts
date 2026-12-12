/**
 * 合集页装配。
 *
 * 与详情页共用 file-panel（面板、行、下载、aria2、总进度、刷新认领都在那边），
 * 这里只提供合集独有的三件事：
 *   1. 清单从合集的接口取（`fetchCollection`）
 *   2. 每个文件属于不同的 mod（合集里一个 mod 一个文件）
 *   3. 归档多一层「合集名 r编号」，revision 变了不会与旧一套混目录
 *
 * 合集页那张表里没有 modId（展开是客户端行为），所以清单只走接口，不解析 DOM。
 */

import { collectionFolderPath, collectionRootPath } from '../core/archive';
import { formatBytes } from '../core/format';
import type { Settings } from '../core/settings';
import type { Aria2SenderLike } from '../channel/aria2-send';
import type { Aria2Task } from '../channel/aria2-tasks';
import type { DownloadPlan, DownloadResult } from '../channel/browser';
import { downloadWithRetry } from '../channel/browser';
import { type PageContext, parsePageContext } from './context';
import {
  type FilePanelController,
  type FilePanelDeps,
  type PanelFileSeed,
  mountFilePanel,
} from './file-panel';
import { type CollectionDetail, createGqlTransport, fetchCollection } from './gql';

/**
 * 整批下载时两次发起之间的间隔。
 *
 * 每个文件都要单独调一次 GenerateDownloadUrl，整份合集就是几十上百次同一个接口；
 * 这个接口按账号限速，阈值未知，只能先保守留间隔。
 */
const BATCH_GAP_MS = 300;

export interface CollectionController {
  reload(): Promise<void>;
  stop(): void;
}

export interface CollectionDeps {
  href?: string;
  gqlTransport?: FilePanelDeps['gqlTransport'];
  fetchImpl?: typeof fetch;
  downloadFile?: (
    directory: FileSystemDirectoryHandle,
    plan: DownloadPlan,
    hooks: { onProgress?: (done: number, total: number) => void },
  ) => Promise<DownloadResult>;
  rootHandle?: FileSystemDirectoryHandle | null;
  settings?: Settings;
  aria2Sender?: Aria2SenderLike | null;
  aria2Ready?: boolean;
  probeAria2?: () => Promise<boolean>;
  listActiveTasks?: () => Promise<Aria2Task[]>;
}

/** 合集里的一行：标题用 mod 名，副文本用合集指定的那个文件名（它常被当版本看，但不是版本号） */
function toSeed(file: CollectionDetail['files'][number]): PanelFileSeed {
  return {
    fileId: file.fileId,
    name: file.modName,
    note: file.fileName || undefined,
    sizeInBytes: file.sizeInBytes,
    category: file.optional ? 'OPTIONAL' : 'MAIN',
    // 合集里一个 mod 一个文件：modId 是认领时唯一可靠的键
    modId: file.modId,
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
  const transport = deps.gqlTransport ?? createGqlTransport({ fetchImpl: deps.fetchImpl });

  let detail: CollectionDetail | null = null;
  let seeds: PanelFileSeed[] = [];
  /** fileId → 合集条目：换直链要知道每个文件属于哪个 mod */
  const fileById = new Map<string, CollectionDetail['files'][number]>();
  let downloadingAll = false;

  const controller: FilePanelController = await mountFilePanel(
    container,
    {
      summary: () => (detail ? `${detail.collectionName} r${detail.revisionNumber}` : '合集'),
      load: async () => {
        const loaded = await fetchCollection(transport, context.collectionSlug, context.domain);
        detail = loaded;
        fileById.clear();
        for (const file of loaded.files) fileById.set(file.fileId, file);
        seeds = loaded.files.map(toSeed);
        return { gameId: loaded.gameId, files: seeds };
      },
      // 合集里每个文件属于不同的 mod：换直链必须用它自己的 modId
      modIdFor: (file) => fileById.get(file.fileId)?.modId ?? 0,
      folderFor: (file) => {
        const entry = fileById.get(file.fileId);
        if (!detail || !entry) return 'unknown-collection';
        return collectionFolderPath(
          detail.gameName,
          detail.collectionName,
          detail.revisionNumber,
          entry.modName,
        );
      },
      // 合集跨多个 mod，逐条筛没有意义；回填仍按 URL 解析出的 modId 匹配
      backfillModId: 0,
      // 图片：合集媒体图（接口按 order 给好顺序，封面垫底），与详情页共用同一套批量流程
      images: () => detail?.imageUrls ?? [],
      // 媒体图属于整份合集，落在「游戏/合集名 r编号」这一层
      imageFolder: () =>
        detail ? collectionRootPath(detail.gameName, detail.collectionName, detail.revisionNumber) : '',
      onTool: async (tool) => {
        if (tool === 'download-all') {
          await downloadAll();
          return true;
        }
        return false;
      },
    },
    {
      gqlTransport: transport,
      fetchImpl: deps.fetchImpl,
      downloadFile: deps.downloadFile ?? downloadWithRetry,
      aria2Sender: deps.aria2Sender,
      settings: deps.settings,
      aria2Ready: deps.aria2Ready,
      probeAria2: deps.probeAria2,
      listActiveTasks: deps.listActiveTasks,
    },
  );

  /**
   * 清单读完后补上合集特有的两行信息。
   *
   * 不能写在 source.load 里：那次调用发生在 mountFilePanel 内部，控制器还没返回
   * （`controller` 正处于暂时性死区，读它会直接抛 ReferenceError）。
   */
  function applyCollectionHeader(): void {
    if (!detail) return;
    // 先把总量摆出来：合集动辄几十 GB，点下载之前用户有权知道要下多少
    controller.panel.setStatus(`共 ${detail.modCount} 个 mod · 合计 ${formatBytes(detail.totalSize)}`);
    controller.panel.setDownloadAll(`全部下载 ${seeds.length}`);
  }

  applyCollectionHeader();

  /**
   * 整批：按清单顺序逐个发起，已完成的跳过。
   *
   * 逐个而不是一起塞：每个文件都要单独换直链，一起放会同时打满站点接口；
   * 串行还能让用户看清「现在到第几个」。
   */
  async function downloadAll(): Promise<void> {
    if (downloadingAll || !seeds.length) return;
    downloadingAll = true;
    controller.panel.setDownloadAll('下载中…', true);
    let started = 0;
    try {
      for (const seed of seeds) {
        if (controller.panel.rowOf(seed.fileId)?.getAttribute('state') === 'done') continue;
        await controller.downloadFile(seed.fileId);
        started += 1;
        controller.panel.setStatus(`已发起 ${started}/${seeds.length}：${seed.name}`);
        if (started < seeds.length) await new Promise((resolve) => setTimeout(resolve, BATCH_GAP_MS));
      }
      controller.panel.setStatus(`已全部发起（${started} 个）`, 'ok');
    } finally {
      downloadingAll = false;
      controller.panel.setDownloadAll(`全部下载 ${seeds.length}`);
    }
  }

  return {
    reload: async () => {
      await controller.reload();
      // 刷新会把状态行清空，重新把「共 N 个 mod · 合计 X」摆回去
      applyCollectionHeader();
    },
    stop: () => controller.panel.remove(),
  };
}
