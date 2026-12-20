/**
 * 入口装配。
 *
 * 只做三件事：注入占位样式、注册并按页面情况挂载悬浮球、留一个「脚本已启动」的痕迹。
 * 下载通道与业务逻辑由后续批次接进来；这里刻意保持极薄，避免它变成第二个大杂烩。
 */
import './components/dock';
import { createGmPost } from './channel/aria2-rpc';
import { ping } from './channel/aria2-tasks';
import { eventName, rootAttr, tag } from './core/brand';
import { DEFAULT_SETTINGS, loadSettings, normalizeInteger, saveSettings } from './core/settings';
import { readJson, writeJson } from './core/storage';
import type { DockElement } from './components/dock';
import { type SettingsDraft, type SettingsElement } from './components/settings';
import './components/settings';
import { type DetailController, mountDetailPanel } from './page/detail';
import { mountListPanel } from './page/list-panel';
import { type CollectionController, mountCollectionPanel } from './page/collection';
import { parsePageContext } from './page/context';
import { ROUTE_POLL_MS, routeKey } from './page/route-key';

/**
 * 悬浮球被站点重渲染抹掉后隔多久重建。
 *
 * 站点一次回退渲染会在极短时间内连删带加，立刻重建只会跟它互相拉扯；
 * 120ms 既躲开这一阵，用户也基本看不出断档。
 */
const DOCK_RECOVER_DELAY_MS = 120;
import { installGuardStyle } from './ui/guard-style';
import { installTokens } from './ui/tokens';

/** 悬浮球位置：存绝对坐标，跨刷新恢复；不存单位，避免不同屏幕密度下换算 */
const DOCK_POSITION_KEY = 'dock-position';
/** 拖动过程里位置一直在变，落盘要防抖，否则一次拖动写几十次存储 */
const POSITION_SAVE_DELAY_MS = 300;

interface DockPosition {
  left: number;
  top: number;
}

function isDockPosition(value: unknown): value is DockPosition {
  const record = value as DockPosition | null;
  return !!record && Number.isFinite(record.left) && Number.isFinite(record.top);
}

/**
 * 页面类型：暂时只看是不是 N 网站点内，后续按视图（详情/列表）再细分。
 *
 * 本地回环地址也放行：预览页要能真跑整条链路（面板、授权、下载通道），
 * 否则每次自测都得登站点手工点一遍。这不改变线上行为。
 */
function isNexusModsPage(): boolean {
  const host = location.hostname;
  return host === 'www.nexusmods.com' || host === 'localhost' || host === '127.0.0.1';
}

/** 恢复用户上次拖到的位置；没存过就保持默认右下角 */
function restoreDockPosition(dock: DockElement): void {
  const saved = readJson<unknown>(DOCK_POSITION_KEY, null);
  if (isDockPosition(saved)) dock.setPosition(saved.left, saved.top);
}

/**
 * 监听拖动结果并防抖落盘。
 *
 * 只注册一次：悬浮球被站点重渲染抹掉后 `mountDock` 会重建、会再调到这里，
 * 每次加一条 document 监听会让落盘回调随重建次数线性增长。
 */
let dockPersistBound = false;
function persistDockPosition(): void {
  if (dockPersistBound) return;
  dockPersistBound = true;
  let timer = 0;
  document.addEventListener(eventName('dock-move'), (event) => {
    const detail = (event as CustomEvent<DockPosition>).detail;
    if (!isDockPosition(detail)) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => writeJson(DOCK_POSITION_KEY, detail), POSITION_SAVE_DELAY_MS);
  });
}

/** 数值字段按允许范围归一，避免用户填 0 或 999 之后行为不可预期 */
function normalizeDraft(draft: SettingsDraft): SettingsDraft {
  return {
    aria2Url: draft.aria2Url.trim(),
    aria2Token: draft.aria2Token.trim(),
    // 归档根目录是 aria2 那台机器上的绝对路径，原样保留首尾空格以外的内容
    archiveRoot: draft.archiveRoot.trim(),
    aria2Connections: normalizeInteger(draft.aria2Connections, DEFAULT_SETTINGS.aria2Connections, 1, 16),
    imageBatchLimit: normalizeInteger(draft.imageBatchLimit, DEFAULT_SETTINGS.imageBatchLimit, 1, 50),
    // 0 是有效值（不限张数），不能用「空则回退默认」那一套
    imageCollectLimit: normalizeInteger(draft.imageCollectLimit, DEFAULT_SETTINGS.imageCollectLimit, 0, 50),
    collectionGapSeconds: normalizeInteger(
      draft.collectionGapSeconds,
      DEFAULT_SETTINGS.collectionGapSeconds,
      1,
      60,
    ),
    imageFolder: Boolean(draft.imageFolder),
  };
}

/**
 * 换页时要摘掉、打开设置时要藏起来的面板元素。
 *
 * 设置面板不在其中：它被摘掉后 mapSettingsPanel 里的引用就成了游离节点，
 * 再点设置只会改一个已经不在文档里的元素，界面毫无反应。
 */
