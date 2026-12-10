/**
 * 取 mod 文件列表：走站点自己的 GraphQL。
 *
 * 为什么不解析页面 DOM：站点改版时 DOM 结构一变就全崩，而接口字段相对稳定；
 * 而且 aria2 认领、回填、面板显示三处都要同一份文件清单，接口是唯一能保证一致的口径。
 *
 * 请求细节沿用站点自身的调用方式：同源 POST、带上 operationName 头、带 cookie
 * （未登录时接口自己会拒绝，这里不额外造一套登录判断）。
 */

export interface ModFileEntry {
  fileId: string;
  name: string;
  version: string;
  sizeInBytes: number;
  category: string;
  primary: boolean;
  totalDownloads: number;
  uri: string;
}

/** 域名 → 游戏 id：接口要 gameId 才能查文件，而 URL 里只有域名 */
export const GAME_BY_DOMAIN_QUERY = `query GameByDomain($domain: String!) {
  game(domainName: $domain) {
    id
    name
    domainName
  }
}`;

export const MOD_FILES_QUERY = `query ModFiles($modId: ID!, $gameId: ID!) {
  modFiles(modId: $modId, gameId: $gameId) {
    fileId name version sizeInBytes category primary totalDownloads uri
  }
}`;

/** 合集条目：mod 自身信息 + 该 mod 的文件信息，热插拔模块用 */
export const COLLECTION_MODS_QUERY = `query CollectionRevisionMods($slug: String!, $domain: String) {
  collectionRevision(slug: $slug, domainName: $domain, viewAdultContent: true) {
    modCount revisionNumber totalSize
    modFiles {
      optional
      fileId
      file { name sizeInBytes mod { modId name pictureUrl game { id domainName name } } }
    }
  }
}`;

/** 一次 GraphQL 调用；生产用 fetch（同源，带 cookie），测试注入桩 */
export type GqlTransport = (
  query: string,
  variables: Record<string, unknown>,
  operationName: string,
) => Promise<unknown>;

/**
 * 站点 GraphQL 的真实端点。
 *
 * 注意它是**跨域**的独立子域，不是 www.nexusmods.com 上的相对路径：
 * 写成 `/api/graphql` 会打到 www 上一个不存在的路径，直接 404。
 * 这个域名允许来自 www 的带 cookie 请求，所以 fetch 直连即可。
 */
export const GRAPHQL_ENDPOINT = 'https://api.nexusmods.com/v2/graphql';

export interface GqlTransportOptions {
  endpoint?: string;
  fetchImpl?: typeof fetch;
}

interface GqlEnvelope {
  data?: unknown;
  errors?: Array<{ message?: string }>;
}

export function createGqlTransport(options: GqlTransportOptions = {}): GqlTransport {
  const endpoint = options.endpoint ?? GRAPHQL_ENDPOINT;
  const doFetch = options.fetchImpl ?? fetch;

  return async (query, variables, operationName) => {
    const response = await doFetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-graphql-operationname': operationName,
      },
      // 同源请求，必须带 cookie 才能拿到「未公开文件」与登录态相关字段
      credentials: 'include',
      body: JSON.stringify({ query, variables, operationName }),
    });

    if (!response.ok) throw new Error(`取文件列表失败：HTTP ${response.status}`);

    const envelope = (await response.json()) as GqlEnvelope;
    if (envelope.errors && envelope.errors.length) {
      throw new Error(envelope.errors[0].message || 'GraphQL 返回错误');
    }
    return envelope.data;
  };
}

function toNumber(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

/** 归一化：字段缺失、类型串都兜住，坏条目直接丢弃而不是留个半成品 */
export function normalizeModFiles(raw: unknown): ModFileEntry[] {
  const list = Array.isArray(raw) ? raw : [];
  return list
    .map((entry) => {
      const record = (entry ?? {}) as Record<string, unknown>;
      const fileId = String(record.fileId ?? '').trim();
      if (!fileId) return null;
      return {
        fileId,
        name: String(record.name ?? '').trim(),
        version: String(record.version ?? '').trim(),
        sizeInBytes: toNumber(record.sizeInBytes),
        category: String(record.category ?? ''),
        primary: Boolean(record.primary),
        totalDownloads: toNumber(record.totalDownloads),
        uri: String(record.uri ?? ''),
      } satisfies ModFileEntry;
    })
    .filter((entry): entry is ModFileEntry => entry !== null);
}

export async function fetchModFiles(
  transport: GqlTransport,
  modId: number,
  gameId: string | number,
): Promise<ModFileEntry[]> {
  if (!modId || !gameId) throw new Error('缺少 mod 或游戏标识');
  const data = (await transport(MOD_FILES_QUERY, { modId: String(modId), gameId: String(gameId) }, 'ModFiles')) as {
    modFiles?: unknown;
  } | null;
  return normalizeModFiles(data?.modFiles);
}

/**
 * mod 名字与「我下载过没」。
 * viewerDownloaded 是站点按当前账号算好的：不登录时为 false，不用自己比对下载记录。
 */
export const MOD_NAME_QUERY = `query ModName($modId: ID!, $gameId: ID!) {
  mod(modId: $modId, gameId: $gameId) {
    name
    viewerDownloaded
    pictureUrl
  }
}`;

export interface DetailFiles {
  gameId: string;
  gameName: string;
  modName: string;
  /** 当前账号是否下载过这个 mod；未登录或取不到时保持 false */
  viewerDownloaded: boolean;
  /** 封面图，图片批量的兜底来源之一 */
  pictureUrl: string;
  files: ModFileEntry[];
}

/**
 * 详情页取文件列表：URL 里只有域名，接口却要 gameId，所以先换一次游戏 id。
 *
 * 旧实现曾在这里走了弯路：把「当前页面上下文」当成已经有 gameId，
 * 结果接口拿不到参数、下载地址为空。gameId 必须从接口取，不要假设页面上有。
 *
 * 游戏名与 mod 名一起取回来：归档目录是「游戏名/Mod名」，
 * 靠 URL 里的域名拼目录会得到 snowbreakcontainmentzone 这种机器名。
 */
export async function fetchDetailFiles(
  transport: GqlTransport,
  domain: string,
  modId: number,
): Promise<DetailFiles> {
  if (!domain) throw new Error('缺少游戏域名');
  if (!modId) throw new Error('缺少 mod 标识');

  const gameData = (await transport(GAME_BY_DOMAIN_QUERY, { domain }, 'GameByDomain')) as {
    game?: { id?: unknown; name?: unknown } | null;
  } | null;
  const gameId = String(gameData?.game?.id ?? '');
  if (!gameId) throw new Error(`未找到游戏：${domain}`);
  const gameName = String(gameData?.game?.name ?? '').trim();

  // 两者都只依赖 gameId，并行取；任一失败都不该挡住文件列表
  const [modData, files] = await Promise.all([
    transport(MOD_NAME_QUERY, { modId: String(modId), gameId }, 'ModName').catch(() => null),
    fetchModFiles(transport, modId, gameId),
  ]);

  const modName = String((modData as { mod?: { name?: unknown } } | null)?.mod?.name ?? '').trim();
  const viewerDownloaded = Boolean(
    (modData as { mod?: { viewerDownloaded?: unknown } } | null)?.mod?.viewerDownloaded,
  );
  const pictureUrl = String((modData as { mod?: { pictureUrl?: unknown } } | null)?.mod?.pictureUrl ?? '').trim();
  return { gameId, gameName, modName, viewerDownloaded, pictureUrl, files };
}
