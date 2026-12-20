// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { tag } from '../src/core/brand';
import { UpdatePanelElement } from '../src/components/update-panel';

/**
 * 列表页「有更新」面板里的标题链接。
 *
 * 点击时不能把当前的 mod 列表冲掉 —— 用户是在列表里逐个看「哪些有更新」，
 * 点一条只是想开一个详情看，列表本身要留在原地。
 * 用 <a target="_blank"> 而不是 GM_openInTab：这是用户手势触发的链接，
 * 不会被弹窗拦截；保留 href 还能右键新标签打开与复制地址。
 */
describe('更新项链接', () => {
  it('在新标签打开，且不把 opener 传给新页面', () => {
    if (!customElements.get(tag('update-panel'))) {
      customElements.define(tag('update-panel'), UpdatePanelElement);
    }
    const panel = document.createElement(tag('update-panel')) as UpdatePanelElement;
    document.body.append(panel);

    panel.setResult({
      total: 1,
      downloaded: 1,
      updates: [
        {
          modId: 159,
          title: 'Sample Updated Outfit',
          updatedAt: '2025-11-06T09:55:03.000Z',
          category: 'Outfits',
          url: 'https://www.nexusmods.com/samplegame/mods/159',
        },
      ],
    });

    const root = panel.shadowRoot as ShadowRoot;
    const anchor = root.querySelector('a.item') as HTMLAnchorElement;
    expect(anchor.href).toBe('https://www.nexusmods.com/samplegame/mods/159');
    expect(anchor.target).toBe('_blank');
    expect(anchor.rel).toContain('noopener');
    expect(anchor.rel).toContain('noreferrer');
  });
});
