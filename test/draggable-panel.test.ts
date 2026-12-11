// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clampToViewport, createDraggablePanel, type Point } from '../src/ui/draggable-panel';

/**
 * 拖拽模块是独立可复用的单文件，所以它自己的行为要单独测：
 * 阈值、节流、位置持久化、展开方向、视口夹取。
 */

const SIZE = { width: 48, height: 48 };

function makeRoot(): HTMLElement {
  const root = document.createElement('div');
  root.style.position = 'fixed';
  root.style.left = '0px';
  root.style.top = '0px';
  document.body.append(root);
  return root;
}

function firePointer(target: Element, type: string, x: number, y: number): void {
  const event = new Event(type, { bubbles: true, cancelable: true, composed: true }) as Event & Record<string, unknown>;
  event.clientX = x;
  event.clientY = y;
  event.pointerId = 1;
  event.button = 0;
  event.pointerType = 'touch';
  target.dispatchEvent(event);
}

beforeEach(() => {
  document.body.innerHTML = '';
  window.innerWidth = 800;
  window.innerHeight = 600;
});

describe('视口夹取', () => {
  it('把坐标压进 [0, 视口-尺寸]', () => {
    expect(clampToViewport({ left: -50, top: -20 }, SIZE)).toEqual({ left: 0, top: 0 });
    expect(clampToViewport({ left: 5000, top: 5000 }, SIZE)).toEqual({ left: 752, top: 552 });
  });

  it('视口比元素还小时贴左上，不返回负数', () => {
    expect(clampToViewport({ left: 10, top: 10 }, { width: 2000, height: 2000 })).toEqual({ left: 0, top: 0 });
  });
});

describe('拖动', () => {
  it('位移超过阈值才拖动，并保存最终位置', async () => {
    const root = makeRoot();
    const saved: Point[] = [];
    const onDragEnd = vi.fn();
    const dragger = createDraggablePanel({
      root,
      handles: [root],
      sizeOf: () => SIZE,
      form: () => 'collapsed',
      readPosition: () => null,
      writePosition: (pos) => saved.push(pos),
      onDragEnd,
    });

    firePointer(root, 'pointerdown', 100, 100);
    firePointer(root, 'pointermove', 140, 160);
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    firePointer(root, 'pointerup', 140, 160);

    expect(saved).toHaveLength(1);
    expect(saved[0].left).toBe(40);
    expect(saved[0].top).toBe(60);
    expect(onDragEnd).toHaveBeenCalledTimes(1);
    dragger.dispose();
  });

  it('位移不超过阈值视为点击：不写位置、不回调', () => {
    const root = makeRoot();
    const save = vi.fn();
    const onDragEnd = vi.fn();
    const dragger = createDraggablePanel({
      root,
      handles: [root],
      sizeOf: () => SIZE,
      form: () => 'collapsed',
      readPosition: () => null,
      writePosition: save,
      onDragEnd,
    });

    firePointer(root, 'pointerdown', 100, 100);
    firePointer(root, 'pointermove', 101, 101);
    firePointer(root, 'pointerup', 101, 101);

    expect(save).not.toHaveBeenCalled();
    expect(onDragEnd).not.toHaveBeenCalled();
    dragger.dispose();
  });

  it('disabled 的把手不响应（dispose 之后事件无效）', () => {
    const root = makeRoot();
    const save = vi.fn();
    const dragger = createDraggablePanel({
      root,
      handles: [root],
      sizeOf: () => SIZE,
      form: () => 'collapsed',
      readPosition: () => null,
      writePosition: save,
    });
    dragger.dispose();

    firePointer(root, 'pointerdown', 10, 10);
    firePointer(root, 'pointermove', 90, 90);
    firePointer(root, 'pointerup', 90, 90);

    expect(save).not.toHaveBeenCalled();
  });
});

