import { defineConfig } from 'vite';
import monkey from 'vite-plugin-monkey';

/**
 * 构建配置。
 *
 * 元数据只在这里写一次：@version 不写，由插件从 package.json.version 取，
 * 这样版本号只有一个真相源（旧版曾出现「meta.txt / main.js / 产物」三处不一致，
 * 构建时还得专门写一道门禁去比对）。
 */
export default defineConfig({
  plugins: [
    monkey({
      entry: 'src/main.ts',
      userscript: {
        // TODO 显示名待定：功能边界已收敛成「下载增强」，定名后改这里即可
        name: 'Nexus Mods 下载增强',
        namespace: 'e8.nexusmods.download',
        description: {
          '': 'Nexus Mods 下载增强：按 mod 归档到「游戏名/Mod名」、断点续传、图片与 aria2 下载。界面用 Web Component + Shadow DOM 隔离，与任何同类脚本都不冲突。',
          en: 'Nexus Mods download enhancements: per-mod folders, resumable downloads, image and aria2 downloads. UI rendered in isolated Web Components, so it never collides with other scripts.',
        },
        match: ['https://www.nexusmods.com/*'],
        'run-at': 'document-start',
        grant: [
          'GM_getValue',
          'GM_setValue',
          'GM_deleteValue',
          'GM_xmlhttpRequest',
          'GM_registerMenuCommand',
          // 手机上唯一能落盘的通道：FSA 在 Android 与 Firefox 上一律没有
          'GM_download',
        ],
      },
      build: {
        // 产物里实际用到哪些 GM_* 就注入哪些，避免手写 grant 列表漏项
        autoGrant: true,
      },
    }),
  ],
});
