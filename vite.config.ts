import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import monkey from 'vite-plugin-monkey';

/**
 * 脚本图标：内联成 data URI。
 *
 * 用内联而不是外链 URL：离线安装、或仓库改名/私有化时图标照样显示。
 * 读 SVG 再转 base64，而不是把 base64 串硬编码在这里 —— 换图标只改 assets/icon.svg。
 */
const ICON_DATA_URI = `data:image/svg+xml;base64,${readFileSync(
  new URL('./assets/icon.svg', import.meta.url),
).toString('base64')}`;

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
        name: 'Nexus Mods Downloader',
        // 用仓库地址做唯一标识：与作者账号绑定，仓库改名时同步改这里即可
        namespace: 'https://github.com/EIGHTfs/Userscript-nexusmods-downloader',
        description: {
          '': '按 mod 建文件夹归档文件与图片，支持 aria2 远程下载、断点续传与已下载标记。',
          en: 'Per-mod folders for files and images, aria2 remote downloads, resumable transfers and downloaded markers for Nexus Mods.',
        },
        icon: ICON_DATA_URI,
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
