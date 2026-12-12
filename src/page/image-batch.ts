/**
 * 图片批量：详情页与合集页共用的一套「收集图片 → 落盘 / 交给 aria2」。
 *
 * 两个页面的差别只有图片从哪来：
 *   - 详情页：页面缩略图墙 + 接口给的 mod 封面
 *   - 合集页：合集媒体图（接口 media 里的原图 + 封面）
 * 落盘位置、分批、进度汇报、目录授权全部在这里，页面只提供「给我图片地址」和「落到哪」。
 */

import { splitIntoBatches } from '../core/batch';
import { sanitizeFileName } from '../core/filename';
import { imageBatchLimit, type Settings } from '../core/settings';
import type { DownloadPlan, DownloadResult } from '../channel/browser';
import { downloadViaGm, probeFileName } from '../channel/gm-download';
import type { Aria2SenderLike } from '../channel/aria2-send';
import type { PanelElement } from '../components/panel';
import { imageFileName } from './images';

/** 批与批之间让出一拍：一次把几十张塞进队列，aria2 的待下载列表与回显都会被压垮 */
const BATCH_GAP_MS = 300;

/** GM 档逐张投递的间隔：撞上浏览器并发上限就是这个值在兜 */
const GM_IMAGE_GAP_MS = 400;

export interface ImageBatchDeps {
  panel: PanelElement;
  settings: Settings;
  /** 收集图片地址；每次点按钮都重新收，页面 DOM/接口数据可能已经变了 */
  collect: () => Promise<string[]> | string[];
  /** 图片落到的目录（相对归档根）；是否再套 images/ 由设置决定 */
  folder: () => string;
  /** 浏览器通道要的目录句柄；与文件下载共用同一次授权 */
  ensureDirectory: () => Promise<{
    handle: FileSystemDirectoryHandle | null;
    reason: 'ok' | 'never' | 'denied';
  }>;
  downloadFile: (
    directory: FileSystemDirectoryHandle,
    plan: DownloadPlan,
    hooks: { onProgress?: (done: number, total: number) => void },
  ) => Promise<DownloadResult>;
  aria2: { sender: Aria2SenderLike | null; ready: () => boolean };
  /** 当前环境是否具备归档能力；没有时浏览器通道逐张写盘不可用 */
  /**
   * 当前环境的归档档位，决定图片怎么落：
   *   fsa  —— 有目录选择器：逐张写进归档目录
   *   gm   —— 只有脚本管理器的下载接口：逐张带子目录交给它（文件下载走的就是这条）
   *   none —— 两条都没有：图片批量不可用，界面如实说明
   */
  channel: 'fsa' | 'gm' | 'none';
}

export interface ImageBatch {
  /** 浏览器通道：逐张写进归档目录 */
  download: () => Promise<void>;
  /** aria2 通道：分批投递 */
  sendToAria2: () => Promise<void>;
  /** 当前有没有可下的图片（按钮据此决定是否可用） */
  count: () => Promise<number>;
}