const REPLACED_PANEL_TAGS = [tag('panel'), tag('list-filter-panel')];

/**
 * 设置与文件列表复用同一块位置：打开设置时先把列表藏起来，关掉再放回去。
 * 两者都挂在悬浮球里，用户不用记住两个入口。
 */
function bindSettingsPanel(dock: DockElement): () => void {
  let settingsElement: SettingsElement | null = null;

  /** 当前页面挂着的面板；详情页和列表页各一种，这里一起处理 */
  const panelsOfDock = (): HTMLElement[] =>
    REPLACED_PANEL_TAGS.map((tagName) => dock.querySelector<HTMLElement>(tagName)).filter(
      (element): element is HTMLElement => !!element,
    );

  const showSettings = (visible: boolean): void => {
    if (!settingsElement) {
      settingsElement = document.createElement(tag('settings')) as SettingsElement;
      dock.append(settingsElement);
    }
    settingsElement.fill(normalizeDraft({ ...DEFAULT_SETTINGS, ...loadSettings() }));
    settingsElement.hidden = !visible;
    for (const panel of panelsOfDock()) panel.hidden = visible;
    dock.open();
  };

  dock.addEventListener(eventName('settings-close'), () => showSettings(false));

  // 回填：先收起设置（用户要看到结果），再交给当前页面的面板去扫 aria2 历史。
  // 三种页面各挂各的面板，能回填的不止详情页 —— 谁在就交给谁，都不在就明说，
  // 不要出现「点了按钮、设置收起、什么都没发生」。
  dock.addEventListener(eventName('settings-backfill'), () => {
    showSettings(false);
    const target = currentPanel ?? collectionPanel;
    if (target) {
      void target.backfill();
      return;
    }
    // 列表页只有「有更新」汇总，没有文件列表可标，回填无从落笔：明说，别静默
    const fallback = panelsOfDock()[0];
    if (fallback) {
      fallback.dispatchEvent(
        new CustomEvent(eventName('status'), {
          bubbles: false,
          detail: { text: '回填需要文件列表：请到 mod 详情页或合集页使用', tone: 'error' },
        }),
      );
    }
  });

  // 测试连接：只在设置面板里点，用的是表单里当前填的值（不必先保存）
  dock.addEventListener(eventName('settings-test'), (event) => {
    const draft = normalizeDraft((event as CustomEvent<SettingsDraft>).detail);
    const element = settingsElement;
    if (!element) return;
    if (!draft.aria2Url) {
      element.setTestResult('先填 RPC 地址', 'error');
      return;
    }
    element.setTesting(true);
    element.setTestResult('正在连接…');
    void ping(createGmPost(), { url: draft.aria2Url, token: draft.aria2Token })
      .then((version) => element.setTestResult(`连接成功，aria2 ${version}`, 'ok'))
      .catch((error: unknown) => {
        const message = (error as Error | null)?.message ?? String(error);
        element.setTestResult(message || '连接失败', 'error');
      })
      .finally(() => element.setTesting(false));
  });

  dock.addEventListener(eventName('settings-save'), (event) => {
    const draft = normalizeDraft((event as CustomEvent<SettingsDraft>).detail);
    saveSettings(draft);
    showSettings(false);
    // aria2 状态在面板挂载时探测过，保存后需要刷新页面才会按新地址重判
    for (const panel of panelsOfDock()) {
      panel.dispatchEvent(
        new CustomEvent(eventName('status'), {
          bubbles: false,
          detail: { text: '设置已保存，刷新页面后生效', tone: 'ok' },
        }),
      );
    }
  });

  return () => showSettings(true);
}

/**
 * 把面板挂进悬浮球。
 *
 * 换页时先清掉旧面板：两套面板并存会同时响应工具栏事件、各自轮询 aria2，
 * 表现为重复发送与进度乱跳。
 */
/** 当前面板控制器：设置里的「从 aria2 回填」按钮要用它 */
let currentPanel: DetailController | null = null;
/** 列表页面板的收尾回调：换路由前必须先停掉旧观察器，否则它会继续扫新页面的 DOM */
let listPanelStop: (() => void) | null = null;
/** 合集页面板的收尾回调；它异步取清单，挂上之前可能已经换页了 */
let collectionPanel: CollectionController | null = null;
/** 油猴菜单项只该出现一次：悬浮球重建会重复走到注册处 */
let menuRegistered = false;

/**
 * 按页面类型挂对应面板。
 *
 * 三种页面要的数据完全不同（详情页取文件列表、列表页扫卡片、合集页取清单），
 * 塞进一个组件会让每种页面都背上另外两种的状态与轮询。
 */
