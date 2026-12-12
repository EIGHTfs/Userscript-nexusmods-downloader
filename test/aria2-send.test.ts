import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSender } from '../src/channel/aria2-send';
import type { HttpPost } from '../src/channel/aria2-rpc';

/**
 * 发送器的两条核心行为：
 *   - watch 用轮询推进度，终态自动停，单次查询失败不停
 *   - send 把归档目录与落盘名正确带到 aria2
 */

const CONFIG = { url: 'http://aria2.local:6800/jsonrpc', token: '' };

interface StubTask {
  gid: string;
  status: string;
  completedLength?: number;
  totalLength?: number;
}

/** 按调用序号返回预设任务；返回 null 表示「查不到」 */
function makeStub(sequence: Array<StubTask | null>) {
  let index = 0;
  const post = vi.fn(async (_url: string, body: string) => {
    const parsed = JSON.parse(body) as { method: string; params: unknown[] };
    if (parsed.method === 'aria2.addUri') {
      return JSON.stringify({ id: '1', jsonrpc: '2.0', result: 'gid-new' });
    }
    const next = sequence[Math.min(index, sequence.length - 1)];
    index += 1;
    if (next === null) {
      return JSON.stringify({ id: '1', jsonrpc: '2.0', error: { code: 1, message: 'GID not found' } });
    }
    return JSON.stringify({ id: '1', jsonrpc: '2.0', result: next });
  }) as unknown as HttpPost;
  return { post, calls: () => index };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('发送', () => {
  it('把地址、归档目录、落盘名与连接数带给 aria2', async () => {
    const bodies: Array<{ method: string; params: unknown[] }> = [];
    const post = vi.fn(async (_url: string, body: string) => {
      bodies.push(JSON.parse(body) as { method: string; params: unknown[] });
      return JSON.stringify({ id: '1', jsonrpc: '2.0', result: 'gid-1' });
    }) as unknown as HttpPost;

    const sender = createSender(post, CONFIG, { connections: 8 });
    await expect(sender.send({ url: 'https://cdn/a.zip', dir: '/data/dl', out: 'a.zip' })).resolves.toBe('gid-1');

    const options = bodies[0].params[1] as Record<string, string>;
    expect(options.dir).toBe('/data/dl');
    expect(options.out).toBe('a.zip');
    expect(options['max-connection-per-server']).toBe('8');
  });
});

describe('订阅进度', () => {
  it('终态自动停止，不再继续轮询', async () => {
    vi.useFakeTimers();
    const { post, calls } = makeStub([{ gid: 'g1', status: 'active', completedLength: 10, totalLength: 100 }, { gid: 'g1', status: 'complete', completedLength: 100, totalLength: 100 }]);
    const sender = createSender(post, CONFIG, { intervalMs: 1000 });
    const updates: string[] = [];

    sender.watch('g1', (task) => updates.push(task.status));
    await vi.advanceTimersByTimeAsync(1200);

    expect(updates).toContain('active');
    expect(updates).toContain('complete');
    const callsAtStop = calls();
    // 到终态后不该再有新请求
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls()).toBe(callsAtStop);
  });

  it('gid 查不到时上报 removed 并停止轮询（否则进度登记永远清不掉）', async () => {
    vi.useFakeTimers();
    const { post } = makeStub([null]);
    const sender = createSender(post, CONFIG, { intervalMs: 1000 });
    const updates: string[] = [];

    sender.watch('g1', (task) => updates.push(task.status));
    await vi.advanceTimersByTimeAsync(3500);

    // 只停轮询不收尾的话，上层挂着的进度登记会让总进度永远卡住（实测踩过）。
    // 报成 removed 而不是 error：完成出队也会走到这里，由上层按本地记录判成功还是中断。
    expect(updates).toEqual(['removed']);
  });

  it('查询抛错只是跳过这一轮，后续照常推进（切后台超时）', async () => {
    vi.useFakeTimers();
    let polls = 0;
    const post = vi.fn(async (_url: string, body: string) => {
      const parsed = JSON.parse(body) as { method: string };
      if (parsed.method === 'aria2.addUri') return JSON.stringify({ result: 'gid-new' });
      polls += 1;
      // 前两次模拟标签页切到后台时的请求超时，第三次正常返回
      if (polls <= 2) throw new Error('timeout');
      return JSON.stringify({ result: { gid: 'g1', status: 'active', completedLength: 5, totalLength: 10 } });
    }) as unknown as HttpPost;
    const sender = createSender(post, CONFIG, { intervalMs: 1000 });
    const updates: string[] = [];

    sender.watch('g1', (task) => updates.push(task.status));
    await vi.advanceTimersByTimeAsync(3500);

    // 关键：前两次失败不能被当成「任务消失」，之后的轮询照常回报进度
    expect(updates.length).toBeGreaterThan(0);
    expect(updates.every((status) => status === 'active')).toBe(true);
  });

  it('stop 之后不再轮询', async () => {
    vi.useFakeTimers();
    const { post, calls } = makeStub([{ gid: 'g1', status: 'active' }]);
    const sender = createSender(post, CONFIG, { intervalMs: 1000 });

    const handle = sender.watch('g1', () => undefined);
    await vi.advanceTimersByTimeAsync(1100);
    handle.stop();
    const before = calls();
    await vi.advanceTimersByTimeAsync(3000);

    expect(calls()).toBe(before);
  });
});
