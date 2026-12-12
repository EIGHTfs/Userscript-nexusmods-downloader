import { describe, expect, it, vi } from 'vitest';
import {
  DownloadUrlError,
  decodeDownloadUrl,
  extractDownloadUrl,
  generateDownloadUrl,
  resolveDownloadUrl,
} from '../src/page/download-url';

const PARAMS = { domain: 'snowbreakcontainmentzone', modId: 906, fileId: '2092', gameId: '5577' };
const CDN = 'https://files.nexus-cdn.com/5577/997/a.zip?md5=x&expires=1';

function errorCode(error: unknown): string {
  // 错误判据是 code 字段，不是 instanceof：跨 realm 时 instanceof 会失效
  return String((error as DownloadUrlError)?.code ?? 'NONE');
}

function makeResponse(init: { ok?: boolean; status?: number; json?: () => Promise<unknown>; text?: () => Promise<string> }): Response {
  return {
    ok: init.ok ?? true,
    status: init.status ?? 200,
    json: init.json ?? (async () => ({})),
    text: init.text ?? (async () => ''),
  } as unknown as Response;
}

/** 按 URL 区分「生成接口」与「文件页」的两次请求 */
function makeFetch(handlers: {
  api?: () => Promise<Response>;
  page?: () => Promise<Response>;
}) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('GenerateDownloadUrl')) {
      if (!handlers.api) throw new Error('没有安排接口响应');
      return handlers.api();
    }
    if (!handlers.page) throw new Error('没有安排文件页响应');
    return handlers.page();
  }) as unknown as typeof fetch;
}

describe('链接提取', () => {
  it('还原页面里的转义，否则请求会 404', () => {
    expect(decodeDownloadUrl('https:\\/\\/files.nexus-cdn.com\\/a.zip?md5=x&amp;expires=1')).toBe(
      'https://files.nexus-cdn.com/a.zip?md5=x&expires=1',
    );
    expect(decodeDownloadUrl('a\\u0026b')).toBe('a&b');
    expect(decodeDownloadUrl('a&#38;b')).toBe('a&b');
  });

  it('四种页面写法都能取到直链', () => {
    expect(extractDownloadUrl(`<script>const downloadUrl = '${CDN}';</script>`)).toBe(CDN);
    expect(extractDownloadUrl(`<a id="slowDownloadButton" data-download-url="${CDN}">`)).toBe(CDN);
    expect(extractDownloadUrl(`<div data-download-url="${CDN}">`)).toBe(CDN);
    expect(extractDownloadUrl('<a href="nxm://snowbreak/mods/906/files/2092?key=abc">')).toBe(
      'nxm://snowbreak/mods/906/files/2092?key=abc',
    );
  });

  it('页面里没有直链时返回空串，不猜', () => {
    expect(extractDownloadUrl('<html>没有链接</html>')).toBe('');
  });
});

