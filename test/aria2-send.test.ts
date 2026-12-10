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

  it('单次查不到不停（可能只是瞬时网络问题）', async () => {
    vi.useFakeTimers();
    const { post } = makeStub([null, { gid: 'g1', status: 'active', completedLength: 1, totalLength: 10 }]);
    const sender = createSender(post, CONFIG, { intervalMs: 1000 });
    const updates: string[] = [];

    sender.watch('g1', (task) => updates.push(task.status));
    await vi.advanceTimersByTimeAsync(1200);

    expect(updates).toEqual(['active']);
  });

  it('连续多次查不到才当作任务消失并停止', async () => {
    vi.useFakeTimers();
    const { post } = makeStub([null, null, null, null]);
    const sender = createSender(post, CONFIG, { intervalMs: 1000 });
    const updates: string[] = [];

    sender.watch('g1', (task) => updates.push(task.status));
    await vi.advanceTimersByTimeAsync(3500);

    expect(updates[updates.length - 1]).toBe('removed');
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
