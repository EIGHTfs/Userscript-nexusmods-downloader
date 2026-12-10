/**
 * File System Access 的可用性检测与降级。
 *
 * `showDirectoryPicker` 只在桌面 Chromium 系浏览器里有；Firefox 与**所有 Android 浏览器**
 * 都不支持（MDN 标为 Limited availability）。没有这一步检测，用户在手机上点下载
 * 只会「毫无反应」——因为它在沙箱里是 undefined。
 *
 * 降级路径：仍然能下载，只是不能再归档到「游戏名/Mod名」目录，落到浏览器下载目录。
 * 这不是完美方案，但比点了没反应诚实得多，界面上也要如实说明。
 */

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
 * 注意跨域直链时 a[download] 的 filename 多数浏览器会忽略，但文件仍会下载，
 * 只是名字由浏览器决定 —— 这也是为什么归档能力缺失必须如实告诉用户。
 */
export async function downloadWithoutArchive(url: string, fileName: string): Promise<FallbackResult> {
  if (!url) return { ok: false, message: '没有可下载的地址' };

  if (typeof GM_download === 'function') {
    return new Promise<FallbackResult>((resolve) => {
      GM_download({
        url,
        name: fileName,
        saveAs: false,
        onload: () => resolve({ ok: true, message: '已交给浏览器下载' }),
        onerror: (error) =>
          resolve({ ok: false, message: `浏览器下载失败：${error?.error ?? '未知原因'}` }),
      });
    });
  }

  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.rel = 'noopener';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    return { ok: true, message: '已交给浏览器下载（文件名可能由浏览器决定）' };
  } catch (error) {
    return { ok: false, message: `浏览器下载失败：${(error as Error | null)?.message ?? '未知原因'}` };
  }
}
