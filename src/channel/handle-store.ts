import { realWindow } from '../core/safe-window';

/**
 * 目录句柄的持久化。
 *
 * FSA 的 handle 是**结构化克隆**对象：能存进 IndexedDB，不能 JSON 进 GM 存储
 * （JSON 化会丢方法，读回来是个普通对象，一调就炸）。
 *
 * 两个必须注意的点（旧实现踩过，注释里写明）：
 *   1. **必须用页面真实 indexedDB**：沙箱环境若把 indexedDB 隔离，
 *      handle 会存进另一个库，刷新后在沙箱里读不到，表现为「明明授权过却每次都要求重选」。
 *   2. **查询权限与申请权限是两件事**：`queryPermission` 可以随时调（不弹窗），
 *      `requestPermission` 必须发生在用户手势里。所以刷新后的恢复流程只用 query。
 */

const DB_NAME = 'archive';
const DB_VERSION = 1;
const STORE = 'handles';
const KEY = 'root';

interface DatabaseLike {
  transaction(store: string, mode?: string): {
    objectStore(name: string): {
      put(value: unknown, key: string): { onsuccess: (() => void) | null; onerror: (() => void) | null };
      get(key: string): { onsuccess: ((event: unknown) => void) | null; onerror: (() => void) | null; result?: unknown };
      delete(key: string): { onsuccess: (() => void) | null; onerror: (() => void) | null };
    };
    oncomplete: (() => void) | null;
    onerror: (() => void) | null;
  };
  close(): void;
}

function openDatabase(): Promise<DatabaseLike | null> {
  const view = realWindow() as unknown as { indexedDB?: { open(name: string, version: number): unknown } };
  const indexedDb = view.indexedDB;
  if (!indexedDb) return Promise.resolve(null);

  return new Promise((resolve) => {
    let request: unknown;
    try {
      request = indexedDb.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    const openRequest = request as {
      onsuccess: (() => void) | null;
      onerror: (() => void) | null;
      onupgradeneeded: (() => void) | null;
      result: DatabaseLike;
    };
    openRequest.onupgradeneeded = () => {
      const database = openRequest.result as unknown as {
        objectStoreNames?: { contains(name: string): boolean };
        createObjectStore(name: string): void;
      };
      if (!database.objectStoreNames?.contains?.(STORE)) database.createObjectStore(STORE);
    };
    openRequest.onsuccess = () => resolve(openRequest.result);
    // 隐私模式等环境下 indexedDB 会直接失败：不是错误，只是没有持久化能力
    openRequest.onerror = () => resolve(null);
  });
}

/** 存句柄；失败时静默——本轮会话仍能用内存里的句柄，只是刷新后要重选 */
export async function saveRootHandle(handle: FileSystemDirectoryHandle): Promise<boolean> {
  const database = await openDatabase();
  if (!database) return false;
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE, 'readwrite');
      const store = transaction.objectStore(STORE);
      const request = store.put(handle, KEY);
      request.onsuccess = () => undefined;
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(new Error('写入目录句柄失败'));
    });
    return true;
  } catch {
    return false;
  } finally {
    database.close();
  }
}

/** 读句柄；读不到（没存过 / 库被清 / 沙箱隔离）返回 null */
export async function loadRootHandle(): Promise<FileSystemDirectoryHandle | null> {
  const database = await openDatabase();
  if (!database) return null;
  try {
    return await new Promise<FileSystemDirectoryHandle | null>((resolve) => {
      const transaction = database.transaction(STORE, 'readonly');
      const store = transaction.objectStore(STORE);
      const request = store.get(KEY);
      request.onsuccess = () => resolve((request.result as FileSystemDirectoryHandle | undefined) ?? null);
      request.onerror = () => resolve(null);
    });
  } catch {
    return null;
  } finally {
    database.close();
  }
}

export async function clearRootHandle(): Promise<void> {
  const database = await openDatabase();
  if (!database) return;
  try {
    await new Promise<void>((resolve) => {
      const transaction = database.transaction(STORE, 'readwrite');
      const request = transaction.objectStore(STORE).delete(KEY);
      request.onsuccess = () => undefined;
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => resolve();
    });
  } finally {
    database.close();
  }
}

/**
 * 只查询权限、不弹窗。
 *
 * 刷新后用它可以判断「上次授权的目录还能不能直接用」；不能直接用时才需要用户再点一次。
 * 注意这里绝不能用 requestPermission —— 它必须在用户手势里才会生效。
 */
export async function hasRootPermission(handle: FileSystemDirectoryHandle): Promise<boolean> {
  try {
    // queryPermission 在部分环境里不存在（声明为可选），拿不到就当没权限，
    // 让用户点一次重新授权，比默默失败好
    if (typeof handle.queryPermission !== 'function') return false;
    const status = await handle.queryPermission({ mode: 'readwrite' });
    return status === 'granted';
  } catch {
    return false;
  }
}

/**
 * 申请权限（会弹一个轻量的确认，不是目录选择器）。
 *
 * 必须发生在用户手势里：浏览器只给约 5 秒的激活窗口，
 * 中间只要先 await 过一次网络请求就可能失效。所以调用方要把它放在
 * 「点击之后的第一段同步流程」里，不要等解析完下载地址再申请。
 */
export async function requestRootPermission(handle: FileSystemDirectoryHandle): Promise<boolean> {
  try {
    if (typeof handle.requestPermission !== 'function') return false;
    const status = await handle.requestPermission({ mode: 'readwrite' });
    return status === 'granted';
  } catch {
    return false;
  }
}
