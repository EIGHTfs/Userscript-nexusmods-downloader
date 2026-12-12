/**
 * GM_download 通道：脚本管理器提供的下载接口，**能带子目录**。
 *
 * 它是「探测不到目录能力」时的降级路径，不是按平台划分的路径：
 * 有些环境确实没有 `showDirectoryPicker`（比如某些 Firefox 版本、被裁剪的 WebView），
 * 但**不要按平台名去猜**——实测 Android Edge 上这个 API 可用，按「移动端不行」写死判断
 * 会把能用的环境降级掉。
 *
 * 四条调用约束（每一条都对应一次踩坑，改之前先看理由）：
 *   1. `downloadMode: 'browser'` —— ScriptCat 默认 native 是先用 GM_xmlhttpRequest
 *      把整个文件读进内存再落盘，几百 MB 的 mod 会直接把页面搞崩。
 *   2. `saveAs: false` —— 一旦弹「另存为」，用户选的路径会取代我们给的子目录，归档等于失效。
 *   3. `conflictAction: 'uniquify'` —— 同名自动加 (1)，不能覆盖已下好的旧版本。
 *   4. `name` 用「Mod名/文件名」的相对路径，子目录能不能建取决于管理器是否原样透传。
 */

import { fileNameFromUrl } from '../core/url';

export type GmDownloadError = 'unsupported' | 'manager-incompatible' | 'failed';

/** 当前脚本管理器名；拿不到就返回空串 */
export function gmManagerName(): string {
  try {
    return (typeof GM_info !== 'undefined' && GM_info && GM_info.scriptHandler) || '';
  } catch {
    return '';
  }
}

/**
 * 是否能用 GM_download。
 *
 * Violentmonkey 的实现是 fetch + blob 再转下载：大文件整包进内存，这种环境一律不用它，
 * 让调用方退回原生 a[download] 或文件系统通道。
 */
export function hasGmDownloadApi(): boolean {
  if (typeof GM_download !== 'function') return false;
  return !/violentmonkey/i.test(gmManagerName());
}

/**
 * GM_download 是 URL 直传，下载完没法改名，只能先探一次响应头拿真实文件名。
 *
 * 优先级照站点真名来：Content-Disposition → URL 末段 → 调用方给的兜底名。
 * 编一个「标题+版本」的名字比站点真名更容易落成打不开的文件，所以放在最后。
 *
 * 这里**只负责取名，不做清洗**：清洗统一由调用方做（命名逻辑只保留一处）。
 */
export async function probeFileName(url: string, fallback = '', fetchImpl?: typeof fetch): Promise<string> {
  const doFetch = fetchImpl ?? fetch;
  try {
    const response = await doFetch(url, { method: 'HEAD', credentials: 'omit' });
    const disposition = response.headers.get('content-disposition') ?? '';
    const matched = /filename\*?=(?:UTF-8''|")?([^";]+)/i.exec(disposition);
    const candidate = matched?.[1] ? decodeURIComponent(matched[1].replace(/"/g, '')) : '';
    if (candidate) return candidate;
  } catch {
    // 拿不到响应头不是错误：很多 CDN 不允许 HEAD，等下用 URL 末段
  }
  return fileNameFromUrl(url) || fallback || 'download.bin';
}

export interface GmDownloadHooks {
  onLateError?: (reason: string) => void;
  /**
   * 发起即算完成，不等下载结束。
   *
   * 批量投递必须用这个语义：逐个等 onload 会让「整批下载」卡在第一个大文件上，
   * 界面上看不出是在排队。之后的失败仍走 onLateError，不会静默丢掉。
   */
  startOnly?: boolean;
}

/**
 * 交给脚本管理器下载到「相对路径」。
 *
 * 注意这里**不做进度订阅**：GM_download 只给 onload / onerror，没有进度回调。
 * 所以走这条路的文件在界面上只有「已交给浏览器下载」一句，不能假装有百分比。
 */
export function downloadViaGm(url: string, relativePath: string, hooks: GmDownloadHooks = {}): Promise<void> {
  if (!hasGmDownloadApi()) {
    return Promise.reject(new Error('当前脚本管理器不提供可用的下载接口'));
  }
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error: Error | null): void => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve();
    };

    // downloadMode / conflictAction 是 ScriptCat 与 Tampermonkey 的实现扩展，
    // @types/tampermonkey 的 DownloadRequest 里没有声明，只能绕过类型检查：
    // 这两个参数恰恰是关键（native 模式会把整个文件读进内存），不能省。
    const request = {
      url,
      name: relativePath,
      downloadMode: 'browser',
      saveAs: false,
      conflictAction: 'uniquify',
      onload: () => finish(null),
      onerror: (error: { error?: string; reason?: string; message?: string }) => {
        const reason = error?.error || error?.reason || error?.message || '未知原因';
        // 有些管理器会先报「已开始」再异步失败，这里的回调只负责把原因交上去
        hooks.onLateError?.(reason);
        finish(new Error(`浏览器下载失败：${reason}`));
      },
    };
    // 类型声明里 GM_download 的重载把对象形式写得过窄（且没有 downloadMode），
    // 这里直接按「接收一个请求对象」调用；参数内容才是要紧的，类型只做兜底。
    (GM_download as unknown as (request: Record<string, unknown>) => void)(request);

    // 批量投递用的语义：发起即算成功，不等下载完成。
    // 逐个等 onload 的话，几百 MB 的文件会让「整批下载」卡在第一个上，
    // 后续的失败仍通过 onLateError 上报，不会丢。
    if (hooks.startOnly) finish(null);
  });
}
