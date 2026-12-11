/**
 * 可拖动浮层：拖拽 + 位置记忆 + 视口夹取 + 展开方向自适应。
 *
 * 单文件、零依赖（存储与尺寸都由外部注入），任何浮层都能直接拿去用。
 *
 * 四条实现要点（每条都对应一个具体的手感/正确性问题）：
 *
 * 1. **拖动期间只写 transform，松手才落 left/top**。
 *    每帧改 left/top 会让浏览器重排整页（页面上有几百 KB 的列表与游戏截图），
 *    手感明显发滞；transform 只走合成层。
 * 2. **rAF 节流**：pointermove 只累积目标坐标，同一帧最多写一次样式。
 *    触屏一秒能来上百个 move 事件，直接写会白烧一整帧。
 * 3. **按当前形态夹取**：收起时只有球那么大，展开时是整块面板。
 *    拿展开尺寸去夹球，会让球只能在角落一小块区域活动。
 * 4. **展开方向朝视口中心**：靠右向左长、靠下向上长。
 *    写死方向必然有一半位置放不下（球在右下角时向下展开直接出屏）。
 */

export interface Point {
  left: number;
  top: number;
}

export type PanelForm = 'collapsed' | 'expanded';

/** 把手的拖动方向策略 */
export type DragAxisMode = 'free' | 'horizontal';

export interface HandleSpec {
  element: HTMLElement;
  /**
   * free（默认）：任意方向都拖动，用于悬浮球这类纯把手。
   * horizontal：只有判定为水平手势才拖，垂直手势让给内部滚动 ——
   *   面板里装着可滚动列表，两者必须分开，否则要么拖不动、要么滚不了。
   */
  axis?: DragAxisMode;
}

export interface DraggablePanelOptions {
  /** 被拖动的定位元素（position: fixed） */
  root: HTMLElement;
  /**
   * 可拖的把手。可以只给元素，也可以带 axis 指定方向策略。
   * 空值会被忽略，调用方不必判空。
   */
  handles: Array<HandleSpec | HTMLElement | null | undefined>;
  /** 某个形态下的盒子尺寸（用于夹取），由调用方从自己的尺寸常量里算 */
  sizeOf: (form: PanelForm) => { width: number; height: number };
  /** 当前形态 */
  form: () => PanelForm;
  /** 读上次保存的位置；没有返回 null */
  readPosition: () => Point | null;
  /** 保存位置（只存锚点，也就是收起态的位置） */
  writePosition: (pos: Point) => void;
  /**
   * 一次真正的拖动结束后回调。
   *
   * 拖动完成时浏览器还会补发一次 click；把手若是按钮（悬浮球），
   * 那次 click 会把面板开出来。调用方据此在短时间内忽略 click。
   */
  onDragEnd?: (pos: Point) => void;
  /**
   * 拖动过程中回调（每帧一次，已节流）。
   *
   * 给「需要跟着一起移动的附属浮层」用：主元素走 transform 时，
   * 附属层如果只在松手后才重定位，拖动期间就会看起来漂在原地。
   */
  onDragMove?: (pos: Point) => void;
  /** 真正进入拖动（超过阈值）那一刻回调，用于记录起点 */
  onDragStart?: () => void;
  /** 把手内部的交互控件不该触发拖动 */
  noDragSelector?: string;
  /**
   * 自定义夹取。
   *
   * 默认按 `sizeOf` 给的盒子把 root 夹在视口内；但「展开的面板相对 root 向哪边长」
   * 会改变有效区域（例如面板向左上展开时，root 太靠左会让面板溢出），
   * 这类浮层可以注入自己的夹取实现。
   */
  clamp?: (pos: Point, form: PanelForm) => Point;
}

export interface DraggablePanelHandle {
  /** 按保存的位置恢复；没有记录就用当前位置 */
  restore: () => Point;
  /** 形态切换后重新定位，并重新判断展开方向 */
  placeForForm: (form: PanelForm) => Point;
  /** 视口变化时重新夹一次，避免被挤出屏幕 */
  clampIntoView: () => Point | null;
  /** 当前展开方向，形如 up-left / down-right */
  openDirection: () => string;
  dispose: () => void;
}

