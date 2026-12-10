import { eventName } from './brand';

/**
 * 全部跨组件事件名。
 *
 * 为什么必须集中：监听处与派发处用的名字不一致时**不会报任何错**，
 * 表现只是「按钮点了没反应」——这类错找起来极费时间
 * （开发时就踩过：派发用的是生成器拼出来的名字，监听处却手写成另一个字符串）。
 *
 * 约定：自定义事件的 addEventListener / removeEventListener / new CustomEvent
 * 一律从 EVENTS 取，不写字符串。`test/events.test.ts` 会扫源码强制
 * （只针对带连字符的自定义事件名，原生 DOM 事件不受限）。
 */
export const EVENTS = {
  /** 悬浮球开合状态变化 */
  dockToggle: eventName('dock-toggle'),
  /** 悬浮球被拖动后的新位置 */
  dockMove: eventName('dock-move'),
  /** 文件行请求下载（面板内部用） */
  fileDownload: eventName('file-download'),
  /** 面板对外报告下载请求（带 fileId） */
  download: eventName('download'),
  /** 面板工具条动作 / 设置入口 */
  toolbar: eventName('toolbar'),
  /** 外部往面板状态行写一句话 */
  status: eventName('status'),
  /** 设置保存 / 关闭 / 测试连接 */
  settingsSave: eventName('settings-save'),
  settingsClose: eventName('settings-close'),
  settingsTest: eventName('settings-test'),
} as const;

export type EventKey = keyof typeof EVENTS;
