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
import { collectionGapMs, type Settings } from '../core/settings';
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

export interface CollectionController {
  reload(): Promise<void>;
  /** 手动回填：从 aria2 已完成记录里补记「本地没记录但确实下完了」的文件 */
  backfill(): Promise<void>;
  /** 暂停整批：浏览器当前段中断 + aria2 任务暂停 */
  pause(): Promise<void>;
  /** 继续整批：aria2 unpause + 被中断的那个从断点重新发起 */
  resume(): Promise<void>;
  /** 停止整批但不退出页面：浏览器中断 + aria2 任务移除 */
  stopBatch(): Promise<void>;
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
  /** 离开页面时置位：批量循环每轮检查，立刻停止继续发起 */
  let aborted = false;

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
    aborted = false;
    controller.panel.setDownloadAll('下载中…', true);
    // 间隔从设置读（默认 5 秒）：每个文件都要单独换一次直链，连着打会被站点限流
    // 间隔优先用调用方注入的设置（测试会压到很小），否则按存储里的用户配置
    const gapMs = deps.settings?.collectionGapSeconds
      ? Math.max(0, deps.settings.collectionGapSeconds * 1000)
      : collectionGapMs();
    let started = 0;
    /** 连续失败计数：未登录/目录没授权时继续打，只会刷几百条必然失败的请求 */
    let failures = 0;

    try {
      for (const seed of seeds) {
        // 暂停：停在新任务之前，不打断正在下的那个（正在下的由 control.pause 处理，
        // 浏览器段会被中断、aria2 任务会停住但保留进度）
        while (controller.control.isPaused() && !aborted) {
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
        // 离开页面或点了停止就不再往后发起
        if (aborted || controller.control.isStopped()) {
          controller.panel.setStatus(`已停止（已发起 ${started}/${seeds.length}）`, 'info');
          return;
        }
        if (controller.panel.rowOf(seed.fileId)?.getAttribute('state') === 'done') continue;

        await controller.downloadFile(seed.fileId);
        started += 1;

        const status = controller.panel.statusText();
        // 限流一出现就停：这不是「偶发失败」，继续打只会把冷却时间越拖越长
        if (/限流|过于频繁/.test(status)) {
          controller.panel.setStatus(`${status}　已停止整批，等冷却结束再继续`, 'error');
          return;
        }

        // 下载通道不返回成败，只能看状态行文字：这是不侵入通道的判据
        if (/失败|连不上|没有写入权限|未授权/.test(status)) {
          failures += 1;
          if (failures >= 3) {
            controller.panel.setStatus('连续 3 个文件没发起成功，已停止：先检查 aria2 连接与目录授权', 'error');
            return;
          }
        } else {
          failures = 0;
        }

        controller.panel.setStatus(`已发起 ${started}/${seeds.length}：${seed.name}`);
        if (started < seeds.length) await new Promise((resolve) => setTimeout(resolve, gapMs));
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
    backfill: () => controller.backfill(),
    pause: () => controller.control.pause(),
    resume: () => controller.control.resume(),
    stopBatch: async () => {
      aborted = true;
      await controller.control.stop();
    },
    stop: () => {
      // 换页：先停掉在跑的（浏览器段 + aria2 任务），再摘面板
      aborted = true;
      void controller.control.stop();
      controller.stop();
    },
  };
}
