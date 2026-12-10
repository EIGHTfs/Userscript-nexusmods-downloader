/**
 * 补 File System Access 里类型定义没覆盖到的那一小块。
 *
 * TS 的 lib.dom 带了 FileSystemDirectoryHandle / FileSystemWritableFileStream 等 Handle 类型，
 * 但没有 `window.showDirectoryPicker` 这个入口方法，直接写会报 Property does not exist。
 * 这里只补缺失的部分，不重定义已有的。
 */

export {};

declare global {
  interface DirectoryPickerOptions {
    /** 记住上次选过的目录，下次打开直接定位到那里 */
    id?: string;
    mode?: 'read' | 'readwrite';
    startIn?: FileSystemHandle | string;
  }

  interface Window {
    showDirectoryPicker(options?: DirectoryPickerOptions): Promise<FileSystemDirectoryHandle>;
  }

  interface FileSystemHandlePermissionDescriptor {
    mode?: 'read' | 'readwrite';
  }

  /**
   * 权限查询与申请在 lib.dom 里同样缺失（Chrome 已实现）。
   * 声明成可选方法：调用方必须容忍它在某些环境里不存在。
   */
  interface FileSystemHandle {
    queryPermission?(descriptor?: FileSystemHandlePermissionDescriptor): Promise<PermissionState>;
    requestPermission?(descriptor?: FileSystemHandlePermissionDescriptor): Promise<PermissionState>;
  }
}
