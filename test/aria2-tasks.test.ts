import { describe, expect, it, vi } from 'vitest';
import {
  addUri,
  buildSendOptions,
  isAbsolutePath,
  listActive,
  listStopped,
  listWaiting,
  normalizeOut,
  parseTask,
  ping,
  STATUS_KEYS,
  TASK_KEYS,
  taskUriLeaf,
  tellStatus,
} from '../src/channel/aria2-tasks';

const CONFIG = { url: 'http://aria2.local:6800/jsonrpc', token: '' };

/** 造一个「按方法名返回」的 post 桩，并记录收到的请求体 */
function makePost(responses: Record<string, unknown>) {
  const bodies: Array<Record<string, unknown>> = [];
  const post = vi.fn(async (_url: string, body: string) => {
    const parsed = JSON.parse(body) as { method: string };
    bodies.push(parsed as unknown as Record<string, unknown>);
    const result = responses[parsed.method];
    return JSON.stringify({ id: '1', jsonrpc: '2.0', result });
  });
  return { post, bodies };
}

describe('发送参数', () => {
  it('out 只保留带扩展名的文件名', () => {
    expect(normalizeOut('a.zip')).toBe('a.zip');
    expect(normalizeOut('Mods 显示标题')).toBeUndefined();
    expect(normalizeOut('')).toBeUndefined();
    expect(normalizeOut(undefined)).toBeUndefined();
  });

  it('dir 只接受绝对路径：相对路径会落到 aria2 进程工作目录且不报错', () => {
    expect(isAbsolutePath('/volume3/downloads')).toBe(true);
    expect(isAbsolutePath('D:\\downloads')).toBe(true);
    expect(isAbsolutePath('downloads/Game')).toBe(false);

    expect(buildSendOptions({ url: 'x', dir: '/volume3/downloads' }).dir).toBe('/volume3/downloads');
    expect(buildSendOptions({ url: 'x', dir: 'downloads/Game' }).dir).toBeUndefined();
  });

  it('dir 末尾多余的斜杠被去掉', () => {
    expect(buildSendOptions({ url: 'x', dir: '/data/dl///' }).dir).toBe('/data/dl');
  });

  it('连接数有效时才传，并夹成整数', () => {
    expect(buildSendOptions({ url: 'x', connections: 8 })['max-connection-per-server']).toBe('8');
    expect(buildSendOptions({ url: 'x', connections: 0 })['max-connection-per-server']).toBeUndefined();
    expect(buildSendOptions({ url: 'x', connections: 3.9 })['max-connection-per-server']).toBe('3');
  });
});

describe('发送任务', () => {
  it('返回 aria2 给的 gid', async () => {
    const { post, bodies } = makePost({ 'aria2.addUri': 'gid-1' });
    const gid = await addUri(post, CONFIG, { url: 'https://cdn/a.zip', dir: '/data/dl', out: 'a.zip' });
    expect(gid).toBe('gid-1');
    const params = (bodies[0] as unknown as { params: unknown[] }).params;
    expect(params[0]).toEqual(['https://cdn/a.zip']);
    expect(params[1]).toMatchObject({ dir: '/data/dl', out: 'a.zip' });
  });

  it('空地址直接报错，不发请求', async () => {
    const post = vi.fn();
    await expect(addUri(post, CONFIG, { url: '' })).rejects.toThrow(/没有可下载的地址/);
    expect(post).not.toHaveBeenCalled();
  });

  it('aria2 没给 gid 时报错，不假装成功', async () => {
    const { post } = makePost({ 'aria2.addUri': undefined });
    await expect(addUri(post, CONFIG, { url: 'https://cdn/a.zip' })).rejects.toThrow(/没有返回任务 id/);
  });
});

describe('任务归一化', () => {
  it('字符串数字转成 number，缺 gid 的数据直接丢弃', () => {
    const task = parseTask({
      gid: 'g1',
      status: 'active',
      completedLength: '512',
      totalLength: '1024',
      downloadSpeed: '128',
      files: [{ path: '/data/a.zip', length: '1024', uris: [{ uri: 'https://cdn/a.zip?md5=x' }] }],
    });
    expect(task).toMatchObject({ gid: 'g1', status: 'active', completedLength: 512, totalLength: 1024, downloadSpeed: 128 });
    expect(task?.files[0]).toMatchObject({ path: '/data/a.zip', uri: 'https://cdn/a.zip?md5=x' });

    expect(parseTask({ status: 'active' })).toBeNull();
    expect(parseTask(null)).toBeNull();
  });

  it('按 URL 末段对上号，不依赖落盘文件名', () => {
    const task = parseTask({
      gid: 'g1',
      status: 'complete',
      files: [{ path: '/data/别的名字.zip', uris: [{ uri: 'https://files.nexus-cdn.com/1/2/真名.zip?md5=x' }] }],
    });
    expect(taskUriLeaf(task!)).toBe('真名.zip');
  });
});

describe('查询', () => {
  it('gid 失效返回 null 而不是抛错（aria2 重启后历史会清空）', async () => {
    const post = vi.fn(async () => {
      throw new Error('aria2 拒绝请求（1）：GID not found');
    });
    await expect(tellStatus(post, CONFIG, 'gone')).resolves.toBeNull();
  });

  it('字段不全（解析不出任务）必须抛错，不能返回 null', async () => {
    // null 的语义是「任务不在了」。若解析失败也返回 null，轮询会以为任务消失而自我停止，
    // 表现就是「进度只更新一次，之后再也不动」
    const post = vi.fn(async () => JSON.stringify({ result: { status: 'active' } }));
    await expect(tellStatus(post, CONFIG, 'g1')).rejects.toThrow('无法解析');
  });

  it('窄字段集必须含 gid（解析任务的前提）', () => {
    expect(STATUS_KEYS).toContain('gid');
    expect(TASK_KEYS).toContain('gid');
  });

  it('等待/暂停任务用 tellWaiting：aria2 没有 tellPaused 这个方法', async () => {
    const methods: string[] = [];
    const post = vi.fn(async (_url: string, body: string) => {
      methods.push((JSON.parse(body) as { method: string }).method);
      // 实测 aria2 的返回：暂停的任务就在 waiting 队列里，status 为 paused
      return JSON.stringify({ result: [{ gid: 'g-paused', status: 'paused', files: [] }] });
    });
    const tasks = await listWaiting(post, CONFIG);
    // 写成 tellPaused 会被 aria2 回 "No such method" —— 暂停的任务刷新后取不回来
    expect(methods).toEqual(['aria2.tellWaiting']);
    expect(tasks[0]?.status).toBe('paused');
  });

  it('活跃任务列表过滤掉坏数据', async () => {
    const { post } = makePost({
      'aria2.tellActive': [{ gid: 'g1', status: 'active', files: [] }, { status: 'active' }, null],
    });
    const list = await listActive(post, CONFIG);
    expect(list.map((task) => task.gid)).toEqual(['g1']);
  });

  it('取最近一批用负 offset（0 是最早那条，历史超限时会漏最新）', async () => {
    const { post, bodies } = makePost({ 'aria2.tellStopped': [] });
    await listStopped(post, CONFIG, 50);
    const params = (bodies[0] as unknown as { params: unknown[] }).params;
    expect(params[0]).toBe(-50);
    expect(params[1]).toBe(50);
  });

  it('ping 返回版本号，顺带验证 token', async () => {
    const { post } = makePost({ 'aria2.getVersion': { version: '1.36.0' } });
    await expect(ping(post, CONFIG)).resolves.toBe('1.36.0');
  });
});