describe('方向判定', () => {
  function makeHorizontalDragger(save: (pos: Point) => void) {
    const root = makeRoot();
    const dragger = createDraggablePanel({
      root,
      handles: [{ element: root, axis: 'horizontal' }],
      sizeOf: () => SIZE,
      form: () => 'collapsed',
      readPosition: () => null,
      writePosition: save,
    });
    return { root, dragger };
  }

  it('判成水平手势时拖动面板', async () => {
    const saved: Point[] = [];
    const { root, dragger } = makeHorizontalDragger((pos) => saved.push(pos));

    firePointer(root, 'pointerdown', 100, 100);
    firePointer(root, 'pointermove', 160, 110);
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    firePointer(root, 'pointerup', 160, 110);

    expect(saved).toHaveLength(1);
    expect(saved[0].left).toBe(60);
    dragger.dispose();
  });

  it('判成垂直手势时彻底让给内部滚动：不拖、不写位置', () => {
    const saved: Point[] = [];
    const { root, dragger } = makeHorizontalDragger((pos) => saved.push(pos));

    firePointer(root, 'pointerdown', 100, 100);
    // 先垂直移动：判定为垂直后，本次按下不再参与拖动
    firePointer(root, 'pointermove', 104, 160);
    // 即使之后又横向移动，也不该开始拖（否则会和滚动抢手势）
    firePointer(root, 'pointermove', 180, 160);
    firePointer(root, 'pointerup', 180, 160);

    expect(saved).toHaveLength(0);
    dragger.dispose();
  });

  it('两轴都没超过阈值时不动，保持点击语义', () => {
    const saved: Point[] = [];
    const { root, dragger } = makeHorizontalDragger((pos) => saved.push(pos));

    firePointer(root, 'pointerdown', 100, 100);
    firePointer(root, 'pointermove', 102, 102);
    firePointer(root, 'pointerup', 102, 102);

    expect(saved).toHaveLength(0);
    dragger.dispose();
  });

  it('free 模式下垂直方向也能拖（悬浮球）', async () => {
    const root = makeRoot();
    const saved: Point[] = [];
    const dragger = createDraggablePanel({
      root,
      handles: [{ element: root, axis: 'free' }],
      sizeOf: () => SIZE,
      form: () => 'collapsed',
      readPosition: () => null,
      writePosition: (pos) => saved.push(pos),
    });

    firePointer(root, 'pointerdown', 100, 100);
    firePointer(root, 'pointermove', 104, 180);
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    firePointer(root, 'pointerup', 104, 180);

    expect(saved).toHaveLength(1);
    expect(saved[0].top).toBe(80);
    dragger.dispose();
  });
});

describe('展开方向', () => {
  it('球在右下角时朝左上展开', () => {
    const root = makeRoot();
    const dragger = createDraggablePanel({
      root,
      handles: [root],
      sizeOf: () => SIZE,
      form: () => 'collapsed',
      readPosition: () => ({ left: 700, top: 500 }),
      writePosition: () => undefined,
    });

    dragger.restore();
    expect(dragger.openDirection()).toBe('up-left');
    dragger.dispose();
  });

  it('球在左上角时朝右下展开', () => {
    const root = makeRoot();
    const dragger = createDraggablePanel({
      root,
      handles: [root],
      sizeOf: () => SIZE,
      form: () => 'collapsed',
      readPosition: () => ({ left: 0, top: 0 }),
      writePosition: () => undefined,
    });

    dragger.restore();
    expect(dragger.openDirection()).toBe('down-right');
    dragger.dispose();
  });
});

describe('位置恢复', () => {
  it('有保存位置时按它定位', () => {
    const root = makeRoot();
    const dragger = createDraggablePanel({
      root,
      handles: [root],
      sizeOf: () => SIZE,
      form: () => 'collapsed',
      readPosition: () => ({ left: 200, top: 300 }),
      writePosition: () => undefined,
    });

    const placed = dragger.restore();
    expect(placed).toEqual({ left: 200, top: 300 });
    expect(root.style.left).toBe('200px');
    expect(root.style.top).toBe('300px');
    dragger.dispose();
  });

  it('保存位置越界时会被夹回视口内', () => {
    const root = makeRoot();
    const dragger = createDraggablePanel({
      root,
      handles: [root],
      sizeOf: () => SIZE,
      form: () => 'collapsed',
      readPosition: () => ({ left: 5000, top: 5000 }),
      writePosition: () => undefined,
    });

    const placed = dragger.restore();
    expect(placed.left).toBe(752);
    expect(placed.top).toBe(552);
    dragger.dispose();
  });
});