/** 超过这个位移（px）才算拖动；之内视为点击/手抖 */
const DRAG_THRESHOLD = 4;

/** 默认不触发拖动的元素：拖按钮会变成「按不住」 */
const DEFAULT_NO_DRAG = 'button, select, input, textarea, option, a';

export function clampToViewport(pos: Point, box: { width: number; height: number }): Point {
  const maxLeft = Math.max(0, window.innerWidth - box.width);
  const maxTop = Math.max(0, window.innerHeight - box.height);
  return {
    left: Math.min(Math.max(0, pos.left), maxLeft),
    top: Math.min(Math.max(0, pos.top), maxTop),
  };
}

/** 单帧只写一次样式的调度器：同一帧内多次 queue 只落一次 */
function createScheduler(write: (pos: Point) => void) {
  let pending: Point | null = null;
  let frame = 0;

  const flush = (): void => {
    frame = 0;
    if (!pending) return;
    const next = pending;
    pending = null;
    write(next);
  };

  return {
    queue(pos: Point): void {
      pending = pos;
      if (!frame) frame = requestAnimationFrame(flush);
    },
    flushNow(): void {
      if (frame) {
        cancelAnimationFrame(frame);
        flush();
      }
    },
  };
}

/** 拖动会话需要的上下文：全部由 createDraggablePanel 注入，便于单独测试与拆分 */
interface DragSessionContext {
  root: HTMLElement;
  noDragSelector: string;
  clamp: (pos: Point, form: PanelForm) => Point;
  basePosOf: () => Point;
  /** 把坐标落成 left/top（会触发布局） */
  writeStyle: (pos: Point) => Point;
  /** 顺序推算：先夹取、再按相对起点做 transform */
  writeTransform: (pos: Point, basePos: Point) => Point;
  queue: (pos: Point) => void;
  flush: () => void;
  axisOf: (current: HTMLElement | null) => DragAxisMode;
  onStart?: () => void;
  onEnd?: (pos: Point) => void;
}

/** 一次按下到松手的拖动过程 */
interface DragSession {
  down: (event: PointerEvent) => void;
  move: (event: PointerEvent) => void;
  end: () => void;
  isDragging: () => boolean;
  isTracking: () => boolean;
  /** 拖动中渲染一帧：内部记住按下时的起点，外部不该自己算位移 */
  renderDrag: (pos: Point) => Point | null;
}

/**
 * 按下 → 移动 → 松手的状态机。
 *
 * 从主流程里拆出来是为了让它自己聚焦在三件事上：阈值判定、方向判定、松手提交。
 * 主流程只负责装配与定位。
 */
