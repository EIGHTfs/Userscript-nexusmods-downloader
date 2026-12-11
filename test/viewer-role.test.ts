// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { pickViewer, pickViewerName, pickViewerRoleText, roleOf } from '../src/page/viewer';
import { tag } from '../src/core/brand';
import '../src/components/panel';
import type { PanelElement } from '../src/components/panel';

/**
 * 身份识别：站点文案有 Member / Premium Member / Supporter / Author 多种变体，
 * 归四档时用「包含」而不是全等，且 premium 优先于 author（组合身份很常见）。
 */

describe('身份归档', () => {
  it('四种档位各自识别', () => {
    expect(roleOf('Member')).toBe('member');
    expect(roleOf('Supporter')).toBe('supporter');
    expect(roleOf('Premium Member')).toBe('premium');
    expect(roleOf('Author')).toBe('author');
  });

  it('大小写与前后空白不影响判定', () => {
    expect(roleOf('  PREMIUM MEMBER  ')).toBe('premium');
    expect(roleOf('supporter')).toBe('supporter');
  });

  it('组合身份按优先级：premium 压过 author', () => {
    expect(roleOf('Premium Author')).toBe('premium');
  });

  it('认不出的一律归到 member（不抛错、不留空档）', () => {
    expect(roleOf('')).toBe('member');
    expect(roleOf('Something Else')).toBe('member');
    expect(roleOf(undefined as unknown as string)).toBe('member');
  });
});

describe('从页面取账号信息', () => {
  function renderUser(name: string, role: string): void {
    document.body.innerHTML = `
      <div class="user-profile-menu-username" title="${name}">${name.slice(0, 3)}…</div>
      <div class="user-profile-menu-role">${role}</div>
    `;
  }

  it('用户名优先取 title（文本可能被截断）', () => {
    renderUser('fluquormyosotis', 'Premium Member');
    expect(pickViewerName()).toBe('fluquormyosotis');
  });

  it('没有 title 时退回文本', () => {
    document.body.innerHTML = `<div class="user-profile-menu-username">plain-name</div>`;
    expect(pickViewerName()).toBe('plain-name');
  });

  it('未登录时两项都是空值，界面据此显示「未登录」', () => {
    document.body.innerHTML = '';
    expect(pickViewerName()).toBe('');
    expect(pickViewerRoleText()).toBe('');
    expect(pickViewer()).toEqual({ name: '', role: 'member' });
  });

  it('一次取齐名字与档位', () => {
    renderUser('fluquormyosotis', 'Supporter');
    expect(pickViewer()).toEqual({ name: 'fluquormyosotis', role: 'supporter' });
  });
});

describe('徽章配色档位', () => {
  function makePanel(): PanelElement {
    document.body.innerHTML = '';
    const panel = document.createElement(tag('panel')) as PanelElement;
    document.body.append(panel);
    return panel;
  }

  it('登录后写入 data-role，配色交给 CSS', () => {
    const panel = makePanel();
    panel.setAccount('fluquormyosotis', 'premium');

    const account = panel.shadowRoot?.querySelector('.account') as HTMLElement;
    expect(account.textContent).toBe('fluquormyosotis');
    expect(account.getAttribute('data-role')).toBe('premium');
    expect(account.getAttribute('data-login')).toBe('yes');
  });

  it('未登录时不写 data-role（避免沿用上一个账号的颜色）', () => {
    const panel = makePanel();
    panel.setAccount('someone', 'author');
    panel.setAccount('');

    const account = panel.shadowRoot?.querySelector('.account') as HTMLElement;
    expect(account.textContent).toBe('未登录');
    expect(account.hasAttribute('data-role')).toBe(false);
    expect(account.hasAttribute('data-login')).toBe(false);
  });

  it('四档都落到对应的配色选择器上', () => {
    const panel = makePanel();
    const account = panel.shadowRoot?.querySelector('.account') as HTMLElement;
    for (const role of ['member', 'supporter', 'premium', 'author'] as const) {
      panel.setAccount('someone', role);
      expect(account.getAttribute('data-role')).toBe(role);
    }
  });
});
