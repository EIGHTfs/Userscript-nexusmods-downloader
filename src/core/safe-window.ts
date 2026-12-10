/**
 * 取页面真实的 window。
 *
 * 油猴在 @grant 非 none 时把脚本跑在隔离环境里，那里的 window 是代理对象：
 * `showDirectoryPicker`、`indexedDB` 这类页面级能力要么拿不到、要么调用时
 * 因为 `this` 指向代理而抛 Illegal invocation。unsafeWindow 才是页面自己的 window。
 *
 * 抽成共享函数是因为不止一处要用：目录选择器、IndexedDB（存句柄）都必须走它。
 */
export function realWindow(): Window & typeof globalThis {
  if (typeof unsafeWindow !== 'undefined' && unsafeWindow) {
    return unsafeWindow as unknown as Window & typeof globalThis;
  }
  return window;
}

/** 页面是否支持「选目录」这一档能力 */
export function canPickDirectory(view: Window & typeof globalThis = realWindow()): boolean {
  return typeof (view as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';
}

/** 取出可以直接调用、且 this 绑定正确的目录选择器（绑不对会抛 Illegal invocation） */
export function pickerApi(
  view: Window & typeof globalThis = realWindow(),
): ((options?: DirectoryPickerOptions) => Promise<FileSystemDirectoryHandle>) | null {
  const candidate = (view as unknown as {
    showDirectoryPicker?: (options?: DirectoryPickerOptions) => Promise<FileSystemDirectoryHandle>;
  }).showDirectoryPicker;
  if (typeof candidate !== 'function') return null;
  return candidate.bind(view);
}
