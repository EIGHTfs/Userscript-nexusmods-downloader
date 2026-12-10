import { fileNameFromUrl } from '../core/url';

/**
 * 图片采集：从 mod 页面把图片地址收集起来。
 *
 * 两个来源：页面缩略图墙（`data-src` 里是原图）与接口给的封面图。
 * 过滤规则来自实际踩坑：缩略图目录里的图是压缩过的预览图，下载下来没有意义；
 * `data:` 内联图无法当文件写盘，必须跳过。
 */

/** 认得出是图片的扩展名；宽度限制避免把 `?w=300` 这种参数当成扩展名 */
const IMAGE_EXTENSION = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;

export function isImageUrl(candidate: string): boolean {
  const url = String(candidate ?? '').trim();
  if (!url || /^data:/i.test(url)) return false;
  const pathOnly = url.split('?')[0];
  if (!IMAGE_EXTENSION.test(pathOnly)) return false;
  // 缩略图是压缩预览，不是用户想要的原图
  if (/\/thumbnails\//i.test(pathOnly)) return false;
  return true;
}

export interface CollectImagesOptions {
  /** 接口里的封面图；拿不到就不传 */
  pictureUrl?: string;
  /** 上限；0 表示不限制 */
  limit?: number;
  root?: ParentNode;
}

/** 去重后按「页面里的顺序 + 封面」返回；封面放最后，避免它挤掉真正的图集 */
export function collectImageUrls(options: CollectImagesOptions = {}): string[] {
  const root = options.root ?? document;
  const seen = new Set<string>();
  const urls: string[] = [];

  const push = (candidate: string | null | undefined): void => {
    const url = String(candidate ?? '').trim();
    if (!isImageUrl(url) || seen.has(url)) return;
    seen.add(url);
    urls.push(url);
  };

  const thumbs = root.querySelectorAll('ul.thumbgallery li.thumb[data-src], .thumbgallery .thumb[data-src]');
  thumbs.forEach((element) => push(element.getAttribute('data-src')));
  push(options.pictureUrl);

  const limit = Math.max(0, Math.trunc(options.limit ?? 0));
  return limit > 0 ? urls.slice(0, limit) : urls;
}

/** 图片落盘用的文件名：从 URL 末段取，取不到就按序号兜底 */
export function imageFileName(url: string, index: number): string {
  const leaf = fileNameFromUrl(url);
  if (leaf && IMAGE_EXTENSION.test(leaf.split('?')[0])) return leaf;
  return `image-${index + 1}.jpg`;
}
