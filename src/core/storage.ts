import { storageKey } from './brand';

/**
 * 存储适配层。
 *
 * 生产环境走脚本管理器的 GM_getValue / GM_setValue（跨域、跨刷新都在）；
 * 在 Node 测试环境里没有这些全局，退回内存实现，这样纯逻辑层可以离开浏览器单测，
 * 也不会因为测试去污染真实配置。
 *
 * 统一出口还有一个用处：取值一律走字符串，读的时候自己解析，
 * 避免不同脚本管理器对「对象自动序列化」支持不一致导致的隐性差异。
 */
type RawStore = {
  read(key: string): string;
  write(key: string, value: string): void;
  remove(key: string): void;
};

const memory = new Map<string, string>();

function hasGm(): boolean {
  return typeof GM_getValue === 'function' && typeof GM_setValue === 'function';
}

const gmStore: RawStore = {
  read: (key) => String(GM_getValue(key, '')),
  write: (key, value) => GM_setValue(key, value),
  remove: (key) => {
    if (typeof GM_deleteValue === 'function') GM_deleteValue(key);
    else GM_setValue(key, '');
  },
};

const memoryStore: RawStore = {
  read: (key) => memory.get(key) ?? '',
  write: (key, value) => {
    memory.set(key, value);
  },
  remove: (key) => {
    memory.delete(key);
  },
};

function store(): RawStore {
  return hasGm() ? gmStore : memoryStore;
}

/** 读 JSON；读不出来或格式坏了就当没有（宁可回到默认值，也不要让一个坏值卡住整个脚本） */
export function readJson<T>(name: string, fallback: T): T {
  const raw = store().read(storageKey(name));
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as T;
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

export function writeJson(name: string, value: unknown): void {
  store().write(storageKey(name), JSON.stringify(value));
}

/**
 * 原样写入一段文本（不经过 JSON 序列化）。
 *
 * 用途有两个：迁移旧格式时需要把历史文本搬进来；测试要构造「坏数据」——
 * 走 writeJson 反而会把它包装成合法的 JSON 字符串，测不出解析失败的分支。
 */
export function writeRawText(name: string, text: string): void {
  store().write(storageKey(name), text);
}

export function removeKey(name: string): void {
  store().remove(storageKey(name));
}

/** 仅供测试：清空内存实现，保证用例之间互不影响 */
export function __resetMemoryStore(): void {
  memory.clear();
}
