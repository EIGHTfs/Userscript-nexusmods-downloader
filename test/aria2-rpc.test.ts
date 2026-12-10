import { describe, expect, it, vi } from 'vitest';
import { buildRequestBody, callRpc, createGmPost, parseRpcResponse } from '../src/channel/aria2-rpc';

const CONFIG = { url: 'http://aria2.local:6800/jsonrpc', token: '' };

describe('RPC 请求体', () => {
  it('token 放在 params 第 0 项，形如 token:xxx', () => {
    const body = JSON.parse(buildRequestBody('aria2.addUri', [['http://a/b']], 'secret'));
    expect(body.method).toBe('aria2.addUri');
    expect(body.params[0]).toBe('token:secret');
    expect(body.params[1]).toEqual(['http://a/b']);
  });

  it('没配 token 时不能传空 token 项（aria2 会拒绝整个请求）', () => {
    const body = JSON.parse(buildRequestBody('aria2.getVersion', [], ''));
    expect(body.params).toEqual([]);
  });

  it('每次请求 id 不同，便于在日志里对上号', () => {
    const first = JSON.parse(buildRequestBody('aria2.getVersion', [], ''));
    const second = JSON.parse(buildRequestBody('aria2.getVersion', [], ''));
    expect(first.id).not.toBe(second.id);
    expect(first.jsonrpc).toBe('2.0');
  });
});

describe('RPC 响应解析', () => {
  it('正常响应取出 result', () => {
    expect(parseRpcResponse('{"id":"1","jsonrpc":"2.0","result":"gid-1"}')).toBe('gid-1');
  });

  it('业务错误是 HTTP 200 + error 字段，必须按字段判断而不是状态码', () => {
    expect(() =>
      parseRpcResponse('{"id":"1","jsonrpc":"2.0","error":{"code":1,"message":"Unauthorized"}}'),
    ).toThrow(/Unauthorized/);
  });

  it('空响应与非 JSON 分别给出能指向原因的提示', () => {
    expect(() => parseRpcResponse('')).toThrow(/空响应/);
    expect(() => parseRpcResponse('<html>404</html>')).toThrow(/不是 JSON/);
  });
});

describe('callRpc', () => {
  it('没配地址直接报错，不去发请求', async () => {
    const post = vi.fn();
    await expect(callRpc(post, { url: '', token: '' }, 'aria2.getVersion')).rejects.toThrow(/未配置/);
    expect(post).not.toHaveBeenCalled();
  });

  it('把 post 的错误原样抛给调用方', async () => {
    const post = vi.fn(async () => {
      throw new Error('连不上 aria2（地址或端口不对？）');
    });
    await expect(callRpc(post, CONFIG, 'aria2.getVersion')).rejects.toThrow(/连不上/);
  });

  it('成功时把 result 交给调用方', async () => {
    const post = vi.fn(async () => '{"id":"1","jsonrpc":"2.0","result":{"version":"1.36.0"}}');
    await expect(callRpc(post, CONFIG, 'aria2.getVersion')).resolves.toEqual({ version: '1.36.0' });
    expect(post).toHaveBeenCalledWith(CONFIG.url, expect.stringContaining('aria2.getVersion'));
  });
});

describe('GM 通道', () => {
  it('把 HTTP 状态码转成可读错误（非 2xx 不是业务错误，是连错了服务）', async () => {
    vi.stubGlobal('GM_xmlhttpRequest', (options: { onload: (response: { status: number; responseText: string }) => void }) => {
      options.onload({ status: 401, responseText: '' });
    });
    const post = createGmPost();
    await expect(post(CONFIG.url, '{}')).rejects.toThrow(/HTTP 401/);
    vi.unstubAllGlobals();
  });

  it('网络错误转成「连不上」而不是把原始事件丢出去', async () => {
    vi.stubGlobal('GM_xmlhttpRequest', (options: { onerror: () => void }) => {
      options.onerror();
    });
    const post = createGmPost();
    await expect(post(CONFIG.url, '{}')).rejects.toThrow(/连不上/);
    vi.unstubAllGlobals();
  });
});
