/**
 * aria2 JSON-RPC 客户端（只做协议，不含业务）。
 *
 * 为什么必须走 GM_xmlhttpRequest 而不是 fetch：
 * aria2 通常在局域网的 http 端口上，而 N 网是 https 页面 —— 浏览器会把这种
 * 混合内容直接拦掉。脚本管理器的跨域请求不受此限，所以生产实现走 GM_*；
 * 这里把「怎么发 HTTP」做成可注入的参数，测试就不必依赖真实网络。
 *
 * 协议要点：
 *   - JSON-RPC 2.0，方法名形如 aria2.addUri
 *   - token 不是 HTTP 头，而是**params 数组的第 0 项**，形如 "token:xxx"
 *   - 没配 token 时不能传空 token（aria2 会当成错误 token 拒绝整个请求）
 */

export interface Aria2Config {
  /** 形如 http://192.168.1.10:6800/jsonrpc */
  url: string;
  /** 空字符串表示服务端没设 token */
  token: string;
}

/** 发一个 POST 并返回响应文本；生产走 GM_xmlhttpRequest，测试注入桩 */
export type HttpPost = (url: string, body: string) => Promise<string>;

const TOKEN_PREFIX = 'token:';
/** RPC 请求 id：aria2 会原样回传，这里只需唯一，不需要有意义 */
let nextRequestId = 1;
/** 单次请求超时：局域网里 15 秒拿不到响应就当作连不上，不要无限等 */
const RPC_TIMEOUT_MS = 15_000;

export function buildRequestBody(method: string, params: unknown[], token: string): string {
  const finalParams = token ? [`${TOKEN_PREFIX}${token}`, ...params] : params;
  const requestId = String(nextRequestId);
  nextRequestId += 1;
  return JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params: finalParams });
}

interface RpcEnvelope {
  result?: unknown;
  error?: { code?: number; message?: string };
}

/** 解析响应；aria2 的业务错误也是 HTTP 200 + error 字段，必须按字段判断而不是状态码 */
export function parseRpcResponse(raw: string): unknown {
  const text = String(raw ?? '').trim();
  if (!text) throw new Error('aria2 返回了空响应');

  let envelope: RpcEnvelope;
  try {
    envelope = JSON.parse(text) as RpcEnvelope;
  } catch {
    throw new Error('aria2 返回的不是 JSON（地址填错？端口上是别的服务？）');
  }

  if (envelope.error) {
    const code = envelope.error.code ?? 0;
    const message = envelope.error.message ?? '未知错误';
    throw new Error(`aria2 拒绝请求（${code}）：${message}`);
  }
  return envelope.result;
}

/** 发起一次 RPC；连不上、超时、被拒绝都会抛错，由调用方决定重试还是提示用户 */
export async function callRpc(
  post: HttpPost,
  config: Aria2Config,
  method: string,
  params: unknown[] = [],
): Promise<unknown> {
  if (!config.url) throw new Error('未配置 aria2 地址');
  const body = buildRequestBody(method, params, config.token);
  const raw = await post(config.url, body);
  return parseRpcResponse(raw);
}

/** 生产实现：走脚本管理器的跨域请求 */
export function createGmPost(): HttpPost {
  return (url, body) =>
    new Promise<string>((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'POST',
        url,
        data: body,
        headers: { 'Content-Type': 'application/json' },
        timeout: RPC_TIMEOUT_MS,
        onload: (response) => {
          if (response.status >= 200 && response.status < 300) resolve(response.responseText);
          else reject(new Error(`aria2 连接失败：HTTP ${response.status}`));
        },
        onerror: () => reject(new Error('连不上 aria2（地址或端口不对？）')),
        ontimeout: () => reject(new Error('aria2 请求超时')),
      });
    });
}