function mountPanelInto(dock: DockElement): void {
  listPanelStop?.();
  listPanelStop = null;
  collectionPanel?.stop();
  collectionPanel = null;
  // 详情面板也要收尾：它持有 aria2 订阅与 window 监听，不收就会在换页后继续轮询
  currentPanel?.stop();
  currentPanel = null;
  for (const child of Array.from(dock.children)) {
    if (REPLACED_PANEL_TAGS.includes(child.tagName.toLowerCase())) child.remove();
  }

  const context = parsePageContext(location.href);

  // 列表页只关心「哪些 mod 有更新」，没有文件列表可读，也不需要 aria2
  if (context?.mode === 'list') {
    listPanelStop = mountListPanel(dock).stop;
    return;
  }

  // 合集页要的是合集清单，不是当前 mod 的文件：它连 modId 都没有
  if (context?.mode === 'collection') {
    void mountCollectionPanel(dock)
      .then((controller) => {
        collectionPanel = controller;
      })
      .catch(() => undefined);
    return;
  }

  void mountDetailPanel(dock)
    .then((controller) => {
      currentPanel = controller;
    })
    .catch(() => undefined);
}

/**
 * 站内跳转监听。
 *
 * Next.js 换页走 history.pushState，而 pushState **不会触发 popstate**，
 * 也没有跨版本可靠的路由事件；只能「popstate + 定时比对路由键」两条腿走路。
 * 判定逻辑本身在 page/route-key 里，这里只负责在键变化时重挂。
 */
function currentDock(): DockElement | null {
  return document.querySelector<DockElement>(tag('dock'));
}

/**
 * 看住悬浮球。
 *
 * 站点是客户端渲染，React 回退重渲染会把挂上去的节点连根清掉 —— 只在启动时挂一次，
 * 现象就是「刷新瞬间有、随即消失」。这里观察 <html> 的直接子节点（不含子树，成本极低），
 * 发现悬浮球没了就重建；重建节流到一秒一次，避免与站点渲染互相拉扯。
 */
function guardDock(): void {
  let timer = 0;
  const observer = new MutationObserver(() => {
    if (currentDock()) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (currentDock()) return;
      const dock = mountDock();
      if (dock) mountPanelInto(dock);
    }, DOCK_RECOVER_DELAY_MS);
  });
  observer.observe(document.documentElement, { childList: true });
}

function watchRoute(): void {
  let lastKey = routeKey(parsePageContext(location.href));

  const check = (): void => {
    // 悬浮球被站点重渲染抹掉时，轮询这一路也要能把它接回来（MutationObserver 之外的兜底）
    const dock = currentDock();
    if (!dock) {
      const rebuilt = mountDock();
      if (rebuilt) {
        lastKey = routeKey(parsePageContext(location.href));
        mountPanelInto(rebuilt);
      }
      return;
    }
    const nextKey = routeKey(parsePageContext(location.href));
    if (nextKey === lastKey) return;
    lastKey = nextKey;
    mountPanelInto(dock);
  };

  window.addEventListener('popstate', check);
  window.setInterval(check, ROUTE_POLL_MS);
}

/**
 * 建悬浮球外壳。幂等：已经有了就直接返回，不重复建。
 *
 * 只负责外壳与设置入口，不挂面板、不起轮询 —— 那两件事由 start()/看护逻辑负责，
 * 否则被站点抹掉后重建时会把定时器越叠越多。
 */
function mountDock(): DockElement | null {
  if (!isNexusModsPage()) return null;
  const existing = currentDock();
  if (existing) return existing;

  const dock = document.createElement(tag('dock')) as DockElement;
  restoreDockPosition(dock);
  // 必须挂 <html> 而不是 <body>：N 网是 Next.js 应用，React 回退重渲染会把 body
  // 下的内容整棵换掉（实测浮动栏 48ms 内就会消失）；html 的直接子节点不在 React 管辖范围。
  document.documentElement.append(dock);
  persistDockPosition();
  const openSettings = bindSettingsPanel(dock);
  // 面板工具条上的设置入口会冒泡到悬浮球这一层，这里统一处理，
  // 免得面板组件自己要知道设置面板放在哪
  dock.addEventListener(eventName('toolbar'), (event) => {
    const tool = (event as CustomEvent<{ tool?: string }>).detail?.tool;
    if (tool === 'settings') openSettings();
  });
  document.documentElement.setAttribute(rootAttr('booted'), '1');

  if (typeof GM_registerMenuCommand === 'function' && !menuRegistered) {
    // 只注册一次：悬浮球重建会再走到这里，重复注册会让脚本管理器菜单里出现多条同名项
    menuRegistered = true;
    GM_registerMenuCommand('Nexus Mods 下载增强：设置', openSettings);
  }

  return dock;
}

function start(): void {
  const dock = mountDock();
  if (!dock) return;
  // 按页面类型挂面板：详情页是文件列表，列表页是本页可更新汇总，合集页是清单
  mountPanelInto(dock);
  // 站内跳转不刷新页面：订阅路由键变化，换页时重挂面板；顺带兜底重建被抹掉的悬浮球
  watchRoute();
  guardDock();
}

function boot(): void {
  installTokens();
  installGuardStyle();
  // 面板挂载是异步的（要取数据），但启动本身不该等它：出错也不影响悬浮球可用
  start();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