function createDragSession(ctx: DragSessionContext): DragSession {
  let basePos: Point | null = null;
  let dragging = false;
  let dragFrom: {
    x: number;
    y: number;
    id: number;
    active: boolean;
    axis: DragAxisMode;
    /** 判成垂直手势后，本次按下彻底让给内部滚动，不再参与拖动 */
    abandoned: boolean;
  } | null = null;

  function down(event: PointerEvent): void {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const current = event.currentTarget as HTMLElement | null;
    const target = (event.composedPath?.()[0] ?? event.target) as HTMLElement | null;
    // 把手自己可能就是按钮（悬浮球），它必须能拖；内部其他控件不拖
    const selfHandle = current?.dataset?.dragHandle === 'self';
    if (!selfHandle && target?.closest?.(ctx.noDragSelector)) return;

    basePos = ctx.basePosOf();
    dragFrom = {
      x: event.clientX,
      y: event.clientY,
      id: event.pointerId,
      active: false,
      axis: ctx.axisOf(current),
      abandoned: false,
    };
    try {
      current?.setPointerCapture(event.pointerId);
    } catch {
      // 部分环境不支持指针捕获：靠事件冒泡也能工作
    }
  }

  function move(event: PointerEvent): void {
    if (!dragFrom || event.pointerId !== dragFrom.id || !basePos) return;
    if (dragFrom.abandoned) return;

    const totalDx = event.clientX - dragFrom.x;
    const totalDy = event.clientY - dragFrom.y;

    if (!dragFrom.active) {
      const horizontal = Math.abs(totalDx);
      const vertical = Math.abs(totalDy);
      // 两轴都没超过阈值就不动作（保持点击语义）
      if (Math.max(horizontal, vertical) < DRAG_THRESHOLD) return;
      if (dragFrom.axis === 'horizontal' && horizontal <= vertical) {
        // 判成垂直手势：这次按下交给内部列表滚动，绝不 preventDefault
        dragFrom.abandoned = true;
        return;
      }
      dragFrom.active = true;
      dragging = true;
      ctx.root.classList.add('is-dragging');
      ctx.onStart?.();
      // 判定成拖动后才阻止默认行为，否则一开始就拦会把列表滚动彻底废掉
      if (event.cancelable) event.preventDefault();
    }

    ctx.queue({ left: basePos.left + totalDx, top: basePos.top + totalDy });
  }

  function end(): void {
    if (!dragFrom) return;
    const wasActive = dragFrom.active;
    dragFrom = null;
    ctx.root.classList.remove('is-dragging');

    // 没超过阈值 ⇒ 这是一次点击：不写位置、不落盘
    if (!wasActive) {
      dragging = false;
      return;
    }

    ctx.flush();
    dragging = false;
    // 松手时按 dataset 里记录的最终坐标提交（拖动期间写的是 transform，不读布局）
    const left = Number(ctx.root.dataset.dragLeft);
    const top = Number(ctx.root.dataset.dragTop);
    const next = ctx.writeStyle(Number.isFinite(left) && Number.isFinite(top) ? { left, top } : ctx.basePosOf());
    ctx.onEnd?.(next);
  }

  /** 位移必须相对「按下时」的起点算，用当前位置会累加出漂移 */
  function renderDrag(pos: Point): Point | null {
    if (!dragging || !basePos) return null;
    return ctx.writeTransform(pos, basePos);
  }

  return {
    down,
    move,
    end,
    isDragging: () => dragging,
    isTracking: () => dragFrom !== null,
    renderDrag,
  };
}

/** 按把手位置决定展开方向：朝视口中心长，保证任何位置都放得下 */
function computeOpenDirection(anchor: Point, fabSize: { width: number; height: number }): string {
  const centerX = anchor.left + fabSize.width / 2;
  const centerY = anchor.top + fabSize.height / 2;
  const openLeft = centerX >= window.innerWidth / 2;
  const openUp = centerY >= window.innerHeight / 2;
  return `${openUp ? 'up' : 'down'}-${openLeft ? 'left' : 'right'}`;
}