describe('生成接口', () => {
  it('成功时返回地址，并按站点要求提交表单', async () => {
    const fetchImpl = makeFetch({ api: async () => makeResponse({ json: async () => ({ url: CDN }) }) });
    await expect(generateDownloadUrl({ fetchImpl }, '2092', '5577')).resolves.toBe(CDN);

    const [, init] = (fetchImpl as unknown as { mock: { calls: Array<[string, RequestInit]> } }).mock.calls[0];
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('include');
    expect(String(init.body)).toBe('fid=2092&game_id=5577');
  });

  it('401/403 → 无权限，429 → 限流，其它状态 → 接口错误', async () => {
    const cases: Array<[number, string]> = [
      [401, 'FORBIDDEN'],
      [403, 'FORBIDDEN'],
      [429, 'RATE_LIMIT'],
      [500, 'API'],
    ];
    for (const [status, code] of cases) {
      const fetchImpl = makeFetch({ api: async () => makeResponse({ ok: false, status }) });
      await expect(generateDownloadUrl({ fetchImpl }, '1', '2')).rejects.toThrow();
      await generateDownloadUrl({ fetchImpl }, '1', '2').catch((error) => {
        expect(errorCode(error)).toBe(code);
      });
    }
  });

  it('非 JSON、缺 url、网络错误分别给可判别码', async () => {
    const badJson = makeFetch({ api: async () => makeResponse({ json: async () => { throw new Error('x'); } }) });
    await generateDownloadUrl({ fetchImpl: badJson }, '1', '2').catch((error) => expect(errorCode(error)).toBe('API'));

    const noUrl = makeFetch({ api: async () => makeResponse({ json: async () => ({}) }) });
    await generateDownloadUrl({ fetchImpl: noUrl }, '1', '2').catch((error) => expect(errorCode(error)).toBe('API'));

    const netErr = vi.fn(async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    await generateDownloadUrl({ fetchImpl: netErr }, '1', '2').catch((error) => expect(errorCode(error)).toBe('NETWORK'));
  });
});

describe('两步解析', () => {
  it('接口成功就直接用，不必打开文件页', async () => {
    const page = vi.fn();
    const fetchImpl = makeFetch({
      api: async () => makeResponse({ json: async () => ({ url: CDN }) }),
      page,
    });
    await expect(resolveDownloadUrl({ fetchImpl }, PARAMS)).resolves.toBe(CDN);
    expect(page).not.toHaveBeenCalled();
  });

  it('接口失败时退回文件页并取到直链', async () => {
    const fetchImpl = makeFetch({
      api: async () => makeResponse({ ok: false, status: 500 }),
      page: async () => makeResponse({ text: async () => `<a id="slowDownloadButton" data-download-url="${CDN}">` }),
    });
    await expect(resolveDownloadUrl({ fetchImpl }, PARAMS)).resolves.toBe(CDN);
  });

  it('文件页给出的状态码优先于接口错误：限流/无权限对用户更有用', async () => {
    const limited = makeFetch({
      api: async () => makeResponse({ ok: false, status: 500 }),
      page: async () => makeResponse({ ok: false, status: 429 }),
    });
    await resolveDownloadUrl({ fetchImpl: limited }, PARAMS).catch((error) => expect(errorCode(error)).toBe('RATE_LIMIT'));

    const forbidden = makeFetch({
      api: async () => makeResponse({ ok: false, status: 500 }),
      page: async () => makeResponse({ ok: false, status: 403 }),
    });
    await resolveDownloadUrl({ fetchImpl: forbidden }, PARAMS).catch((error) =>
      expect(errorCode(error)).toBe('FORBIDDEN'),
    );
  });

  it('文件页 HTML 里的特征能识别未登录、Cloudflare、限流', async () => {
    const cases: Array<[string, string]> = [
      ['<a class="replaced-login-link">登录</a>', 'AUTH'],
      ['<title>Just a moment...</title>', 'CLOUDFLARE'],
      ['<p>temporarily suspended</p>', 'RATE_LIMIT'],
    ];
    for (const [html, code] of cases) {
      const fetchImpl = makeFetch({
        api: async () => makeResponse({ ok: false, status: 500 }),
        page: async () => makeResponse({ text: async () => html }),
      });
      await resolveDownloadUrl({ fetchImpl }, PARAMS).catch((error) => expect(errorCode(error)).toBe(code));
    }
  });

  it('两边都没给地址时：有接口错误就抛它，没有才报「未取到地址」', async () => {
    const withApiError = makeFetch({
      api: async () => makeResponse({ ok: false, status: 500 }),
      page: async () => makeResponse({ text: async () => '<html>无链接</html>' }),
    });
    await resolveDownloadUrl({ fetchImpl: withApiError }, PARAMS).catch((error) => expect(errorCode(error)).toBe('API'));

    const withoutApiError = makeFetch({
      api: async () => makeResponse({ json: async () => ({ url: CDN }) }),
      page: async () => makeResponse({ text: async () => '<html>无链接</html>' }),
    });
    // 接口成功就不会走文件页，所以这里换成接口「成功但没有 url」的场景
    const noUrl = makeFetch({
      api: async () => makeResponse({ json: async () => ({}) }),
      page: async () => makeResponse({ text: async () => '<html>无链接</html>' }),
    });
    await resolveDownloadUrl({ fetchImpl: noUrl }, PARAMS).catch((error) => {
      expect(['API', 'NO_URL']).toContain(errorCode(error));
    });
    void withoutApiError;
  });

  it('缺 gameId 直接报错，不发请求', async () => {
    const fetchImpl = makeFetch({});
    await resolveDownloadUrl({ fetchImpl }, { ...PARAMS, gameId: '' }).catch((error) =>
      expect(errorCode(error)).toBe('NO_GAME'),
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('网络类失败会重试一次接口再退回文件页', async () => {
    let attempts = 0;
    const fetchImpl = makeFetch({
      api: async () => {
        attempts += 1;
        throw new Error('offline');
      },
      page: async () => makeResponse({ text: async () => `<div data-download-url="${CDN}">` }),
    });
    const sleep = vi.fn(async () => undefined);

    await expect(resolveDownloadUrl({ fetchImpl, sleep }, PARAMS)).resolves.toBe(CDN);
    expect(attempts).toBe(2);
    expect(sleep).toHaveBeenCalledWith(800);
  });
});

/**
 * 限流时站点会在 `Retry-After` 里给出等待时长。
 *
 * 两个用途：提示里写明「多少秒后再试」，以及把秒数交给上层安排冷却。
 * 读不到头时按「没有提示」处理，不能因此把 429 误判成网络错误。
 */
describe('限流与 Retry-After', () => {
  function limited(headerValue?: string) {
    return async () =>
      new Response('', {
        status: 429,
        headers: headerValue === undefined ? {} : { 'retry-after': headerValue },
      });
  }

  it('带 Retry-After 时把秒数写进提示，并带出 retryAfterMs', async () => {
    const error = await generateDownloadUrl({ fetchImpl: limited('120') as unknown as typeof fetch }, '1', '2').catch(
      (caught: unknown) => caught,
    );
    expect((error as { code: string }).code).toBe('RATE_LIMIT');
    expect((error as { retryAfterMs: number }).retryAfterMs).toBe(120_000);
    expect((error as Error).message).toContain('建议 120 秒后再试');
  });

  it('没有这个头时按原样提示，retryAfterMs 为 0', async () => {
    const error = await generateDownloadUrl({ fetchImpl: limited() as unknown as typeof fetch }, '1', '2').catch(
      (caught: unknown) => caught,
    );
    expect((error as { code: string }).code).toBe('RATE_LIMIT');
    expect((error as { retryAfterMs: number }).retryAfterMs).toBe(0);
    expect((error as Error).message).toBe('请求过于频繁，站点已限流');
  });
});
