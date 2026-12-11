// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
// 副作用导入：只写 `import type` 会被编译器擦掉，自定义元素就永远不会注册
import '../src/components/panel';
import type { FileRowElement } from '../src/components/file-row';
import type { PanelElement } from '../src/components/panel';
import { eventName, tag } from '../src/core/brand';

const ROW_TAG = tag('file-row');
const PANEL_TAG = tag('panel');

function createRow(info: Parameters<FileRowElement['setInfo']>[0]): FileRowElement {
  const row = document.createElement(ROW_TAG) as FileRowElement;
  document.body.append(row);
  row.setInfo(info);
  return row;
}

function createPanel(files: Parameters<PanelElement['setFiles']>[0]): PanelElement {
  const panel = document.createElement(PANEL_TAG) as PanelElement;
  document.body.append(panel);
  panel.setFiles(files);
  return panel;
}

function shadowQuery<T extends Element>(host: HTMLElement, selector: string): T | null {
  return host.shadowRoot?.querySelector(selector) as T | null;
}

const SAMPLE = [
  { fileId: '2091', name: 'Mods', version: '1', sizeLabel: '18.0MB' },
  { fileId: '2092', name: 'Character Anti Censorship', version: '1', sizeLabel: '149.1KB', downloaded: true },
];

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('file-row 组件', () => {
  it('已注册且标签名合法', () => {
    expect(ROW_TAG).toContain('-');
    expect(customElements.get(ROW_TAG)).toBeDefined();
  });

  it('setInfo 渲染名称、版本与体积', () => {
    const row = createRow(SAMPLE[0]);
    expect(shadowQuery(row, '.name')?.textContent).toBe('Mods');
    expect(shadowQuery(row, '.version')?.textContent).toBe('v1');
    expect(shadowQuery(row, '.size')?.textContent).toBe('18.0MB');
  });

  it('点「一键下载」派发浏览器通道事件，且事件能穿出 shadow', () => {
    const row = createRow(SAMPLE[0]);
    const listener = vi.fn();
    document.addEventListener(eventName('file-download'), listener);

    shadowQuery<HTMLButtonElement>(row, 'button.download')?.click();

    expect(listener).toHaveBeenCalledTimes(1);
    const received = listener.mock.calls[0][0] as CustomEvent<{ channel: string }>;
    expect(received.detail.channel).toBe('browser');
    expect(received.composed).toBe(true);
  });

  it('点「→ aria2」派发 aria2 通道事件', () => {
    // aria2 连得上时按钮才可点：连不上是置灰的（置灰的按钮点不出事件，这正是期望行为）
    const row = createRow({ ...SAMPLE[0], aria2State: 'ready' });
    const listener = vi.fn();
    document.addEventListener(eventName('file-download'), listener);

    shadowQuery<HTMLButtonElement>(row, 'button.aria2')?.click();

    expect((listener.mock.calls[0][0] as CustomEvent<{ channel: string }>).detail.channel).toBe('aria2');
  });

  it('已下载：显示徽章并禁用下载按钮', () => {
    const row = createRow(SAMPLE[1]);
    const badge = shadowQuery<HTMLElement>(row, '.badge');
    expect(row.getAttribute('state')).toBe('done');
    expect(badge?.hidden).toBe(false);
    expect(shadowQuery<HTMLButtonElement>(row, 'button.download')?.disabled).toBe(true);
  });

  it('下载中：显示进度区、两个按钮都禁用', () => {
    const row = createRow(SAMPLE[0]);
    row.setAttribute('state', 'downloading');
    expect(shadowQuery<HTMLElement>(row, '.progress')?.hidden).toBe(false);
    expect(shadowQuery<HTMLButtonElement>(row, 'button.download')?.disabled).toBe(true);
    expect(shadowQuery<HTMLButtonElement>(row, 'button.aria2')?.disabled).toBe(true);
  });

  it('setProgress 更新条宽与文案，并夹在 0-100 之间', () => {
    const row = createRow(SAMPLE[0]);
    row.setAttribute('state', 'downloading');
    row.setProgress(42, '17.8MB / 18.0MB · 99%');
    expect(shadowQuery<HTMLElement>(row, '.bar > i')?.style.width).toBe('42%');
    expect(shadowQuery(row, '.pct')?.textContent).toBe('17.8MB / 18.0MB · 99%');

    row.setProgress(150, '超了');
    expect(shadowQuery<HTMLElement>(row, '.bar > i')?.style.width).toBe('100%');
  });

  it('正在下载的行：外层重渲染不会把行内进度冲掉', () => {
    // 实际现象：切小窗/刷新列表/探测结果回来都会让外层重渲染，
    // 状态一旦被覆盖回 idle，进度条当场消失
    const row = createRow(SAMPLE[0]);
    row.setAttribute('state', 'downloading');
    row.setProgress(40, '4MB / 10MB · 40%');

    row.setInfo({ ...SAMPLE[0] });

    expect(row.getAttribute('state')).toBe('downloading');
    expect(shadowQuery<HTMLElement>(row, '.progress')?.hidden).toBe(false);
    expect(shadowQuery<HTMLElement>(row, '.bar > i')?.style.width).toBe('40%');
  });

  it('进度条颜色随百分比变化（红→黄→绿），不是固定色', () => {
    const row = createRow(SAMPLE[0]);
    const bar = shadowQuery<HTMLElement>(row, '.bar > i');

    row.setProgress(5, '');
    const early = bar?.style.background ?? '';
    row.setProgress(95, '');
    const late = bar?.style.background ?? '';

    expect(early).toContain('hsl');
    expect(late).toContain('hsl');
    expect(early).not.toBe(late);
  });

  it('完成后再渲染，进度条收起、徽章亮起', () => {
    const row = createRow(SAMPLE[0]);
    row.setAttribute('state', 'downloading');
    row.setProgress(100, '完成');

    row.setInfo({ ...SAMPLE[0], downloaded: true });

    expect(row.getAttribute('state')).toBe('done');
    expect(shadowQuery<HTMLElement>(row, '.progress')?.hidden).toBe(true);
    expect(shadowQuery<HTMLElement>(row, '.badge')?.hidden).toBe(false);
  });

  it('没配 aria2 时按钮直接不显示（不让用户点了才知道）', () => {
    const row = createRow({ ...SAMPLE[0], aria2State: 'hidden' });
    expect(shadowQuery<HTMLButtonElement>(row, 'button.aria2')?.hidden).toBe(true);
  });

  it('配了 aria2 但连不上：按钮置灰并说明原因', () => {
    const row = createRow({ ...SAMPLE[0], aria2State: 'offline' });
    const button = shadowQuery<HTMLButtonElement>(row, 'button.aria2');
    expect(button?.hidden).toBe(false);
    expect(button?.disabled).toBe(true);
    expect(button?.title).toContain('连不上');
  });

  it('aria2 可用时按钮正常，且探测结果变化会刷新状态', () => {
    const row = createRow({ ...SAMPLE[0], aria2State: 'ready' });
    const button = shadowQuery<HTMLButtonElement>(row, 'button.aria2');
    expect(button?.hidden).toBe(false);
    expect(button?.disabled).toBe(false);
    expect(button?.title).toBe('');

    // 探测结果回来时外层只改属性，按钮要跟着变
    row.setInfo({ ...SAMPLE[0], aria2State: 'offline' });
    expect(button?.disabled).toBe(true);
  });

  it('从文档移除后点击不再派发事件', () => {
    const row = createRow(SAMPLE[0]);
    const listener = vi.fn();
    document.addEventListener(eventName('file-download'), listener);
    const button = shadowQuery<HTMLButtonElement>(row, 'button.download');
    row.remove();
    button?.click();
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('panel 组件', () => {
  it('按文件列表渲染对应行数', () => {
    const panel = createPanel(SAMPLE);
    expect(panel.shadowRoot?.querySelectorAll(ROW_TAG).length).toBe(2);
  });

  it('重复 setFiles 复用同一行实例（进度与焦点不被重建冲掉）', () => {
    const panel = createPanel(SAMPLE);
    const firstRow = panel.rowOf('2091');
    panel.setFiles(SAMPLE);
    expect(panel.rowOf('2091')).toBe(firstRow);
  });

  it('文件列表变短时移除多余的行', () => {
    const panel = createPanel(SAMPLE);
    panel.setFiles([SAMPLE[0]]);
    expect(panel.shadowRoot?.querySelectorAll(ROW_TAG).length).toBe(1);
    expect(panel.rowOf('2092')).toBeUndefined();
  });

  it('把行事件转发成带 fileId 的面板事件', () => {
    const panel = createPanel(SAMPLE.map((file) => ({ ...file, aria2State: 'ready' as const })));
    const listener = vi.fn();
    document.addEventListener(eventName('download'), listener);

    shadowQuery<HTMLButtonElement>(panel.rowOf('2092') as HTMLElement, 'button.aria2')?.click();

    expect(listener).toHaveBeenCalledTimes(1);
    const received = listener.mock.calls[0][0] as CustomEvent<{ fileId: string; channel: string }>;
    expect(received.detail.fileId).toBe('2092');
    expect(received.detail.channel).toBe('aria2');
  });

  it('空列表时显示空态', () => {
    const panel = createPanel([]);
    expect(shadowQuery<HTMLElement>(panel, '.empty')?.hidden).toBe(false);
  });

  it('汇总文案由外层给', () => {
    const panel = createPanel(SAMPLE);
    panel.setSummary('2 个文件（已下载 1）');
    expect(shadowQuery(panel, '.summary')?.textContent).toBe('2 个文件（已下载 1）');
  });

  it('账号胶囊：没登录显示「未登录」，有名字时打上已登录标记', () => {
    const panel = createPanel(SAMPLE);
    const account = shadowQuery<HTMLElement>(panel, '.account');
    expect(account?.textContent).toBe('未登录');
    expect(account?.getAttribute('data-login')).toBeNull();

    panel.setAccount('fluquormyosotis');
    expect(account?.textContent).toBe('fluquormyosotis');
    expect(account?.getAttribute('data-login')).toBe('yes');
  });

  it('目录授权状态：未授权与已授权两种显示', () => {
    const panel = createPanel(SAMPLE);
    const auth = shadowQuery<HTMLElement>(panel, '.auth');
    expect(auth?.textContent).toBe('未授权目录');

    panel.setAuthState({ authorized: true, folder: 'Snowbreak/Mod A' });
    expect(auth?.textContent).toContain('Snowbreak/Mod A');
    expect(auth?.getAttribute('data-ok')).toBe('yes');
  });

  it('aria2 不可用时「图片→aria2」按钮禁用', () => {
    const panel = createPanel(SAMPLE);
    const button = shadowQuery<HTMLButtonElement>(panel, 'button[data-tool="images-aria2"]');
    expect(button?.disabled).toBe(true);
    panel.setAria2Ready(true);
    expect(button?.disabled).toBe(false);
  });

  it('工具条点击只上报动作，不自己执行业务', () => {
    const panel = createPanel(SAMPLE);
    const listener = vi.fn();
    document.addEventListener(eventName('toolbar'), listener);

    shadowQuery<HTMLButtonElement>(panel, 'button[data-tool="refresh"]')?.click();
    shadowQuery<HTMLButtonElement>(panel, 'button[data-tool="images"]')?.click();

    expect(listener).toHaveBeenCalledTimes(2);
    const tools = listener.mock.calls.map((call) => (call[0] as CustomEvent<{ tool: string }>).detail.tool);
    expect(tools).toEqual(['refresh', 'images']);
  });

  it('齿轮按钮上报 settings，交给外层决定设置面板放哪', () => {
    const panel = createPanel(SAMPLE);
    const listener = vi.fn();
    document.addEventListener(eventName('toolbar'), listener);

    shadowQuery<HTMLButtonElement>(panel, '.gear')?.click();

    expect(listener).toHaveBeenCalledTimes(1);
    expect((listener.mock.calls[0][0] as CustomEvent<{ tool: string }>).detail.tool).toBe('settings');
  });
});
