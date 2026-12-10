// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { collectImageUrls, imageFileName, isImageUrl } from '../src/page/images';

const IMG = 'https://staticdelivery.nexusmods.com/images/5477/2039146-1765283692.png';

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('图片地址判定', () => {
  it('接受常见图片扩展名，忽略查询串', () => {
    expect(isImageUrl(IMG)).toBe(true);
    expect(isImageUrl(`${IMG}?w=1200`)).toBe(true);
    expect(isImageUrl('https://x/a.jpeg')).toBe(true);
    expect(isImageUrl('https://x/a.webp')).toBe(true);
  });

  it('拒绝非图片、内联图与缩略图目录', () => {
    expect(isImageUrl('https://x/a.zip')).toBe(false);
    expect(isImageUrl('data:image/png;base64,AAAA')).toBe(false);
    expect(isImageUrl('')).toBe(false);
    // 缩略图是压缩预览，下载下来不是用户要的原图
    expect(isImageUrl('https://x/thumbnails/a.png')).toBe(false);
  });
});

describe('图片采集', () => {
  it('从缩略图墙取 data-src，封面排最后', () => {
    document.body.innerHTML = `
      <ul class="thumbgallery">
        <li class="thumb" data-src="${IMG}"></li>
        <li class="thumb" data-src="https://x/2.jpg"></li>
      </ul>`;
    const urls = collectImageUrls({ pictureUrl: 'https://x/cover.jpg' });
    expect(urls).toEqual([IMG, 'https://x/2.jpg', 'https://x/cover.jpg']);
  });

  it('去重且跳过缩略图与非图片', () => {
    document.body.innerHTML = `
      <div class="thumbgallery">
        <div class="thumb" data-src="${IMG}"></div>
        <div class="thumb" data-src="${IMG}"></div>
        <div class="thumb" data-src="https://x/thumbnails/t.png"></div>
        <div class="thumb" data-src="https://x/file.zip"></div>
      </div>`;
    expect(collectImageUrls({})).toEqual([IMG]);
  });

  it('limit 生效；0 表示不限制', () => {
    document.body.innerHTML = `
      <ul class="thumbgallery">
        <li class="thumb" data-src="https://x/1.jpg"></li>
        <li class="thumb" data-src="https://x/2.jpg"></li>
        <li class="thumb" data-src="https://x/3.jpg"></li>
      </ul>`;
    expect(collectImageUrls({ limit: 2 })).toHaveLength(2);
    expect(collectImageUrls({ limit: 0 })).toHaveLength(3);
  });

  it('页面里没有图片时返回空数组', () => {
    expect(collectImageUrls({})).toEqual([]);
  });
});

describe('图片文件名', () => {
  it('取 URL 末段', () => {
    expect(imageFileName(IMG, 0)).toBe('2039146-1765283692.png');
  });

  it('拿不到可用末段时按序号兜底，避免覆盖成同一个名字', () => {
    expect(imageFileName('https://x/', 3)).toBe('image-4.jpg');
    expect(imageFileName('https://x/data', 0)).toBe('image-1.jpg');
  });
});