export function createImageBatch(deps: ImageBatchDeps): ImageBatch {
  const { panel, settings } = deps;

  /** 已经交给过 aria2 的图片：连点两次不该把同一批图再投一遍 */
  const sentUrls = new Set<string>();

  const targetFolder = (): string => {
    const folder = deps.folder();
    return settings.imageFolder ? `${folder}/images` : folder;
  };

  async function collect(): Promise<string[]> {
    const urls = await deps.collect();
    return Array.isArray(urls) ? urls.filter(Boolean) : [];
  }

  async function download(): Promise<void> {
    if (deps.channel === 'none') {
      // 连下载接口都没有：这种情况确实没法归档，如实说明
      panel.setStatus('当前环境既没有目录选择器也没有下载接口，图片批量不可用', 'error');
      return;
    }
    const urls = await collect();
    if (!urls.length) {
      panel.setStatus('这个页面没找到可下载的图片', 'error');
      return;
    }
    // 没有目录选择器就走 GM 档：文件下载本来就是这么归档的，图片没理由整块不可用
    if (deps.channel === 'gm') {
      await downloadViaGmFolder(urls);
      return;
    }

    const root = await deps.ensureDirectory();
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
    const folder = targetFolder();
    let saved = 0;

    for (let index = 0; index < urls.length; index += 1) {
      panel.setStatus(`下载图片 ${index + 1}/${urls.length}…`);
      try {
        await deps.downloadFile(
          directory,
          { url: urls[index], directoryPath: folder, fileName: imageFileName(urls[index], index) },
          {},
        );
        saved += 1;
      } catch (error) {
        panel.setStatus(`第 ${index + 1} 张失败：${(error as Error | null)?.message ?? String(error)}`, 'error');
      }
    }

    panel.setStatus(
      saved ? `图片已存 ${saved}/${urls.length} 张 → ${folder}` : '图片下载失败',
      saved ? 'ok' : 'error',
    );
  }

  /**
   * GM 档：逐张带子目录交给脚本管理器的下载接口。
   *
   * 与文件下载走同一条通道，所以缺目录选择器的环境里图片一样能归档到
   * 「游戏/Mod/images」下面 —— 没理由「文件下得下来、图片整块不可用」。
   * 张与张之间留间隔：一次投几十张会撞上浏览器并发上限，也容易被站点限流。
   */
  async function downloadViaGmFolder(urls: string[]): Promise<void> {
    const folder = targetFolder();
    let saved = 0;
    for (let index = 0; index < urls.length; index += 1) {
      panel.setStatus(`下载图片 ${index + 1}/${urls.length}…`);
      const fallbackName = imageFileName(urls[index], index);
      try {
        // GM_download 是 URL 直传、下载完不能改名：先探真实名，再按同一套规则清洗
        const probed = await probeFileName(urls[index], fallbackName);
        await downloadViaGm(urls[index], `${folder}/${sanitizeFileName(probed, fallbackName)}`);
        saved += 1;
      } catch (error) {
        panel.setStatus(`第 ${index + 1} 张失败：${(error as Error | null)?.message ?? String(error)}`, 'error');
      }
      if (index < urls.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, GM_IMAGE_GAP_MS));
      }
    }
    panel.setStatus(
      saved ? `图片已存 ${saved}/${urls.length} 张 → ${folder}` : '图片下载失败',
      saved ? 'ok' : 'error',
    );
  }

  async function sendToAria2(): Promise<void> {
    const sender = deps.aria2.sender;
    if (!sender) {
      panel.setStatus('先在设置里填 aria2 地址', 'error');
      return;
    }
    if (!deps.aria2.ready()) {
      panel.setStatus('aria2 连不上：请检查设置里的地址与 token', 'error');
      return;
    }
    const collected = await collect();
    if (!collected.length) {
      panel.setStatus('这个页面没找到可下载的图片', 'error');
      return;
    }
    // 只投还没投过的：图片一旦进了队列就不会自己消失，重复投只会让队列翻倍
    const urls = collected.filter((url) => !sentUrls.has(url));
    if (!urls.length) {
      panel.setStatus(`这 ${collected.length} 张图片已经交给过 aria2，未重复发送`, 'info');
      return;
    }

    // aria2 只认绝对路径：拼的是 aria2 那台机器上的归档根，不是浏览器的目录句柄
    const root = settings.archiveRoot.trim().replace(/\/+$/, '');
    const folder = targetFolder();
    const dir = root ? `${root}/${folder}` : undefined;

    const batches = splitIntoBatches(urls, imageBatchLimit());
    let sent = 0;
    for (let index = 0; index < batches.length; index += 1) {
      panel.setStatus(`发送图片 ${sent}/${urls.length}…`);
      for (const url of batches[index]) {
        try {
          await sender.send({ url, dir, out: imageFileName(url, sent) });
          // 发送成功才计数并登记：失败的那张下次还能重投
          sentUrls.add(url);
          sent += 1;
        } catch (error) {
          panel.setStatus(
            `第 ${sent + 1} 张发送失败：${(error as Error | null)?.message ?? String(error)}`,
            'error',
          );
        }
      }
      if (index < batches.length - 1) await new Promise((resolve) => setTimeout(resolve, BATCH_GAP_MS));
    }

    panel.setStatus(
      `已交给 aria2 ${sent}/${urls.length} 张图片${dir ? `（${dir}）` : ''}`,
      sent === urls.length ? 'ok' : 'error',
    );
  }

  return { download, sendToAria2, count: async () => (await collect()).length };
}