export function createDraggablePanel(options: DraggablePanelOptions): DraggablePanelHandle {
  const { root } = options;
  const noDragSelector = options.noDragSelector ?? DEFAULT_NO_DRAG;
  const specs: HandleSpec[] = options.handles
    .filter((item): item is HandleSpec | HTMLElement => Boolean(item))
    .map((item) => ('element' in item ? item : { element: item }));

  /** 夹取：外部给了就用外部的（有效区域可能比 root 自身大/小） */
  function clamp(pos: Point, form: PanelForm): Point {
    if (options.clamp) return options.clamp(pos, form);
    return clampToViewport(pos, options.sizeOf(form));
  }

  /** 落 left/top（会触发布局，只在松手/恢复/窗口变化时调用） */
  function writeStyle(pos: Point, form = options.form()): Point {
    const next = clamp(pos, form);
    root.style.transform = '';
    root.style.left = `${Math.round(next.left)}px`;
    root.style.top = `${Math.round(next.top)}px`;
    // 用 left/top 定位后必须解除 right/bottom，否则两套定位同时生效会打架
    root.style.right = 'auto';
    root.style.bottom = 'auto';
    rememberPos(next);
    return next;
  }

  /** 把已落定的坐标记进 dataset：松手时按它提交，不必再读布局 */
  function rememberPos(pos: Point): void {
    root.dataset.dragLeft = String(Math.round(pos.left));
    root.dataset.dragTop = String(Math.round(pos.top));
  }

  function currentPos(): Point {
    const rect = root.getBoundingClientRect();
    return { left: rect.left, top: rect.top };
  }

  /** 拖动中只写 transform：合成层、不重排，这是「跟手」的关键 */
  function writeTransform(pos: Point, basePos: Point): Point {
    const next = clamp(pos, options.form());
    const dx = next.left - basePos.left;
    const dy = next.top - basePos.top;
    root.style.transform = `translate3d(${Math.round(dx)}px, ${Math.round(dy)}px, 0)`;
    rememberPos(next);
    return next;
  }

  const session = createDragSession({
    root,
    noDragSelector,
    clamp,
    basePosOf: currentPos,
    writeStyle,
    writeTransform,
    queue: (pos) => scheduler.queue(pos),
    flush: () => scheduler.flushNow(),
    axisOf: (current) => (current?.dataset?.dragAxis === 'horizontal' ? 'horizontal' : 'free'),
    onStart: options.onDragStart,
    onEnd: (pos) => {
      options.writePosition(pos);
      options.onDragEnd?.(pos);
    },
  });

  const scheduler = createScheduler((pos) => {
    const next = session.renderDrag(pos);
    if (next) {
      // 通知附属浮层跟着动：它若只在松手后重定位，拖动期间就会漂在原地
      options.onDragMove?.(next);
      return;
    }
    writeStyle(pos);
  });

  for (const spec of specs) {
    // 方向策略写在 data 属性上：监听器每个把手只挂一份，按下时读当前把手
    if (spec.axis) spec.element.dataset.dragAxis = spec.axis;
    spec.element.addEventListener('pointerdown', session.down as EventListener);
    spec.element.addEventListener('pointermove', session.move as EventListener);
    spec.element.addEventListener('pointerup', session.end);
    spec.element.addEventListener('pointercancel', session.end);
  }

  function clampIntoView(): Point | null {
    if (root.hidden || session.isTracking()) return null;
    return writeStyle(currentPos());
  }

  const onResize = (): void => {
    clampIntoView();
  };
  window.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', onResize);

  return {
    restore: () => placeForForm(options.form()),
    placeForForm,
    clampIntoView,
    openDirection: () => String(root.dataset.openDir || 'up-left'),
    dispose(): void {
      for (const spec of specs) {
        spec.element.removeEventListener('pointerdown', session.down as EventListener);
        spec.element.removeEventListener('pointermove', session.move as EventListener);
        spec.element.removeEventListener('pointerup', session.end);
        spec.element.removeEventListener('pointercancel', session.end);
      }
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
      scheduler.flushNow();
    },
  };

  function placeForForm(form: PanelForm): Point {
    const saved = options.readPosition();
    const anchor = saved ?? currentPos();
    // 方向始终按锚点算：用户可能拖过位置再展开
    root.dataset.openDir = computeOpenDirection(anchor, options.sizeOf('collapsed'));
    return writeStyle(anchor, form);
  }
}

/**
 * 折叠/展开动效：用 grid 的 `0fr → 1fr`。
 *
 * `height: auto` 无法 transition，而写死高度既要猜内容高度、又会因内容变化失效。
 * grid 轨道从 0fr 到 1fr 能让高度平滑归零，且不需要知道具体高度。
 * 用法：外层 grid 容器 + 单个内层子元素（min-height:0 + overflow:hidden）。
 */
export const COLLAPSE_MOTION_CSS = `
  .collapse-shell {
    display: grid;
    grid-template-rows: 1fr;
    transition: grid-template-rows 220ms ease, opacity 180ms ease;
  }
  .collapse-shell > .collapse-inner {
    min-height: 0;
    overflow: hidden;
  }
  [data-collapsed="true"] > .collapse-shell {
    grid-template-rows: 0fr;
    opacity: 0;
  }
`;
