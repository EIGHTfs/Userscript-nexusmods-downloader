/**
 * File System Access 的可用性检测与降级。
 *
 * 判断方式只有一条：**运行时探测 `showDirectoryPicker` 是否存在**。
 * 不要按平台名去猜——实测 Android Edge 上这个 API 是可用的（走系统 DocumentsUI），
 * 按「移动端不支持」写死判断会直接把能用的环境降到降级通道。
 *
 * 探测不到时的降级路径：仍然能下载，只是不能再归档到「游戏名/Mod名」目录，
 * 落到浏览器下载目录。这不是完美方案，但比点了没反应诚实得多，界面上也要如实说明。
 */

import { downloadViaGm, hasGmDownloadApi } from './gm-download';

/** 判断当前浏览器是否支持「选目录」这一档能力 */
export function canUseFileSystemAccess(view: Window & typeof globalThis = window): boolean {
  return typeof (view as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';
}

export interface FallbackResult {
  ok: boolean;
  message: string;
}

/**
 * 降级下载：交给脚本管理器的下载接口，没有再退到 a[download]。
 *
 * GM_download 的参数（`downloadMode: 'browser'`、`conflictAction: 'uniquify'`、
 * 管理器排除）全部由 `channel/gm-download` 统一管，这里不重复实现 ——
 * 同一件事写两遍，迟早只有一份是对的（ScriptCat 的 native 模式会把整个文件读进内存）。
 *
 * 注意跨域直链时 a[download] 的 filename 多数浏览器会忽略，但文件仍会下载，
 * 只是名字由浏览器决定 —— 这也是为什么归档能力缺失必须如实告诉用户。
 */
export async function downloadWithoutArchive(url: string, fileName: string): Promise<FallbackResult> {
  if (!url) return { ok: false, message: '没有可下载的地址' };

  if (hasGmDownloadApi()) {
    try {
      await downloadViaGm(url, fileName);
      return { ok: true, message: '已交给浏览器下载' };
    } catch (error) {
      return { ok: false, message: `浏览器下载失败：${(error as Error | null)?.message ?? '未知原因'}` };
    }
  }

  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    // 没有扩展名时不要设 download：交给 Content-Disposition 决定，否则会存成无后缀文件
    const hasExtension = /\.[A-Za-z0-9]{1,8}$/.test(fileName);
    if (hasExtension) anchor.download = fileName;
    anchor.rel = 'noopener';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    return { ok: true, message: '已交给浏览器下载（文件名可能由浏览器决定）' };
  } catch (error) {
    return { ok: false, message: `浏览器下载失败：${(error as Error | null)?.message ?? '未知原因'}` };
  }
}
