// ==UserScript==
// @name         Nexus Mods 增强（下载增强版）
// @name:en      Nexus Mods Enhancer (Download Enhanced)
// @namespace    nexusmods-enhancer-e8
// @version      1.8.2
// @description  ⚠ 不能与原版「Nexus Mods 增强」共存，装前请先卸载原版。下载增强：按 mod 归档到「游戏名/Mod名」，断点续传、进度条、已下载标记、图片与合集下载，可交给 aria2 下载（刷新后自动接回进度）。原版功能仍在。
// @description:en  ⚠ Does NOT coexist with the original "Nexus Mods 增强" — uninstall it first. Download enhancements: per-mod folders, resumable downloads, progress bars, downloaded markers, image/collection download, and handing tasks to aria2 (progress restored after reload). Original features kept.
// @icon         data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 128 128'><rect x='3' y='3' width='122' height='122' rx='26' fill='%2316161B' stroke='%23302F38' stroke-width='2'/><rect x='26' y='32' width='15' height='64' rx='2' fill='%23F5F3EE'/><rect x='73' y='32' width='15' height='64' rx='2' fill='%23F5F3EE'/><path d='M40 32h15L73 96H58z' fill='%23DA8E35'/><path d='M102 12l3 9 9 3-9 3-3 9-3-9-9-3 9-3z' fill='%23D34A4A'/></svg>
// @author       SmallRob, EIGHTfs
// @match        https://www.nexusmods.com/*
// @grant        GM_addStyle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @grant        GM_xmlhttpRequest
// @grant        GM_deleteValue
// @grant        GM_download
// @grant        unsafeWindow
// @connect      staticdelivery.nexusmods.com
// @connect      api.nexusmods.com
// @connect      store.steampowered.com
// @connect      api.deepseek.com
// @connect      api.openai.com
// @connect      *
// @run-at       document-start
// @license      MIT
// @tag          NexusMods
// ==/UserScript==

// 基于 SmallRob 的「Nexus Mods 增强」1.3.3（MIT 许可）修改维护。
// 原脚本：https://scriptcat.org/zh-CN/script-show-page/8917
// 依据 MIT 许可保留原作者署名；namespace 使用本增强版自身标识，避免与原脚本冲突被当作同一脚本覆盖。
// 主要改动：按 mod 归档下载（游戏名/Mod 名）、断点续传、已下载标记、脚本设置面板、
//           图片独立下载、合集批量下载与进度条。

(function () {
    'use strict';

    const VERSION = '1.8.2';
    const API = 'https://api.nexusmods.com/v2/graphql';
    const LOG_PREFIX = '[N网增强]';
    const AI_DEFAULT_URL = 'https://api.deepseek.com/v1/chat/completions';
    const AI_DEFAULT_MODEL = 'deepseek-chat';
    const AI_MAX_DESC = 12000;      // 送给 AI 的描述正文上限（字符）
    const AI_TIMEOUT = 120000;

    // ==================== 配置 ====================

    // aria2 并发连接数的默认值与取值范围；具体地址由使用者在设置面板填
    const DEFAULT_ARIA2_SPLIT = 8;
    const ARIA2_SPLIT_MIN = 1;
    const ARIA2_SPLIT_MAX = 16;

    // 回填「已下载」时一次翻多少条 aria2 历史记录。
    // aria2 默认只保留最近 1000 条结果（--max-download-result），这里取满即可；
    // 设上限是为了万一实例被调大了保留量，也别把整份历史一口气拉进内存。
    const DL_ARIA2_BACKFILL_LIMIT = 1000;

    const DEFAULTS = {
        pageSize: 80,      // 每页条数：20 / 40 / 60 / 80（服务端硬上限 80）
        view: 'enhanced',  // enhanced | native
        zhUI: true,        // 界面中文化
        badges: true,      // 模组语言徽章
        sortBy: 'createdAt',
        sortDir: 'DESC',
        minDownloads: 0,   // 下载量下限
        minEndorsements: 0,// 点赞数下限
        maxSizeMB: 0,      // 文件大小上限（MB）
        keyword: '',       // 关键词
        chips: { zh: false, zht: false, tr: false, hot: false }, // 快捷筛选状态
        skipWait: true,    // 下载等待页自动跳过
        dlGap: 5,          // 合集批量下载间隔（秒）
        dlFolder: true,    // 按 mod 名建文件夹归档（GM_download 子目录）
        // 图片不跟着压缩包一起下：图库动辄十几张，顺带请求既费流量也拖慢队列。
        // 已改为面板上独立的「下载图片」按钮；此字段仅保留以兼容旧配置，代码不再读取。
        dlImagesWithMod: false,
        dlImgLimit: 12,    // 单个 mod 最多下载几张图片（0 = 不限）
        // aria2 远程下载：地址留空表示不启用，文件行不出现「发送到 aria2」按钮。
        // 地址与 token 由使用者在设置面板里填，代码里不写任何默认主机，换设备只需改配置。
        aria2Url: '',      // RPC 地址，形如 http://<设备地址>:<端口>/jsonrpc
        aria2Token: '',    // 与 aria2 的 --rpc-secret 一致；留空表示该实例没开鉴权
        aria2Split: DEFAULT_ARIA2_SPLIT,  // 每个任务的并发连接数（同时作用于 split 与 max-connection-per-server）
        // aria2 那台机器上的归档根目录（绝对路径）。填了就按 <游戏名>/<Mod名>/ 归档，
        // 留空则用 aria2 自己的 --dir，不建子目录。
        aria2BaseDir: ''
    };

    let CFG = Object.assign({}, DEFAULTS);
    try {
        const saved = JSON.parse(GM_getValue('nme.cfg', '{}') || '{}');
        if (saved && typeof saved === 'object') Object.assign(CFG, saved);
    } catch (e) { /* 配置损坏则用默认值 */ }

    function saveCfg() {
        try { GM_setValue('nme.cfg', JSON.stringify(CFG)); } catch (e) { /* 忽略 */ }
    }

    const DEBUG = false;
    function dbg(...args) { if (DEBUG) console.log(LOG_PREFIX, ...args); }

    // ==================== 通用工具 ====================

    const $ = (sel, root) => (root || document).querySelector(sel);

    /**
     * 页面真实 window（unsafeWindow）。
     * 账号、File System Access、indexedDB 这些能力挂在页面上下文里，
     * 沙箱里的 window 可能是代理对象，读不到站点自己写的全局变量（如 USER_ID）。
     */
    function pageWin() {
        return (typeof unsafeWindow !== 'undefined' && unsafeWindow) ? unsafeWindow : window;
    }

    /**
     * 创建元素的一行写法：el('button', { id: 'x', className: 'y', text: '下载' }, [子节点…])
     * 原先到处是 createElement + 逐行赋 id/className，重复且容易漏设置。
     */
    const el = (tag, attrs, children) => {
        const node = document.createElement(tag);
        if (attrs) {
            Object.keys(attrs).forEach(function (key) {
                const value = attrs[key];
                if (value == null) return;
                if (key === 'text') node.textContent = value;
                else if (key === 'html') node.innerHTML = value;
                // className / value / checked 这类是 DOM 属性而非 HTML attribute，
                // 用 setAttribute 设不上（className 尤其致命：class 设不上 → 样式全失效）
                else if (key in node) node[key] = value;
                else node.setAttribute(key, value);
            });
        }
        (children || []).forEach(function (child) {
            if (child) node.appendChild(child);
        });
        return node;
    };

    /** 绑定事件：节点可能不存在时静默跳过，省掉一层 if 判断 */
    const on = (node, type, handler) => {
        if (node && node.addEventListener) node.addEventListener(type, handler);
        return node;
    };
    const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

    function fmtNum(n) {
        if (n === null || n === undefined) return '—';
        return Number(n).toLocaleString('en-US');
    }

    function fmtSize(bytes) {
        if (!bytes && bytes !== 0) return '—';
        const units = ['B', 'KB', 'MB', 'GB', 'TB'];
        let v = Number(bytes), i = 0;
        while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
        return (i === 0 ? v : v.toFixed(1)) + units[i];
    }

    /** 相对时间（中文） */
    function fmtRelative(iso) {
        if (!iso) return '—';
        const t = new Date(iso).getTime();
        if (!isFinite(t)) return '—';
        const diff = Date.now() - t;
        const min = Math.floor(diff / 60000);
        if (min < 1) return '刚刚';
        if (min < 60) return min + ' 分钟前';
        const hr = Math.floor(min / 60);
        if (hr < 24) return hr + ' 小时前';
        const day = Math.floor(hr / 24);
        if (day < 30) return day + ' 天前';
        const mo = Math.floor(day / 30);
        if (mo < 12) return mo + ' 个月前';
        return Math.floor(mo / 12) + ' 年前';
    }

    /** 日期（中文） */
    function fmtDate(iso) {
        if (!iso) return '—';
        const d = new Date(iso);
        if (isFinite(d.getTime())) return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日';
        return '—';
    }

    function debounce(fn, ms) {
        let t = null;
        return function () {
            const args = arguments, self = this;
            clearTimeout(t);
            t = setTimeout(() => fn.apply(self, args), ms);
        };
    }

    // ==================== 中文字典 ====================
    // 只做「整段文本完全匹配」的替换，避免误伤句子内部单词。

    const ZH = {
        'Show filters': '显示筛选',
        'Hide filters': '隐藏筛选',
        'Filter': '筛选',
        'Sort': '排序',
        'All time': '全部时间',
        'Date Published': '发布日期',
        'Desc': '降序',
        'Asc': '升序',
        'Endorsements': '点赞数',
        'Downloads': '下载量',
        'Unique Downloads': '独立下载量',
        'Last Updated': '最近更新',
        'Mod Name': '模组名称',
        'File Size': '文件大小',
        'Last Comment': '最近评论',
        'Surprise': '随机惊喜',
        'Category': '分类',
        'Tags': '标签',
        'Search parameters': '搜索参数',
        'Title': '标题',
        'Description': '描述',
        'Author': '作者',
        'Uploader': '上传者',
        'Includes': '包含',
        'Excludes': '排除',
        'Apply': '应用',
        'Show Tags': '显示标签',
        'Language support': '语言支持',
        'Content options': '内容选项',
        'File size': '文件大小',
        'No min': '最小值',
        'No max': '最大值',
        'Mod options': '模组选项',
        'Previous page': '上一页',
        'Next page': '下一页',
        'Go': '跳转',
        'Log in': '登录',
        'Sign up': '注册',
        'Download App': '下载客户端',
        'Search': '搜索',
        'Files': '文件',
        'Images': '图片',
        'Videos': '视频',
        'Posts': '帖子',
        'Bugs': '问题',
        'Logs': '日志',
        'Stats': '统计',
        'My mods': '我的模组',
        'My media': '我的媒体',
        'My collections': '我的合集',
        'News': '新闻',
        'Support': '支持',
        'Community': '社区',
        'Media': '媒体',
        'Collections': '合集',
        'Games': '游戏',
        'Mods': '模组',
        'Account': '账户',
        'Messages': '消息',
        'Notifications': '通知',
        'Premium': '高级会员',
        'Get more': '获取更多',
        'Learn more': '了解更多',
        'Edit': '编辑',
        'Remove': '移除',
        'Download': '下载',
        'Install': '安装',
        'Update': '更新',
        'Loading': '加载中',
        'Error': '错误',
        'Retry': '重试',
        'Close': '关闭',
        'Cancel': '取消',
        'Save': '保存',
        'Done': '完成',
        'Enabled': '启用',
        'Disabled': '禁用',
        'Followers': '关注者',
        'Posts ': '帖子 ',
        // —— 站点公共区域 ——
        'Page': '页',
        'to': '至',
        'Home': '首页',
        'Clear game filter': '清除游戏筛选',
        'Skip to content': '跳到正文',
        "Browse the internet's best mods": '浏览全网最好的模组',
        'Premium features': '高级功能',
        'Mod faster with premium': '开通高级会员，下载更快',
        'Discover': '发现',
        'All games': '所有游戏',
        'All mods': '所有模组',
        'New mods': '最新模组',
        'Popular mods': '热门模组',
        'Trending mods': '趋势模组',
        'All collections': '所有合集',
        'All images': '所有图片',
        'Help': '帮助',
        'Wiki': 'Wiki',
        'API': 'API',
        'Feedback': '反馈',
        'Report a bug': '报告缺陷',
        'Unban requests': '解封申请',
        'DMCA': 'DMCA',
        'Forums': '论坛',
        'Discord': 'Discord',
        'Support authors': '支持作者',
        'Contact us': '联系我们',
        'Manage cookie settings': '管理 Cookie 设置',
        'Statistics': '统计',
        'Careers': '加入我们',
        'About us': '关于我们',
        'Terms of Service': '服务条款',
        'Privacy Policy': '隐私政策',
        'Members': '会员',
        'Kudos': 'Kudos 积分',
        'Server info': '服务器信息',
        'Network stats': '网络状态',
        'Make mods. Earn rewards.': '创作模组，赚取奖励。',
        'Learn More': '了解更多',
        // —— 筛选面板 ——
        'Hide translations': '隐藏翻译',
        'Hide adult content': '隐藏成人内容',
        'Show only adult content': '仅显示成人内容',
        'Supported by Vortex': '支持 Vortex',
        'Show only updated mods': '仅显示有更新的模组',
        'Minimum': '最小值',
        'Maximum': '最大值',
        // —— 模组详情页 ——
        'Requirements': '依赖',
        'Conflicts': '冲突',
        'Installation': '安装',
        'Manual': '手动',
        'Automatic': '自动',
        'Mod ID': '模组 ID',
        'File ID': '文件 ID',
        'Created': '创建于',
        'Updated': '更新于',
        'Size': '大小',
        'Type': '类型',
        'Version': '版本',
        'Game version': '游戏版本',
        'Preview': '预览',
        'Report': '举报',
        'Comments': '评论',
        'Leave a comment': '发表评论',
        'Moderator': '管理员',
        'Views': '浏览量',
        'Replies': '回复',
        // —— 搜索参数占位符 ——
        'Title contains': '标题包含',
        'Description contains': '描述包含',
        'Author contains': '作者包含',
        'Uploader contains': '上传者包含',
        // —— 模组分类（Nexus 全站统一分类表）——
        'Alchemy': '炼金',
        'Animation': '动画',
        'Armour': '护甲',
        'Armour - Shields': '护甲 - 盾牌',
        'Audio': '音频',
        'Body, Face, and Hair': '身体、面部与发型',
        'Bug Fixes': '缺陷修复',
        'Buildings': '建筑',
        'Cheats and God items': '作弊与神器',
        'Cities, Towns, Villages, and Hamlets': '城镇与村庄',
        'Clothing and Accessories': '服装与配饰',
        'Collectables, Treasure Hunts, and Puzzles': '收藏品、寻宝与解谜',
        'Combat': '战斗',
        'Crafting': '制作',
        'Creatures and Mounts': '生物与坐骑',
        'Dungeons': '地下城',
        'Environmental': '环境',
        'Followers & Companions': '随从与同伴',
        'Followers & Companions - Creatures': '随从与同伴 - 生物',
        'Gameplay': '玩法',
        'Guilds/Factions': '公会/阵营',
        'Immersion': '沉浸',
        'Items and Objects - Player': '物品与物件 - 玩家',
        'Items and Objects - World': '物品与物件 - 世界',
        'Locations - New': '地点 - 新增',
        'Locations - Vanilla': '地点 - 原版',
        'Magic - Gameplay': '魔法 - 玩法',
        'Magic - Spells & Enchantments': '魔法 - 法术与附魔',
        'Miscellaneous': '杂项',
        'Modders Resources': '创作者资源',
        'Models and Textures': '模型与材质',
        'NPC': 'NPC',
        'Overhauls': '全面重制',
        'Patches': '补丁',
        'Player homes': '玩家住宅',
        'Presets - ENB and ReShade': '预设 - ENB 与 ReShade',
        'Quests and Adventures': '任务与冒险',
        'Races, Classes, and Birthsigns': '种族、职业与命星',
        'Save Games': '存档',
        'Shouts': '吼叫',
        'Skills and Leveling': '技能与升级',
        'Stealth': '潜行',
        'User Interface': '用户界面',
        'Utilities': '工具',
        'Visuals and Graphics': '视觉与画面',
        'VR': 'VR',
        'Weapons': '武器',
        'Weapons and Armour': '武器与护甲',
        // —— 语言（筛选面板 / 标签）——
        'Simplified Chinese': '简体中文',
        'Traditional Chinese': '繁体中文',
        'English': '英语',
        'German': '德语',
        'French': '法语',
        'Spanish': '西班牙语',
        'Russian': '俄语',
        'Japanese': '日语',
        'Korean': '韩语',
        'Polish': '波兰语',
        'Portuguese': '葡萄牙语',
        'Italian': '意大利语',
        'Turkish': '土耳其语',
        'Czech': '捷克语',
        'Hungarian': '匈牙利语',
        'Ukrainian': '乌克兰语',
        'Dutch': '荷兰语',
        'Arabic': '阿拉伯语',
        'Vietnamese': '越南语',
        'Indonesian': '印尼语',
        'Afrikaans': '南非荷兰语',
        'Chinese': '中文'
    };

    const RE_RESULTS = /^([\d,]+)\s+results$/;
    const RE_ITEMS = /^(\d+)\s+Items$/;
    // 「名称 (1,234)」形式：分类 / 语言 / 标签的计数行
    const RE_COUNTED = /^([^()]+?)\s*\(\s*[\d,]+\s*\)$/;

    // ==================== React 水合（hydration）兼容 ====================
    // Nexus 是 Next.js（React 19）站点，服务端渲染出英文文本，客户端再水合。
    // 如果在水合完成前改写文本节点，React 会判定「服务端文本与客户端不一致」，
    // 抛出 Minified React error #418，并把整棵树改成客户端重新渲染 ——
    // 结果就是我们的中文被 React 冲掉，同时控制台报错。
    //
    // 判定方式：React 水合过的宿主元素上会挂 __reactFiber$ / __reactProps$ 标记。
    // 只有「父元素已被 React 接管」的文本才允许改写，其余留给后续扫描。

    const REACT_FIBER = '__reactFiber$';
    const REACT_PROPS = '__reactProps$';

    /** 元素是否已被 React 接管（已水合或已渲染） */
    function isReactManaged(el) {
        if (!el) return false;
        try {
            for (const k in el) {
                if (k.indexOf(REACT_FIBER) === 0 || k.indexOf(REACT_PROPS) === 0) return true;
            }
        } catch (e) { /* 忽略：个别元素可能抛错 */ }
        return false;
    }

    /** 文本节点所在位置是否已被 React 接管 */
    function isTextNodeHydrated(node) {
        const p = node && node.parentElement;
        if (!p) return false;
        if (isReactManaged(p)) return true;
        // 向上再找一层：React 可能把文本挂在更外层的宿主元素上
        const up = p.parentElement;
        return !!(up && isReactManaged(up));
    }

    /** 页面里是否存在 React 接管过的元素（用来判断站点是否走 React 水合） */
    function pageHasReact() {
        if (state.reactSeen) return true;
        const probes = ['#__next', '#root', 'main', 'body > div'];
        for (let i = 0; i < probes.length; i++) {
            const el = $(probes[i]);
            if (el && isReactManaged(el)) { state.reactSeen = true; return true; }
        }
        return false;
    }

    /**
     * 站点是否为 React / Next.js 应用。
     * 只看首屏 HTML 里就存在的标记（__NEXT_DATA__ / #__next 等），
     * 这些在 init() 执行时（DOMContentLoaded）一定已经解析完。
     */
    function detectReactApp() {
        try {
            if (typeof window.__NEXT_DATA__ !== 'undefined') return true;
            if (window.__next_f || (window.next && window.next.version)) return true;
            if (document.querySelector('#__next, #root, [data-reactroot]')) return true;
        } catch (e) { /* 忽略 */ }
        return false;
    }

    /** React 接管并水合的根容器（上面挂 __reactContainer$ 标记） */
    function findReactContainer() {
        if (state.reactContainer !== null) return state.reactContainer;
        const cands = ['#__next', '#root', 'body', 'main'];
        for (let i = 0; i < cands.length; i++) {
            const el = $(cands[i]);
            if (!el) continue;
            for (const k in el) {
                if (k.indexOf('__reactContainer$') === 0) { state.reactContainer = el; return el; }
            }
        }
        return null;
    }

    /**
     * 水合是否已经开始提交。
     * React 提交时会给宿主元素挂 __reactFiber$ / __reactProps$；
     * 提交前一个标记都没有，此时改写文本必然触发 #418。
     */
    function reactHydrated() {
        if (state.reactContainer === null) findReactContainer();
        const container = state.reactContainer;
        if (container) {
            const kids = container.querySelectorAll('*');
            const n = Math.min(kids.length, 60);
            for (let j = 0; j < n; j++) {
                if (isReactManaged(kids[j])) { state.hydrated = true; return true; }
            }
            if (kids.length) return false;
        }
        // 没有容器标记时，退回到通用探测
        const roots = ['main', 'body'];
        for (let i = 0; i < roots.length; i++) {
            const root = $(roots[i]);
            if (!root) continue;
            const kids = root.querySelectorAll('*');
            const n = Math.min(kids.length, 60);
            for (let j = 0; j < n; j++) {
                if (isReactManaged(kids[j])) { state.hydrated = true; return true; }
            }
            if (kids.length) return false;
        }
        return false;
    }

    /**
     * 这个文本节点现在能不能改？
     *
     * React 水合时会逐个比对服务端文本与客户端文本；只要在水合提交前
     * 改动了任何一处文本，React 就报 #418 并把整棵树改成客户端重渲染
     * （我们的中文随之被冲掉）。
     *
     * 判定顺序：
     *  1. 非 React 站点 → 随便改；
     *  2. React 站点但还没提交 → 一律不改；
     *  3. 父元素已被 React 接管 → 该处文本比对已完成，可以改；
     *  4. 在 React 容器之外 → 与 React 无关，可以改；
     *  5. 在容器内但父元素还没被接管 → 可能仍在水合（Suspense 分块提交），先跳过。
     */
    function canTranslateNode(node) {
        if (!state.reactApp) return true;
        if (!state.hydrated) return false;
        const p = node.parentElement;
        if (!p) return false;
        if (isReactManaged(p)) return true;
        const container = state.reactContainer || findReactContainer();
        if (container && !container.contains(p)) return true;
        return false;
    }

    // 脚本自己插入的界面不参与中文化，避免词表误伤（例如状态文案里的英文单词）
    const OWN_UI_SEL = '#nme-panel,#nme-ai-bar,#nme-dl-bar,#nme-toast,#nme-hist-bar,#nme-ai-cfg-modal,#nme-dock';

    function translateTree(root) {
        if (!root) return;
        const skipTags = { SCRIPT: 1, STYLE: 1, TEXTAREA: 1, INPUT: 1, OPTION: 1, SELECT: 1, NOSCRIPT: 1 };
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
            acceptNode: function (node) {
                if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
                const p = node.parentElement;
                if (!p) return NodeFilter.FILTER_REJECT;
                if (skipTags[p.tagName]) return NodeFilter.FILTER_REJECT;
                if (p.isContentEditable) return NodeFilter.FILTER_REJECT;
                if (p.closest(OWN_UI_SEL)) return NodeFilter.FILTER_REJECT;
                // React 水合中的文本不能动：改写会触发 React #418 并被 React 冲掉
                if (!canTranslateNode(node)) return NodeFilter.FILTER_REJECT;
                return NodeFilter.FILTER_ACCEPT;
            }
        });
        const nodes = [];
        while (walker.nextNode()) nodes.push(walker.currentNode);

        for (let i = 0; i < nodes.length; i++) {
            const n = nodes[i];
            const raw = n.nodeValue;
            const trimmed = raw.trim();
            if (!trimmed) continue;
            if (Object.prototype.hasOwnProperty.call(ZH, trimmed)) {
                n.nodeValue = raw.replace(trimmed, ZH[trimmed]);
                continue;
            }
            let m = RE_RESULTS.exec(trimmed);
            if (m) { n.nodeValue = raw.replace(trimmed, '共 ' + m[1] + ' 条结果'); continue; }
            m = RE_ITEMS.exec(trimmed);
            if (m) { n.nodeValue = raw.replace(trimmed, m[1] + ' 条'); continue; }
            m = RE_COUNTED.exec(trimmed);
            if (m) {
                const base = m[1].trim();
                if (Object.prototype.hasOwnProperty.call(ZH, base)) {
                    n.nodeValue = raw.replace(base, ZH[base]);
                }
            }
        }

        const attrs = ['aria-label', 'title', 'placeholder'];
        const els = root.querySelectorAll ? root.querySelectorAll('[aria-label],[title],[placeholder]') : [];
        for (let i = 0; i < els.length; i++) {
            const el = els[i];
            if (el.isContentEditable || el.closest(OWN_UI_SEL)) continue;
            for (let j = 0; j < attrs.length; j++) {
                const v = el.getAttribute(attrs[j]);
                if (v && Object.prototype.hasOwnProperty.call(ZH, v)) el.setAttribute(attrs[j], ZH[v]);
            }
        }
    }

    // ==================== 语言徽章 ====================

    const SUFFIX_HANS = /[-_](CHS|CH|简中|简体中文|CN|中文)\s*(?:v?\d[\d.]*)?\s*$/i;
    const SUFFIX_HANT = /[-_](CHT|繁中|繁体中文|TC)\s*(?:v?\d[\d.]*)?\s*$/i;

    /**
     * 从模组名后缀 + 作者打的标签推断语言徽章。
     * 注意：Nexus 的语言标签只有「Chinese」而没有区分简/繁，
     * 因此带标签时只能给「中文」，简繁区分仅靠名称后缀（社区惯例 -CHS / -CHT）。
     */
    function detectBadges(mod) {
        const badges = [];
        const name = mod.name || '';
        const tags = (mod.tags || []).map(t => t.name);

        if (SUFFIX_HANT.test(name)) badges.push({ cls: 'nme-badge-hant', text: '繁中' });
        else if (SUFFIX_HANS.test(name)) badges.push({ cls: 'nme-badge-hans', text: '简中' });
        else if (tags.indexOf('Chinese') >= 0) badges.push({ cls: 'nme-badge-zh', text: '中文' });

        if (tags.indexOf('Translation') >= 0) badges.push({ cls: 'nme-badge-tr', text: '翻译' });
        if (mod.directDownloadEnabled === true) badges.push({ cls: 'nme-badge-direct', text: '直链' });
        return badges;
    }

    // ==================== GraphQL 客户端 ====================

    const Q_MODS = `query ModsListing($count: Int = 0, $facets: ModsFacet, $filter: ModsFilter, $offset: Int, $postFilter: ModsFilter, $sort: [ModsSort!]) {
  mods(count: $count, facets: $facets, filter: $filter, offset: $offset, postFilter: $postFilter, sort: $sort, viewUserBlockedContent: false) {
    facetsData
    nodes {
      modId
      name
      summary
      downloads
      endorsements
      fileSize
      createdAt
      updatedAt
      thumbnailUrl
      game { domainName name }
      modCategory { categoryId name }
      uploader { name memberId avatar }
      tags { name }
      directDownloadEnabled
    }
    totalCount
  }
}`;

    async function queryMods(variables) {
        const res = await fetch(API, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'x-graphql-operationname': 'ModsListing'
            },
            credentials: 'include',
            body: JSON.stringify({ query: Q_MODS, variables: variables, operationName: 'ModsListing' })
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const json = await res.json();
        if (json.errors && json.errors.length) {
            throw new Error(json.errors[0].message || 'GraphQL error');
        }
        return json.data.mods;
    }

    // ==================== AI 配置与通用请求 ====================

    const aiCfg = {
        url: AI_DEFAULT_URL,
        key: '',
        model: AI_DEFAULT_MODEL
    };
    try {
        const savedAi = JSON.parse(GM_getValue('nme.ai', '{}') || '{}');
        if (savedAi && typeof savedAi === 'object') Object.assign(aiCfg, savedAi);
    } catch (e) { /* 忽略 */ }

    function saveAiCfg() {
        try { GM_setValue('nme.ai', JSON.stringify(aiCfg)); } catch (e) { /* 忽略 */ }
    }

    function aiConfigured() { return !!(aiCfg.key && aiCfg.url && aiCfg.model); }

    /**
     * 通用 HTTP 请求：优先 GM_xmlhttpRequest（可跨域、可读 Steam 页面），
     * 缺失时回退 fetch。返回 { status, text }。
     */
    function request(opts) {
        const method = opts.method || 'GET';
        const timeout = opts.timeout || 30000;
        if (typeof GM_xmlhttpRequest === 'function') {
            return new Promise(function (resolve, reject) {
                GM_xmlhttpRequest({
                    method: method,
                    url: opts.url,
                    headers: opts.headers || {},
                    data: opts.body,
                    timeout: timeout,
                    onload: function (r) { resolve({ status: r.status, text: r.responseText || '' }); },
                    onerror: function () { reject(new Error('网络请求失败')); },
                    ontimeout: function () { reject(new Error('请求超时')); }
                });
            });
        }
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, timeout);
        return fetch(opts.url, {
            method: method,
            headers: opts.headers || {},
            body: opts.body,
            signal: ctrl ? ctrl.signal : undefined
        }).then(function (r) {
            clearTimeout(timer);
            return r.text().then(function (t) { return { status: r.status, text: t }; });
        }, function (e) { clearTimeout(timer); throw e; });
    }

    /** 调用 OpenAI / DeepSeek 兼容接口，返回纯文本内容 */
    async function callAi(prompt, opts) {
        opts = opts || {};
        // 允许临时传入配置（用于「测试」按钮），避免改写全局 aiCfg 与进行中的请求打架
        const cfg = Object.assign({}, aiCfg, opts.cfg || {});
        if (!cfg.key || !cfg.url || !cfg.model) throw new Error('未配置 AI 接口，请点「AI 配置」填写');
        let res;
        try {
            res = await request({
                method: 'POST',
                url: cfg.url,
                timeout: opts.timeout || AI_TIMEOUT,
                headers: {
                    'content-type': 'application/json',
                    'authorization': 'Bearer ' + cfg.key
                },
                body: JSON.stringify({
                    model: cfg.model,
                    messages: [{ role: 'user', content: prompt }],
                    temperature: opts.temperature != null ? opts.temperature : 0.3,
                    max_tokens: opts.maxTokens || 4096
                })
            });
        } catch (e) {
            throw new Error('AI 请求失败：' + (e && e.message || e));
        }
        if (res.status < 200 || res.status >= 300) {
            let detail = '';
            try {
                const j = JSON.parse(res.text);
                detail = (j.error && (j.error.message || j.error)) || j.message || '';
                if (typeof detail === 'object') detail = JSON.stringify(detail);
            } catch (e) { detail = (res.text || '').slice(0, 160); }
            throw new Error('AI HTTP ' + res.status + (detail ? '：' + detail : ''));
        }
        let json;
        try { json = JSON.parse(res.text); } catch (e) { throw new Error('AI 返回不是合法 JSON'); }
        const choice = (json.choices && json.choices[0]) || {};
        const content = (choice.message && choice.message.content) || '';
        if (!content) throw new Error('AI 返回内容为空');
        return content;
    }

    /** 从 AI 文本里提取第一个 JSON 对象 */
    function parseAiJson(text) {
        if (!text) throw new Error('AI 返回为空');
        let s = String(text).replace(/<(?:think|thinking)>[\s\S]*?<\/(?:think|thinking)>/gi, '').trim();
        s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
        const start = s.indexOf('{');
        if (start < 0) throw new Error('AI 返回中找不到 JSON');
        let depth = 0, inStr = false, esc = false;
        for (let i = start; i < s.length; i++) {
            const ch = s[i];
            if (esc) { esc = false; continue; }
            if (ch === '\\') { esc = true; continue; }
            if (ch === '"') { inStr = !inStr; continue; }
            if (inStr) continue;
            if (ch === '{') depth++;
            else if (ch === '}') {
                depth--;
                if (depth === 0) {
                    return JSON.parse(s.slice(start, i + 1));
                }
            }
        }
        throw new Error('AI 返回 JSON 未闭合（可能被截断）');
    }

    // —— 本地缓存：AI 结果（40 条）与中文找游戏（30 条）分开配额，互不挤占 ——

    function cacheGet(prefix, key) {
        try {
            const raw = GM_getValue(prefix + key, '');
            if (!raw) return null;
            const rec = typeof raw === 'string' ? JSON.parse(raw) : raw;
            if (!rec || !rec.v) return null;
            return rec;
        } catch (e) { return null; }
    }

    function cacheSet(prefix, idxKey, key, value, limit) {
        try {
            GM_setValue(prefix + key, JSON.stringify({ t: Date.now(), v: value }));
            let idx = [];
            try { idx = JSON.parse(GM_getValue(idxKey, '[]') || '[]'); } catch (e) { idx = []; }
            idx = idx.filter(function (k) { return k !== key; });
            idx.push(key);
            while (idx.length > limit) {
                const drop = idx.shift();
                try { GM_deleteValue(prefix + drop); } catch (e) { GM_setValue(prefix + drop, ''); }
            }
            GM_setValue(idxKey, JSON.stringify(idx));
        } catch (e) { /* 忽略缓存失败 */ }
    }

    function aiCacheGet(key) { return cacheGet('nme.ai.', key); }
    function aiCacheSet(key, value) { cacheSet('nme.ai.', 'nme.ai.idx', key, value, 40); }
    function gameCacheGet(key) { return cacheGet('nme.gc.', key); }
    function gameCacheSet(key, value) { cacheSet('nme.gc.', 'nme.gc.idx', key, value, 30); }


    // ==================== 中文游戏名 → Nexus 游戏 ====================
    //
    // 背景：Nexus 的游戏名/域名只有英文，中文关键词在它的搜索里必然 0 结果。
    // 链路：中文输入 →（本地常见别名表）→（Steam 国区搜索拿 appid）→ appdetails 取英文名
    //       → Nexus games(WILDCARD) → 游戏域名 → /games/<domain>/mods
    //
    // 说明：SGLV 的「中英文别名」是 appid → 中文名（小黑盒），方向相反且必须先有 appid，
    // 不能直接回答「中文→英文」；这里改用 Steam 国区搜索作为 appid 解析器，本地别名表兜底。

    const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff]/;

    /** 常见模组游戏的中文叫法。domain 均已在 Nexus 实测存在（2026-11-04）。 */
    const ZH_GAME_ALIASES = [
        { cn: ['上古卷轴5', '上古卷轴5天际', '老滚5', 'skyrim'], items: [{ name: 'Skyrim Special Edition', domain: 'skyrimspecialedition' }, { name: 'Skyrim', domain: 'skyrim' }] },
        { cn: ['辐射4', '异尘余生4', 'fallout4'], items: [{ name: 'Fallout 4', domain: 'fallout4' }] },
        { cn: ['赛博朋克2077', '赛博朋克', 'cyberpunk'], items: [{ name: 'Cyberpunk 2077', domain: 'cyberpunk2077' }] },
        { cn: ['艾尔登法环', '老头环', 'elden ring'], items: [{ name: 'Elden Ring', domain: 'eldenring' }] },
        { cn: ['博德之门3', '博德3', 'bg3'], items: [{ name: "Baldur's Gate 3", domain: 'baldursgate3' }] },
        { cn: ['巫师3', '巫师三', 'witcher3'], items: [{ name: 'The Witcher 3: Wild Hunt', domain: 'witcher3' }] },
        { cn: ['剑星', 'stellar blade'], items: [{ name: 'Stellar Blade', domain: 'stellarblade' }] },
        { cn: ['影之刃零', 'phantom blade zero', '影之刃'], items: [{ name: 'Phantom Blade Zero', domain: 'phantombladezero' }] },
        { cn: ['黑神话悟空', '黑神话', 'wukong'], items: [{ name: 'Black Myth: Wukong', domain: 'blackmythwukong' }] },
        { cn: ['怪物猎人荒野', '怪物猎人：荒野'], items: [{ name: 'Monster Hunter Wilds', domain: 'monsterhunterwilds' }] },
        { cn: ['怪物猎人世界', '怪物猎人：世界'], items: [{ name: 'Monster Hunter: World', domain: 'monsterhunterworld' }] },
        { cn: ['怪物猎人崛起', '怪物猎人：崛起'], items: [{ name: 'Monster Hunter Rise', domain: 'monsterhunterrise' }] },
        { cn: ['只狼'], items: [{ name: 'Sekiro: Shadows Die Twice', domain: 'sekiro' }] },
        { cn: ['最终幻想7重制版', '最终幻想7remake', 'ff7重制版'], items: [{ name: 'Final Fantasy VII Remake', domain: 'finalfantasy7remake' }] },
        { cn: ['最终幻想7重生', 'ff7重生'], items: [{ name: 'Final Fantasy VII Rebirth', domain: 'finalfantasy7rebirth' }] },
        { cn: ['星空', 'starfield'], items: [{ name: 'Starfield', domain: 'starfield' }] },
        { cn: ['霍格沃茨之遗', '霍格沃茨'], items: [{ name: 'Hogwarts Legacy', domain: 'hogwartslegacy' }] },
        { cn: ['龙之信条2'], items: [{ name: "Dragon's Dogma 2", domain: 'dragonsdogma2' }] },
        { cn: ['尼尔机械纪元', '尼尔自动人形'], items: [{ name: 'NieR: Automata', domain: 'nierautomata' }] },
        { cn: ['女神异闻录5', 'p5r'], items: [{ name: 'Persona 5 Royal', domain: 'persona5royal' }] },
        { cn: ['天国拯救2', '天国：拯救2'], items: [{ name: 'Kingdom Come: Deliverance II', domain: 'kingdomcomedeliverance2' }] },
        { cn: ['幻兽帕鲁', '帕鲁'], items: [{ name: 'Palworld', domain: 'palworld' }] },
        { cn: ['侠盗猎车手5', 'gta5', 'gta v'], items: [{ name: 'Grand Theft Auto V', domain: 'gta5' }] },
        { cn: ['荒野大镖客2', '大表哥2', 'rdr2'], items: [{ name: 'Red Dead Redemption 2', domain: 'reddeadredemption2' }] },
        { cn: ['泰拉瑞亚'], items: [{ name: 'Terraria', domain: 'terraria' }] },
        { cn: ['星露谷物语'], items: [{ name: 'Stardew Valley', domain: 'stardewvalley' }] },
        { cn: ['英灵神殿'], items: [{ name: 'Valheim', domain: 'valheim' }] },
        { cn: ['环世界', 'rimworld'], items: [{ name: 'Rimworld', domain: 'rimworld' }] },
        { cn: ['城市天际线2'], items: [{ name: 'Cities: Skylines II', domain: 'citiesskylines2' }] },
        { cn: ['模拟人生4'], items: [{ name: 'The Sims 4', domain: 'thesims4' }] },
        { cn: ['刺客信条起源'], items: [{ name: "Assassin's Creed Origins", domain: 'assassinscreedorigins' }] },
        { cn: ['战神5', '战神诸神黄昏'], items: [{ name: 'God of War Ragnarok', domain: 'godofwarragnarok' }] },
        { cn: ['战神4', '战神'], items: [{ name: 'God of War', domain: 'godofwar' }] },
        { cn: ['漫威蜘蛛侠2', '蜘蛛侠2'], items: [{ name: "Marvel's Spider-Man 2", domain: 'marvelsspiderman2' }] },
        { cn: ['地平线零之曙光'], items: [{ name: 'Horizon Zero Dawn', domain: 'horizonzerodawn' }] },
        { cn: ['死亡搁浅'], items: [{ name: 'Death Stranding', domain: 'deathstranding' }] },
        { cn: ['匹诺曹的谎言'], items: [{ name: 'Lies of P', domain: 'liesofp' }] },
        { cn: ['黑暗之魂3', '黑魂3'], items: [{ name: 'Dark Souls 3', domain: 'darksouls3' }] },
        { cn: ['黑暗之魂重制版', '黑魂1'], items: [{ name: 'Dark Souls Remastered', domain: 'darksoulsremastered' }] },
        { cn: ['幽浮2', 'xcom2'], items: [{ name: 'XCOM 2', domain: 'xcom2' }] },
        { cn: ['暗黑破坏神2重制版', '暗黑2重制版'], items: [{ name: 'Diablo II: Resurrected', domain: 'diablo2resurrected' }] },
        { cn: ['龙珠电光炸裂zero', '电光炸裂'], items: [{ name: 'Dragon Ball: Sparking ZERO', domain: 'dragonballsparkingzero' }] },
        { cn: ['铁拳8'], items: [{ name: 'Tekken 8', domain: 'tekken8' }] },
        { cn: ['街霸6', '街头霸王6'], items: [{ name: 'Street Fighter 6', domain: 'streetfighter6' }] },
        { cn: ['剑与魔法', 'blade and sorcery'], items: [{ name: 'Blade & Sorcery', domain: 'bladeandsorcery' }] },
        { cn: ['僵尸毁灭工程'], items: [{ name: 'Project Zomboid', domain: 'projectzomboid' }] },
        { cn: ['七日杀'], items: [{ name: '7 Days To Die', domain: '7daystodie' }] },
        { cn: ['孤岛惊魂6'], items: [{ name: 'Far Cry 6', domain: 'farcry6' }] },
        { cn: ['消逝的光芒2'], items: [{ name: 'Dying Light 2', domain: 'dyinglight2' }] },
        { cn: ['死亡岛2'], items: [{ name: 'Dead Island 2', domain: 'deadisland2' }] },
        { cn: ['深海迷航'], items: [{ name: 'Subnautica', domain: 'subnautica' }] },
        { cn: ['空洞骑士'], items: [{ name: 'Hollow Knight', domain: 'hollowknight' }] },
        { cn: ['传说之下'], items: [{ name: 'Undertale', domain: 'undertale' }] },
        { cn: ['亿万僵尸'], items: [{ name: 'They Are Billions', domain: 'theyarebillions' }] },
        { cn: ['幸福工厂'], items: [{ name: 'Satisfactory', domain: 'satisfactory' }] },
        { cn: ['异星工厂'], items: [{ name: 'Factorio', domain: 'factorio' }] },
        { cn: ['矮人要塞'], items: [{ name: 'Dwarf Fortress', domain: 'dwarffortress' }] }
    ];

    function normKey(s) {
        return String(s == null ? '' : s).toLowerCase()
            .replace(/[\s:：,，.。·'’"“”《》()（）\-—_]/g, '');
    }

    /** 本地别名表命中（按中文键长度降序，支持「上古卷轴5天际」这类包含式输入） */
    function matchLocalAliases(term) {
        const key = normKey(term);
        if (!key) return [];
        const hits = [];
        for (let i = 0; i < ZH_GAME_ALIASES.length; i++) {
            const entry = ZH_GAME_ALIASES[i];
            for (let j = 0; j < entry.cn.length; j++) {
                const k = normKey(entry.cn[j]);
                if (!k) continue;
                if (key === k || key.indexOf(k) >= 0 || (key.length >= 2 && k.indexOf(key) >= 0)) {
                    hits.push({ entry: entry, len: k.length });
                    break;
                }
            }
        }
        hits.sort(function (a, b) { return b.len - a.len; });
        const out = [];
        const seen = {};
        for (let i = 0; i < hits.length; i++) {
            const items = hits[i].entry.items || [];
            for (let j = 0; j < items.length; j++) {
                if (seen[items[j].domain]) continue;
                seen[items[j].domain] = 1;
                out.push({ name: items[j].name, domain: items[j].domain, modCount: null, source: '本地别名' });
            }
        }
        return out;
    }

    /** Steam 国区搜索（中文关键词）：返回 [{ appid, cn }] */
    async function steamSearchCn(term) {
        const url = 'https://store.steampowered.com/search/?term=' + encodeURIComponent(term) + '&l=schinese&cc=CN';
        const res = await request({ url: url, timeout: 20000, headers: { 'accept-language': 'zh-CN,zh;q=0.9' } });
        if (res.status !== 200) throw new Error('Steam 搜索 HTTP ' + res.status);
        const rows = [];
        const parts = res.text.split('data-ds-appid="');
        for (let i = 1; i < parts.length && rows.length < 8; i++) {
            const block = parts[i];
            const idm = block.match(/^(\d+)/);
            if (!idm) continue;
            const tm = block.match(/<span class="title">([^<]*)<\/span>/);
            if (!tm) continue;
            rows.push({ appid: idm[1], cn: tm[1] });
        }
        return rows;
    }

    /** Steam appdetails：取英文名 */
    async function steamEnglishName(appid) {
        const url = 'https://store.steampowered.com/api/appdetails?appids=' + appid + '&l=english&filters=basic';
        const res = await request({ url: url, timeout: 20000 });
        if (res.status !== 200) return '';
        let j;
        try { j = JSON.parse(res.text); } catch (e) { return ''; }
        const d = j && j[appid] && j[appid].data;
        return (d && d.name) || '';
    }

    /** 英文名候选：去商标符号 / 去版本后缀，逐级收缩 */
    function gameNameVariants(raw) {
        const base = String(raw || '').replace(/[™®©]/g, '').trim();
        const list = [];
        const add = function (s) {
            s = String(s || '').trim().replace(/\s+/g, ' ');
            if (s && list.indexOf(s) < 0) list.push(s);
        };
        add(base);
        add(base.split(/\s+[-—]\s+/)[0]);
        add(base.split(':')[0]);
        const words = base.split(/\s+/);
        if (words.length > 3) add(words.slice(0, 3).join(' '));
        if (words.length > 2) add(words.slice(0, 2).join(' '));
        return list;
    }

    /** Nexus games 名称模糊查询 */
    async function nexusGamesByName(name) {
        const q = 'query GameSearch($filter: GamesSearchFilter) { games(count: 6, filter: $filter) { nodes { id name domainName modCount } } }';
        const res = await fetch(API, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-graphql-operationname': 'GameSearch' },
            credentials: 'include',
            body: JSON.stringify({
                query: q,
                variables: { filter: { name: [{ op: 'WILDCARD', value: name }] } },
                operationName: 'GameSearch'
            })
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const json = await res.json();
        if (json.errors && json.errors.length) throw new Error(json.errors[0].message || 'GraphQL error');
        return (json.data && json.data.games && json.data.games.nodes) || [];
    }

    /**
     * 解析用户的输入 → 候选游戏列表。
     * 中文：本地别名优先，再 Steam 国区搜索；英文/域名：直接 Nexus games 模糊查。
     */
    async function resolveGame(term) {
        const raw = String(term || '').trim();
        if (!raw) return [];
        const cacheKey = 'cn.' + normKey(raw);
        const cached = gameCacheGet(cacheKey);
        if (cached && Date.now() - cached.t < 7 * 24 * 3600 * 1000) return cached.v;

        const out = [];
        const seen = {};
        const push = function (g) {
            const d = String(g.domain || g.domainName || '').toLowerCase();
            if (!d || seen[d]) return;
            seen[d] = 1;
            out.push({
                name: g.name || d,
                domain: d,
                modCount: g.modCount == null ? null : g.modCount,
                source: g.source || 'Nexus'
            });
        };

        matchLocalAliases(raw).forEach(push);
        // 本地别名命中就不必再走 Steam/GraphQL（快且稳定）
        if (out.length) {
            gameCacheSet(cacheKey, out);
            return out;
        }

        if (CJK_RE.test(raw)) {
            let rows = [];
            try { rows = await steamSearchCn(raw); } catch (e) { rows = []; }
            for (let i = 0; i < Math.min(rows.length, 3); i++) {
                let en = '';
                try { en = await steamEnglishName(rows[i].appid); } catch (e) { en = ''; }
                if (!en) continue;
                const variants = gameNameVariants(en);
                for (let v = 0; v < variants.length; v++) {
                    let games = [];
                    try { games = await nexusGamesByName(variants[v]); } catch (e) { games = []; }
                    if (games.length) {
                        for (let k = 0; k < games.length && k < 3; k++) {
                            games[k].source = 'Steam→Nexus';
                            push(games[k]);
                        }
                        break;
                    }
                }
            }
        } else {
            let games = [];
            try { games = await nexusGamesByName(raw); } catch (e) { games = []; }
            games.forEach(push);
        }

        if (out.length) gameCacheSet(cacheKey, out);
        return out;
    }

    // ==================== 模组详情：AI 翻译 / 分析 ====================

    function escapeHtml(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    const Q_GAME_BY_DOMAIN = `query GameByDomain($domain: String!) { game(domainName: $domain) { id name domainName modCount } }`;
    const Q_MOD_DETAIL = `query ModDetail($modId: ID!, $gameId: ID!) {
  mod(modId: $modId, gameId: $gameId) {
    modId name summary description version author createdAt updatedAt downloads endorsements fileSize pictureUrl
    viewerDownloaded
    game { id domainName name }
    modCategory { name }
    tags { name }
  }
}`;

    async function gqlRequest(query, variables, operationName) {
        const res = await fetch(API, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-graphql-operationname': operationName },
            credentials: 'include',
            body: JSON.stringify({ query: query, variables: variables, operationName: operationName })
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const json = await res.json();
        if (json.errors && json.errors.length) throw new Error(json.errors[0].message || 'GraphQL error');
        return json.data;
    }

    /** 拉取模组详情：先用 domain 换 gameId（mod 查询必须 gameId + modId） */
    async function fetchModDetail(domain, modId) {
        const g = await gqlRequest(Q_GAME_BY_DOMAIN, { domain: domain }, 'GameByDomain');
        const game = g && g.game;
        if (!game) throw new Error('未找到游戏：' + domain);
        const d = await gqlRequest(Q_MOD_DETAIL, { modId: modId, gameId: game.id }, 'ModDetail');
        if (!d || !d.mod) throw new Error('未找到模组 #' + modId);
        return d.mod;
    }

    /** Nexus 描述是 BBCode，转成适合喂给 AI 的纯文本 */
    function bbcodeToText(src) {
        let s = String(src || '');
        s = s.replace(/<br\s*\/?>/gi, '\n');
        s = s.replace(/\[img\][\s\S]*?\[\/img\]/gi, '');
        s = s.replace(/\[img=[^\]]*\][\s\S]*?\[\/img\]/gi, '');
        s = s.replace(/\[url=[^\]]*\]([\s\S]*?)\[\/url\]/gi, '$1');
        s = s.replace(/\[url\]([\s\S]*?)\[\/url\]/gi, '$1');
        s = s.replace(/\[\*\]/g, '- ');
        s = s.replace(/\[\/(?:b|i|u|s|size|color|center|left|right|quote|spoiler|code|font|list|indent|caption)\]/gi, '');
        s = s.replace(/\[(?:b|i|u|s|size=[^\]]*|color=[^\]]*|center|left|right|quote|spoiler|code|font=[^\]]*|list(?:=[^\]]*)?|indent|caption)\]/gi, '');
        s = s.replace(/&nbsp;/g, ' ');
        s = s.replace(/&amp;/g, '&');
        s = s.replace(/&#92;/g, '\\');
        s = s.replace(/[ \t]+\n/g, '\n');
        s = s.replace(/\n{3,}/g, '\n\n');
        return s.trim();
    }

    function modMetaLine(mod) {
        const parts = [];
        if (mod.version) parts.push('版本 ' + mod.version);
        if (mod.author) parts.push('作者 ' + mod.author);
        if (mod.modCategory && mod.modCategory.name) parts.push('分类 ' + mod.modCategory.name);
        if (mod.tags && mod.tags.length) parts.push('标签 ' + mod.tags.map(function (t) { return t.name; }).join('、'));
        if (mod.downloads != null) parts.push('下载 ' + fmtNum(mod.downloads));
        if (mod.endorsements != null) parts.push('点赞 ' + fmtNum(mod.endorsements));
        if (mod.fileSize != null) parts.push('大小 ' + fmtSize(mod.fileSize));
        if (mod.updatedAt) parts.push('更新 ' + fmtDate(mod.updatedAt));
        return parts.join(' · ');
    }

    function aiStatus(text, kind) {
        const el = $('#nme-ai-status');
        if (!el) return;
        el.textContent = text || '';
        el.className = 'nme-ai-status' + (kind ? ' nme-ai-status-' + kind : '');
    }

    function aiOutput() {
        const el = $('#nme-ai-out');
        if (el) el.hidden = false;
        return el;
    }

    function aiTextHtml(text) {
        return '<div class="nme-ai-text">' + escapeHtml(text).replace(/\n/g, '<br>') + '</div>';
    }

    // ==================== 浮动按钮坞（AI / 下载）====================
    // 原来 AI 条与下载条直接插在页面内容顶部（main / h1 之后），
    // 正好压在模组头图上，浅色文字叠在风景图上几乎看不清，
    // 也会把首屏版面顶乱。改成右下角一列浮动按钮 + 弹出式浮层：
    // 浮层用不透明底色，文字始终清晰，也不再遮挡页面内容。

    const FAB_SEC_AI = 'ai';
    const FAB_SEC_DL = 'dl';

    /**
     * 右下角统一浮动坞（所有浮动入口的唯一容器）。
     *
     * 之前胶囊（#nme-capsule）和按钮坞（#nme-fab）是两个独立的 fixed 容器，
     * 胶囊收起时面板只是 opacity:0，仍然占着 320x188 的布局空间，
     * 于是这个「透明大盒子」盖在按钮坞上方，把所有点击都吃掉了 ——
     * 表现为「⬇ 下载点了没反应」，实际命中的是 #nme-capsule 而不是按钮。
     *
     * 现在统一到一个 #nme-dock 里：
     *   - 按钮（AI / 下载 / 配置 / 增强视图）竖排在流内，永不重叠；
     *   - 弹出面板绝对定位在坞的上方，且两者互斥（开一个关另一个）；
     *   - 坞本身没有多余尺寸，不会再出现「透明容器挡点击」。
     */
    function ensureDock() {
        let dock = document.getElementById('nme-dock');
        if (dock) return dock;

        dock = document.createElement('div');
        dock.id = 'nme-dock';
        // 挂到 <html> 而不是 <body>：Nexus 是 Next.js 应用，React 回退重渲染时
        // 会把 body 下的内容整棵换掉（实测浮动坞 48ms 内就消失），
        // html 的直接子节点不在 React 管辖范围内，挂这里更稳。
        (document.documentElement || document.body).appendChild(dock);

        // 点击坞以外：收起浮动面板
        document.addEventListener('click', function (e) {
            if (!dock.contains(e.target)) {
                closeFab();
            }
        });

        return dock;
    }

    function mountFab(ctx) {
        if (!ctx) return null;
        if (ctx.mode !== 'detail' && ctx.mode !== 'collection') return null;

        const dock = ensureDock();

        // 模式变了（合集页 <-> 详情页 SPA 跳转）：先清掉上一套按钮与浮层再重建
        if (dock.getAttribute('data-fab-mode') !== ctx.mode) {
            const oldBtns = $('#nme-fab-btns');
            if (oldBtns) oldBtns.remove();
            const oldCard = $('#nme-fab-card');
            if (oldCard) oldCard.remove();
            dock.setAttribute('data-fab-mode', ctx.mode);
        }
        if ($('#nme-fab-btns')) return $('#nme-fab-btns');

        const card = el('div', { id: 'nme-fab-card', className: 'nme-fab-card' });
        card.hidden = true;
        card.innerHTML = [
            '<div class="nme-fab-head">',
            '  <span id="nme-fab-title" class="nme-fab-title"></span>',
            '  <button id="nme-fab-close" class="nme-fab-close" type="button" aria-label="关闭">✕</button>',
            '</div>',
            '<div id="nme-fab-body" class="nme-fab-body"></div>'
        ].join('');

        const btns = el('div', { id: 'nme-fab-btns', className: 'nme-fab-btns' });

        if (ctx.mode === 'detail') {
            const b = document.createElement('button');
            b.id = 'nme-fab-ai';
            b.className = 'nme-fab-btn nme-fab-btn-ai';
            b.type = 'button';
            b.textContent = '✦ AI';
            b.title = 'AI 翻译 / 分析';
            btns.appendChild(b);
        }

        const d = el('button', { id: 'nme-fab-dl', className: 'nme-fab-btn nme-fab-btn-dl' });
        d.type = 'button';
        d.textContent = ctx.mode === 'collection' ? '⬇ 合集下载' : '⬇ 下载';
        d.title = ctx.mode === 'collection' ? '合集批量下载' : '文件列表与一键下载';
        btns.appendChild(d);

        // AI 接口配置：独立浮动按钮，直接打开配置弹窗
        const c = el('button', { id: 'nme-fab-cfg', className: 'nme-fab-btn nme-fab-btn-cfg' });
        c.type = 'button';
        c.textContent = '⚙ 配置';
        c.title = 'AI 接口配置';
        btns.appendChild(c);

        dock.appendChild(card);
        dock.appendChild(btns);

        card.querySelector('#nme-fab-close').addEventListener('click', function () { closeFab(); });
        if (ctx.mode === 'detail') {
            btns.querySelector('#nme-fab-ai').addEventListener('click', function () { toggleFab(FAB_SEC_AI); });
        }
        btns.querySelector('#nme-fab-dl').addEventListener('click', function () { toggleFab(FAB_SEC_DL); });
        btns.querySelector('#nme-fab-cfg').addEventListener('click', function () {
            closeFab();
            openAiSettings();
        });

        return btns;
    }

    /** 浮层里的小节（AI / 下载）之间的切换 */
    function setFabSection(sec) {
        const card = $('#nme-fab-card');
        if (!card) return;
        const secs = card.querySelectorAll('.nme-fab-sec');
        for (let i = 0; i < secs.length; i++) {
            secs[i].classList.toggle('nme-fab-sec-on', secs[i].getAttribute('data-sec') === sec);
        }
        const titles = { ai: 'N网 AI · 翻译与分析', dl: 'N网 下载 · 文件与直链' };
        const t = $('#nme-fab-title');
        if (t) {
            if (sec === FAB_SEC_DL) {
                // 浮层里面板自己的 head 被 CSS 隐藏（避免双重标题），
                // 所以徽章渲染在这里，与面板 head 共用 renderPanelBadges
                t.innerHTML = renderPanelBadges(panelBadgesFromPage('N网 下载'));
            } else {
                t.textContent = titles[sec] || '';
            }
        }
        const btns = $('#nme-fab-btns');
        if (btns) {
            const ba = btns.querySelector('#nme-fab-ai');
            const bd = btns.querySelector('#nme-fab-dl');
            if (ba) ba.classList.toggle('nme-fab-btn-on', sec === FAB_SEC_AI);
            if (bd) bd.classList.toggle('nme-fab-btn-on', sec === FAB_SEC_DL);
        }
    }

    function openFab(sec) {
        const card = $('#nme-fab-card');
        if (!card) return;
        card.hidden = false;
        setFabSection(sec);
    }

    function toggleFab(sec) {
        const card = $('#nme-fab-card');
        if (!card) return;
        if (!card.hidden && card.querySelector('.nme-fab-sec-on[data-sec="' + sec + '"]')) {
            closeFab();
            return;
        }
        openFab(sec);
    }

    function closeFab() {
        const card = $('#nme-fab-card');
        if (card) card.hidden = true;
        const btns = $('#nme-fab-btns');
        if (btns) {
            const ba = btns.querySelector('#nme-fab-ai');
            const bd = btns.querySelector('#nme-fab-dl');
            if (ba) ba.classList.remove('nme-fab-btn-on');
            if (bd) bd.classList.remove('nme-fab-btn-on');
        }
    }

    /** 把内容挂到浮层里的小节容器中（不再插进页面正文） */
    function fabSection(sec) {
        const body = $('#nme-fab-body');
        if (!body) return null;
        let el = body.querySelector('.nme-fab-sec[data-sec="' + sec + '"]');
        if (!el) {
            el = document.createElement('div');
            el.className = 'nme-fab-sec';
            el.setAttribute('data-sec', sec);
            body.appendChild(el);
        }
        return el;
    }

    /** 模组页 AI 工具条（挂在浮动按钮坞的「AI」小节里） */
    function mountDetailAi(ctx) {
        if (!ctx || ctx.mode !== 'detail') return;
        if ($('#nme-ai-bar')) return;
        const sec = fabSection(FAB_SEC_AI);
        if (!sec) return;

        const bar = el('div', { id: 'nme-ai-bar' });
        bar.innerHTML = [
            '<div class="nme-ai-head">',
            '  <span class="nme-ai-title">N网 AI</span>',
            '  <span class="nme-ai-sub">翻译描述 / 结构化分析 / 依赖与冲突提示</span>',
            '</div>',
            '<div class="nme-ai-actions">',
            '  <button id="nme-ai-tr" class="nme-ai-btn" type="button">AI 翻译描述</button>',
            '  <button id="nme-ai-an" class="nme-ai-btn nme-ai-btn-accent" type="button">AI 分析模组</button>',
            '  <button id="nme-ai-cfg" class="nme-ai-btn" type="button">AI 配置</button>',
            '  <span id="nme-ai-status" class="nme-ai-status"></span>',
            '</div>',
            '<div id="nme-ai-out" class="nme-ai-out" hidden></div>'
        ].join('');

        sec.appendChild(bar);

        const tr = bar.querySelector('#nme-ai-tr');
        const an = bar.querySelector('#nme-ai-an');
        const cfg = bar.querySelector('#nme-ai-cfg');
        if (tr) tr.addEventListener('click', function () { runModTranslate(ctx); });
        if (an) an.addEventListener('click', function () { runModAnalyze(ctx); });
        if (cfg) cfg.addEventListener('click', openAiSettings);

        if (!aiConfigured()) aiStatus('未配置 AI 接口，先点「AI 配置」', 'warn');
    }

    async function ensureModDetail(ctx) {
        const want = Number(ctx.modId);
        if (state.modCache && Number(state.modCache.modId) === want) {
            rememberViewerDownloaded(state.modCache);
            return state.modCache;
        }
        // AI 条与下载条会同时挂载：复用同一次请求，避免重复打 GraphQL
        if (state.modLoading && state.modLoading.id === want) return state.modLoading.p;
        const p = fetchModDetail(ctx.domain, ctx.modId).then(function (mod) {
            state.modCache = mod;
            // 顺手记下「我下载过没」：任何页面都能拿到，用于没有文件级信息时的总体提示
            rememberViewerDownloaded(mod);
            state.modLoading = null;
            return mod;
        }, function (e) {
            state.modLoading = null;
            throw e;
        });
        state.modLoading = { id: want, p: p };
        return p;
    }

    async function runModTranslate(ctx) {
        openFab(FAB_SEC_AI);
        const trBtn = $('#nme-ai-tr');
        const anBtn = $('#nme-ai-an');
        const cacheKey = 'tr.' + ctx.domain + '.' + ctx.modId;
        const cached = aiCacheGet(cacheKey);
        if (cached) {
            aiOutput().innerHTML = '<div class="nme-ai-card"><div class="nme-ai-card-head">AI 翻译（缓存）</div>' + aiTextHtml(cached.v) + '</div>';
            aiStatus('已使用缓存结果', 'ok');
            return;
        }
        if (!aiConfigured()) { openAiSettings(); return; }
        if (trBtn) trBtn.disabled = true;
        if (anBtn) anBtn.disabled = true;
        aiStatus('正在拉取描述并翻译…', 'busy');
        try {
            const mod = await ensureModDetail(ctx);
            const raw = bbcodeToText(mod.description || '') || bbcodeToText(mod.summary || '');
            if (!raw) throw new Error('该模组没有可翻译的描述');
            if (raw.length > 2000) aiStatus('正在翻译 ' + raw.length + ' 字符（超出部分会截断）…', 'busy');
            const prompt = '你是游戏模组文档翻译。把下面的 Nexus Mods 模组描述从英文翻译成简体中文。\n' +
                '要求：\n' +
                '1. 保留原文的段落、标题、列表、文件名、路径和链接；\n' +
                '2. 专有名词（模组名、工具名、游戏内名词、文件路径）保留英文；\n' +
                '3. 不要添加原文没有的内容，不要写前言或后记；\n' +
                '4. 直接输出翻译后的正文。\n\n' +
                '模组名：' + (mod.name || '') + '\n' +
                '原文：\n"""\n' + raw.slice(0, AI_MAX_DESC) + '\n"""';
            const text = await callAi(prompt, { temperature: 0.2, maxTokens: 4096 });
            const clean = text.trim().replace(/^```[a-z]*\s*/i, '').replace(/```\s*$/i, '');
            aiCacheSet(cacheKey, clean);
            aiOutput().innerHTML = '<div class="nme-ai-card"><div class="nme-ai-card-head">AI 翻译' +
                '<span class="nme-ai-tip">' + escapeHtml(modMetaLine(mod)) + '</span></div>' +
                aiTextHtml(clean) + '</div>';
            aiStatus('翻译完成', 'ok');
        } catch (e) {
            aiStatus((e && e.message) || String(e), 'err');
        } finally {
            if (trBtn) trBtn.disabled = false;
            if (anBtn) anBtn.disabled = false;
        }
    }

    function renderModAnalysis(data, mod) {
        const features = (data.features || []).map(function (f) {
            return '<li>' + escapeHtml(typeof f === 'string' ? f : JSON.stringify(f)) + '</li>';
        }).join('');
        const rows = [
            ['一句话', data.oneliner],
            ['安装', data.install],
            ['依赖', data.requirements],
            ['冲突/注意', data.conflicts],
            ['适合', data.audience],
            ['风险', data.risk]
        ].filter(function (r) { return r[1]; }).map(function (r) {
            return '<div class="nme-ai-kv"><span class="nme-ai-k">' + r[0] + '</span><span class="nme-ai-v">' + escapeHtml(r[1]) + '</span></div>';
        }).join('');
        return '<div class="nme-ai-card">' +
            '<div class="nme-ai-card-head">AI 分析<span class="nme-ai-tip">' + escapeHtml(modMetaLine(mod)) + '</span></div>' +
            rows +
            (features ? '<div class="nme-ai-sec-title">主要功能</div><ul class="nme-ai-list">' + features + '</ul>' : '') +
            '</div>';
    }

    async function runModAnalyze(ctx) {
        openFab(FAB_SEC_AI);
        const trBtn = $('#nme-ai-tr');
        const anBtn = $('#nme-ai-an');
        const cacheKey = 'an.' + ctx.domain + '.' + ctx.modId;
        const cached = aiCacheGet(cacheKey);
        if (cached) {
            aiOutput().innerHTML = renderModAnalysis(cached.v, state.modCache || { name: '' });
            aiStatus('已使用缓存结果', 'ok');
            return;
        }
        if (!aiConfigured()) { openAiSettings(); return; }
        if (trBtn) trBtn.disabled = true;
        if (anBtn) anBtn.disabled = true;
        aiStatus('正在分析模组…', 'busy');
        try {
            const mod = await ensureModDetail(ctx);
            const desc = bbcodeToText(mod.description || '').slice(0, AI_MAX_DESC);
            const prompt = '你是资深模组安装顾问。根据下面的 Nexus Mods 模组信息，输出 JSON（只输出 JSON，不要 markdown 代码块）：\n' +
                '{\n' +
                '  "oneliner": "一句话说明这个 mod 做什么",\n' +
                '  "features": ["主要功能点", "..."],\n' +
                '  "install": "安装步骤（含目标路径）",\n' +
                '  "requirements": "前置依赖 / 游戏版本要求，没有就写 无",\n' +
                '  "conflicts": "已知冲突或注意事项，没有就写 无",\n' +
                '  "audience": "适合什么玩家",\n' +
                '  "risk": "低/中/高 + 一句原因"\n' +
                '}\n\n' +
                '只依据给到的信息，不要编造。信息：\n' +
                '名称：' + (mod.name || '') + '\n' +
                '简介：' + (mod.summary || '') + '\n' +
                '元数据：' + modMetaLine(mod) + '\n' +
                '描述：\n"""\n' + desc + '\n"""';
            const text = await callAi(prompt, { temperature: 0.2, maxTokens: 1600 });
            const data = parseAiJson(text);
            aiCacheSet(cacheKey, data);
            aiOutput().innerHTML = renderModAnalysis(data, mod);
            aiStatus('分析完成', 'ok');
        } catch (e) {
            aiStatus((e && e.message) || String(e), 'err');
        } finally {
            if (trBtn) trBtn.disabled = false;
            if (anBtn) anBtn.disabled = false;
        }
    }


    // ==================== AI 配置弹窗 ====================

    /**
     * 设置面板的 HTML 模板（纯字符串，无逻辑）。
     * 抽出来让 openSettings 只关心「取值、回填、保存」这类真正有分支的逻辑。
     * 三个分区：下载 / 界面 / AI。
     */
    function buildSettingsModalHtml() {
        return [
            '<div class="nme-ai-modal">',
            '  <div class="nme-ai-modal-title">脚本设置</div>',

            // 三个分区都用原生 <details> 折叠，默认收起（不加 open）；
            // 用原生元素而不是自写 JS 折叠，键盘可达、语义正确、少一份状态要维护
            '  <details class="nme-cfg-group" data-sec="download">',
            '    <summary class="nme-cfg-section">下载</summary>',
            '    <div class="nme-cfg-row">',
            '      <span class="nme-cfg-label">保存目录</span>',
            '      <button id="nme-cfg-dir" class="nme-ai-btn" type="button">读取中…</button>',
            '    </div>',
            '    <div class="nme-ai-modal-help">选一次目录后，下载会自动在该目录下建 <code>游戏名/Mod 名/</code>；不选则退回浏览器下载目录，那条通道是否建文件夹取决于脚本管理器。</div>',
            '    <label class="nme-cfg-check"><input id="nme-cfg-folder" type="checkbox"> 按 mod 建文件夹</label>',
            '    <div class="nme-cfg-row">',
            '      <span class="nme-cfg-label">每个 mod 最多图片数</span>',
            '      <input id="nme-cfg-imglimit" class="nme-cfg-num" type="number" min="0" max="50" step="1">',
            '    </div>',
            '    <div class="nme-cfg-row">',
            '      <span class="nme-cfg-label">合集下载间隔（秒）</span>',
            '      <input id="nme-cfg-gap" class="nme-cfg-num" type="number" min="1" max="60" step="1">',
            '    </div>',
            '    <label class="nme-cfg-check"><input id="nme-cfg-skipwait" type="checkbox"> 跳过下载等待页</label>',
            '  </details>',

            '  <details class="nme-cfg-group" data-sec="ui">',
            '    <summary class="nme-cfg-section">界面</summary>',
            '    <div class="nme-cfg-row">',
            '      <span class="nme-cfg-label">每页条数</span>',
            '      <select id="nme-cfg-pagesize" class="nme-cfg-num"></select>',
            '    </div>',
            '    <label class="nme-cfg-check"><input id="nme-cfg-zhui" type="checkbox"> 界面中文化</label>',
            '    <label class="nme-cfg-check"><input id="nme-cfg-badges" type="checkbox"> 模组语言徽章</label>',
            '  </details>',

            '  <details class="nme-cfg-group" data-sec="ai">',
            '    <summary class="nme-cfg-section">AI（翻译 / 分析）</summary>',
            '    <div class="nme-ai-modal-help">兼容 OpenAI / DeepSeek 的 <code>/chat/completions</code> 接口。Key 只保存在本机脚本存储里，仅发送模组文本，不发送 Nexus Cookie。</div>',
            '    <label class="nme-ai-field"><span>API 地址</span><input id="nme-cfg-url" type="text" spellcheck="false"></label>',
            '    <label class="nme-ai-field"><span>API Key</span><input id="nme-cfg-key" type="password" spellcheck="false" placeholder="sk-..."></label>',
            '    <label class="nme-ai-field"><span>模型</span><input id="nme-cfg-model" type="text" spellcheck="false" placeholder="deepseek-chat"></label>',
            // 测试按钮属于 AI 配置本身，放进本分组；折叠时看不到，但展开即可用
            '    <div class="nme-cfg-row nme-cfg-row-end">',
            '      <button id="nme-cfg-test" class="nme-ai-btn" type="button">测试 AI 连通性</button>',
            '    </div>',
            '  </details>',

            // aria2 分组：地址与 token 都由使用者填，代码里不含任何默认主机
            '  <details class="nme-cfg-group" data-sec="aria2">',
            '    <summary class="nme-cfg-section">aria2 远程下载</summary>',
            '    <label class="nme-ai-field"><span>RPC 地址</span><input id="nme-cfg-aria2url" type="text" spellcheck="false" placeholder="http://设备地址:端口/jsonrpc"></label>',
            '    <label class="nme-ai-field"><span>Token</span><input id="nme-cfg-aria2token" type="password" spellcheck="false" placeholder="留空表示该实例无鉴权"></label>',
            '    <label class="nme-ai-field"><span>归档根目录</span><input id="nme-cfg-aria2base" type="text" spellcheck="false" placeholder="aria2 那台机器上的绝对路径，留空则不建子目录"></label>',
            '    <div class="nme-cfg-row">',
            '      <span class="nme-cfg-label">并发连接数</span>',
            '      <input id="nme-cfg-aria2split" class="nme-cfg-num" type="number" min="1" max="16" step="1">',
            '    </div>',
            '    <div class="nme-ai-modal-help">填了地址后，文件行才会出现「发送到 aria2」。aria2 侧需开启 RPC 并允许本机访问；地址与 token 只保存在本机脚本存储里。</div>',
            '    <div class="nme-cfg-row nme-cfg-row-end">',
            '      <button id="nme-cfg-aria2test" class="nme-ai-btn" type="button">测试连接</button>',
            '      <button id="nme-cfg-aria2backfill" class="nme-ai-btn" type="button" title="把功能上线前用 aria2 下完的文件补记成本机「已下载」（补历史，重复点不会重复写）">从 aria2 回填已下载</button>',
            '    </div>',
            '  </details>',

            // 调试分组：放一些只影响显示、不影响实际功能的小工具
            '  <details class="nme-cfg-group" data-sec="debug">',
            '    <summary class="nme-cfg-section">调试</summary>',
            '    <div class="nme-cfg-row">',
            '      <span class="nme-cfg-label">角色徽章预览</span>',
            '      <select id="nme-cfg-rolepreview" class="nme-cfg-num">',
            '        <option value="">真实身份</option>',
            '        <option value="Member">Member</option>',
            '        <option value="Supporter">Supporter</option>',
            '        <option value="Premium Member">Premium Member</option>',
            '        <option value="Mod Author">Mod Author</option>',
            '      </select>',
            '    </div>',
            '    <div class="nme-ai-modal-help">仅切换面板顶部用户徽章的配色，不改任何实际身份与功能；刷新页面即恢复真实身份。</div>',
            '  </details>',

            '  <div class="nme-ai-modal-foot">',
            '    <span id="nme-cfg-status" class="nme-ai-status"></span>',
            '    <button id="nme-cfg-cancel" class="nme-ai-btn" type="button">取消</button>',
            '    <button id="nme-cfg-save" class="nme-ai-btn nme-ai-btn-accent" type="button">保存</button>',
            '  </div>',
            '</div>'
        ].join('');
    }

    /** 兼容旧调用点：AI 功能未配置时仍会弹设置面板，并聚焦 AI 分区 */
    function openAiSettings() { openSettings('ai'); }

    /**
     * 脚本设置面板（1.6.x）：把原先散在脚本菜单里的配置集中到一处。
     * 三个分区：下载 / 界面 / AI，保存时分别写 CFG 与 aiCfg。
     * 分区样式复用原有 .nme-ai-modal 体系，只补了分区标题与勾选行。
     */
    /** 收集设置面板里的控件引用，统一交给下面两个函数使用 */
    function collectSettingsRefs(modal) {
        const pick = function (id) { return modal.querySelector(id); };
        return {
            dirBtn: pick('#nme-cfg-dir'),
            folder: pick('#nme-cfg-folder'),
            imgLimit: pick('#nme-cfg-imglimit'),
            gap: pick('#nme-cfg-gap'),
            skipWait: pick('#nme-cfg-skipwait'),
            pageSize: pick('#nme-cfg-pagesize'),
            zhUI: pick('#nme-cfg-zhui'),
            badges: pick('#nme-cfg-badges'),
            url: pick('#nme-cfg-url'),
            key: pick('#nme-cfg-key'),
            model: pick('#nme-cfg-model'),
            status: pick('#nme-cfg-status'),
            aria2Url: pick('#nme-cfg-aria2url'),
            aria2Token: pick('#nme-cfg-aria2token'),
            aria2Split: pick('#nme-cfg-aria2split'),
            aria2Base: pick('#nme-cfg-aria2base'),
            aria2Test: pick('#nme-cfg-aria2test'),
            aria2Backfill: pick('#nme-cfg-aria2backfill')
        };
    }

    /** 把当前配置回填到表单控件（打开面板时调一次） */
    function fillSettingsForm(refs) {
        refs.folder.checked = typeof CFG.dlFolder === 'boolean' ? CFG.dlFolder : true;
        refs.imgLimit.value = String(CFG.dlImgLimit == null ? 12 : CFG.dlImgLimit);
        refs.gap.value = String(CFG.dlGap == null ? 5 : CFG.dlGap);
        refs.skipWait.checked = !!CFG.skipWait;
        [20, 40, 60, 80].forEach(function (size) {
            const opt = document.createElement('option');
            opt.value = String(size);
            opt.textContent = size + ' 条';
            if (Number(CFG.pageSize) === size) opt.selected = true;
            refs.pageSize.appendChild(opt);
        });
        refs.zhUI.checked = !!CFG.zhUI;
        refs.badges.checked = !!CFG.badges;
        refs.aria2Url.value = CFG.aria2Url || '';
        refs.aria2Token.value = CFG.aria2Token || '';
        refs.aria2Split.value = String(CFG.aria2Split == null ? 8 : CFG.aria2Split);
        refs.aria2Base.value = CFG.aria2BaseDir || '';
        refs.url.value = aiCfg.url || AI_DEFAULT_URL;
        refs.key.value = aiCfg.key || '';
        refs.model.value = aiCfg.model || AI_DEFAULT_MODEL;
    }

    /**
     * 从表单读值写回配置。
     * 返回 true 表示有「影响列表渲染」的项变了，需要提示用户刷新页面。
     */
    function applySettingsFromForm(refs) {
        const clampNumber = function (raw, min, max, fallback) {
            const value = parseInt(raw, 10);
            if (!Number.isFinite(value)) return fallback;
            return Math.min(max, Math.max(min, value));
        };
        const oldPageSize = Number(CFG.pageSize);
        const oldZhUI = !!CFG.zhUI;
        const oldBadges = !!CFG.badges;

        CFG.dlFolder = refs.folder.checked;
        CFG.dlImgLimit = clampNumber(refs.imgLimit.value, 0, 50, 12);
        CFG.dlGap = clampNumber(refs.gap.value, 1, 60, 5);
        CFG.skipWait = refs.skipWait.checked;
        CFG.pageSize = clampNumber(refs.pageSize.value, 20, 80, 80);
        CFG.zhUI = refs.zhUI.checked;
        CFG.badges = refs.badges.checked;
        // aria2 三项必须在 saveCfg 之前赋值：saveCfg 会立刻把当前 CFG 写进存储，
        // 赋值放在它后面就只改了内存、刷新即丢
        CFG.aria2Url = refs.aria2Url.value.trim();
        CFG.aria2Token = refs.aria2Token.value.trim();
        CFG.aria2Split = clampNumber(refs.aria2Split.value, ARIA2_SPLIT_MIN, ARIA2_SPLIT_MAX, DEFAULT_ARIA2_SPLIT);
        CFG.aria2BaseDir = refs.aria2Base.value.trim();
        saveCfg();

        aiCfg.url = refs.url.value.trim() || AI_DEFAULT_URL;
        aiCfg.key = refs.key.value.trim();
        aiCfg.model = refs.model.value.trim() || AI_DEFAULT_MODEL;
        saveAiCfg();

        return oldPageSize !== CFG.pageSize || oldZhUI !== CFG.zhUI || oldBadges !== CFG.badges;
    }

    function openSettings(focusSection) {
        if ($('#nme-ai-cfg-modal')) return;
        const dlFolder = typeof CFG.dlFolder === 'boolean' ? CFG.dlFolder : true;
        const modal = el('div', { id: 'nme-ai-cfg-modal' });
        modal.innerHTML = buildSettingsModalHtml();
        document.body.appendChild(modal);

        const pick = function (id) { return modal.querySelector(id); };
        const refs = collectSettingsRefs(modal);
        fillSettingsForm(refs);
        const dirBtn = refs.dirBtn;
        const statusEl = refs.status;

        const setStatus = function (text, kind) {
            statusEl.textContent = text || '';
            statusEl.className = 'nme-ai-status' + (kind ? ' nme-ai-status-' + kind : '');
        };
        const close = function () { modal.remove(); };

        // 保存目录按钮：显示当前目录名，点击重选或重新授权
        const refreshDir = async function () {
            let handle = null;
            try { handle = await dlLoadRootHandle(); } catch (e) { handle = null; }
            if (!handle) {
                dirBtn.textContent = '选择保存目录';
                return;
            }
            const granted = await dlPermissionGranted(handle);
            dirBtn.textContent = granted ? ('已选：' + handle.name) : ('重新授权：' + handle.name);
        };
        refreshDir();
        dirBtn.addEventListener('click', async function () {
            const handle = await chooseArchiveRoot();
            if (handle) await refreshDir();
        });

        modal.addEventListener('click', function (e) { if (e.target === modal) close(); });
        pick('#nme-cfg-cancel').addEventListener('click', close);

        pick('#nme-cfg-save').addEventListener('click', function () {
            const needReload = applySettingsFromForm(refs);
            close();
            // 列表相关的设置只影响下一次渲染，直接告诉用户要刷新，别让人以为没生效
            if (needReload) {
                showToast('设置已保存', '界面相关项需刷新页面后生效', 'ok');
            } else {
                showToast('设置已保存', '下载设置已立即生效', 'ok');
            }
        });

        pick('#nme-cfg-test').addEventListener('click', async function () {
            const btn = this;
            btn.disabled = true;
            setStatus('测试中…', 'busy');
            try {
                const text = await callAi('只回复两个字：可用', {
                    maxTokens: 32,
                    temperature: 0,
                    cfg: {
                        url: refs.url.value.trim() || AI_DEFAULT_URL,
                        key: refs.key.value.trim(),
                        model: refs.model.value.trim() || AI_DEFAULT_MODEL
                    }
                });
                setStatus('连接成功：' + text.trim().slice(0, 20), 'ok');
            } catch (e) {
                setStatus((e && e.message) || String(e), 'err');
            } finally {
                btn.disabled = false;
            }
        });

        // aria2 测试连接：用面板里当前填的值探活，不依赖是否已保存
        if (refs.aria2Test) {
            refs.aria2Test.addEventListener('click', async function () {
                const url = refs.aria2Url.value.trim();
                if (!url) { setStatus('先填 RPC 地址', 'err'); return; }
                refs.aria2Test.disabled = true;
                const originalText = refs.aria2Test.textContent;
                refs.aria2Test.textContent = '连接中…';
                // 用面板里的当前值临时探活，测完还原成已保存的配置，
                // 避免「点一下测试顺手改了设置」
                const previous = { url: CFG.aria2Url, token: CFG.aria2Token };
                try {
                    const sender = dlAria2SenderGet();
                    sender.rpcUrl = url;
                    sender.token = refs.aria2Token.value.trim();
                    const version = await sender.ping();
                    setStatus('连接成功：aria2 ' + version, 'ok');
                } catch (e) {
                    setStatus((e && e.message) || String(e), 'err');
                } finally {
                    refs.aria2Test.disabled = false;
                    refs.aria2Test.textContent = originalText;
                    const sender = dlAria2SenderGet();
                    sender.rpcUrl = previous.url;
                    sender.token = previous.token;
                }
            });
        }

        // aria2 回填已下载：把早先在 aria2 那台机器下完的文件补记成本机记录。
        // 与「测试连接」一样用面板当前值临时连、用完还原，避免顺手改了已保存的配置。
        if (refs.aria2Backfill) {
            refs.aria2Backfill.addEventListener('click', async function () {
                const url = refs.aria2Url.value.trim();
                if (!url) { setStatus('先填 RPC 地址', 'err'); return; }
                refs.aria2Backfill.disabled = true;
                const originalText = refs.aria2Backfill.textContent;
                refs.aria2Backfill.textContent = '回填中…';
                const previous = { url: CFG.aria2Url, token: CFG.aria2Token };
                try {
                    const sender = dlAria2SenderGet();
                    sender.rpcUrl = url;
                    sender.token = refs.aria2Token.value.trim();
                    await dlBackfillFromAria2(setStatus);
                } catch (e) {
                    setStatus((e && e.message) || String(e), 'err');
                } finally {
                    refs.aria2Backfill.disabled = false;
                    refs.aria2Backfill.textContent = originalText;
                    const sender = dlAria2SenderGet();
                    sender.rpcUrl = previous.url;
                    sender.token = previous.token;
                }
            });
        }

        // 调试：角色徽章预览（只改配色，不持久化，刷新即恢复真实身份）
        const rolePreviewEl = pick('#nme-cfg-rolepreview');
        if (rolePreviewEl) {
            rolePreviewEl.value = dlRolePreview;
            rolePreviewEl.addEventListener('change', function () {
                dlRolePreview = rolePreviewEl.value;
                refreshPanelBadges();
            });
        }

        // 从 AI 相关入口打开时，先展开 AI 分组再滚过去，否则折叠状态下根本看不到输入框
        if (focusSection === 'ai') {
            const aiGroup = modal.querySelector('.nme-cfg-group[data-sec="ai"]');
            if (aiGroup) {
                aiGroup.open = true;
                if (aiGroup.scrollIntoView) aiGroup.scrollIntoView({ block: 'nearest' });
            }
        }
    }

    // ==================== aria2 远程下载 ====================
    // 组件实体由构建注入：源文件 lib/aria2-sender.js，构建时整份替换到下面这行标记处。
    // 改组件请改 lib 里的文件再跑 `node scripts/build.mjs`，不要直接改产物。
/**
 * <aria2-sender> —— 把下载链接交给 aria2 的通用 Web Component
 *
 * 设计边界（保持通用性的关键）：
 *   · 只认 URL，不认识任何具体网站、不读 cookie、不处理登录态
 *   · 不做下载、不写文件，只把任务投给 aria2 的 JSON-RPC 并回报结果
 *   · 网络层可注入：油猴里传 GM_xmlhttpRequest 绕开 CORS，普通网页用默认 fetch
 *
 * 用法：
 *   const sender = document.createElement('aria2-sender');
 *   sender.rpcUrl = 'http://<aria2 设备地址>:<RPC 端口>/jsonrpc';
 *   sender.token = '<可选，与 aria2 --rpc-secret 一致>';
 *   sender.split = 8;                       // 每任务并发连接数
 *   sender.setTransport(fn);                // 可选：自定义 HTTP 传输
 *   document.body.appendChild(sender);
 *
 *   const gids = await sender.send([
 *       { url: 'https://example.com/a.zip', filename: 'a.zip' }
 *   ]);
 *   const info = await sender.status(gids[0]);   // 查进度
 *
 * 事件：
 *   'task-added'   detail: { gid, item }
 *   'rpc-error'    detail: { method, message, code }
 */
(function () {
    'use strict';

    // aria2 默认值：8 连接在多数场景够用，又不容易触发站点限流
    const DEFAULT_SPLIT = 8;
    // RPC 调用的超时（毫秒）：aria2 通常很快，超时说明设备不可达
    const RPC_TIMEOUT_MS = 15000;

    class Aria2Sender extends HTMLElement {
        constructor() {
            super();
            // 网络层留空表示用内置 fetch；油猴环境由宿主注入 GM_xmlhttpRequest
            this._transport = null;
            // 递增的 RPC 请求 id，便于人工排查日志
            this._requestId = 0;
            this._rpcUrl = '';
            this._token = '';
            this._split = DEFAULT_SPLIT;
        }

        // ---------- 配置项（用属性也能配，便于 HTML 里直接写） ----------

        get rpcUrl() { return this._rpcUrl || this.getAttribute('rpc-url') || ''; }
        set rpcUrl(value) { this._rpcUrl = String(value || ''); }

        get token() { return this._token || this.getAttribute('token') || ''; }
        set token(value) { this._token = String(value || ''); }

        get split() {
            const raw = this._split != null ? this._split : this.getAttribute('split');
            const parsed = parseInt(raw, 10);
            return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_SPLIT;
        }
        set split(value) { this._split = value; }

        /** 注入自定义 HTTP 传输：签名 (url, body) => Promise<string> */
        setTransport(transport) {
            this._transport = typeof transport === 'function' ? transport : null;
        }

        // ---------- RPC ----------

        /**
         * 发一次 JSON-RPC 调用。
         * aria2 的鉴权方式是「token:密钥」作为 params 的第一项，不是 HTTP 头。
         */
        async rpc(method, params) {
            const url = this.rpcUrl;
            if (!url) {
                const error = new Error('未配置 aria2 RPC 地址');
                this._emitError(method, error);
                throw error;
            }

            const finalParams = this.token ? ['token:' + this.token, ...params] : params;
            const body = JSON.stringify({
                jsonrpc: '2.0',
                id: String(++this._requestId),
                method: method,
                params: finalParams
            });

            let raw;
            try {
                raw = await this._request(url, body);
            } catch (networkError) {
                // 网络层失败（设备不可达、CORS 被拦）与 aria2 返回业务错误要分开报，
                // 否则用户看到「解析失败」会误以为是参数问题
                const error = new Error(
                    '无法连接 aria2（' + url + '）：' + (networkError && networkError.message ? networkError.message : networkError)
                );
                this._emitError(method, error);
                throw error;
            }

            let payload;
            try {
                payload = JSON.parse(raw);
            } catch (parseError) {
                const error = new Error('aria2 返回的不是合法 JSON：' + String(raw).slice(0, 120));
                this._emitError(method, error);
                throw error;
            }

            if (payload && payload.error) {
                const detail = payload.error;
                const error = new Error(
                    'aria2 拒绝请求：' + (detail.message || '未知错误') +
                    (detail.code != null ? '（code ' + detail.code + '）' : '')
                );
                error.code = detail.code;
                this._emitError(method, error);
                throw error;
            }

            return payload ? payload.result : undefined;
        }

        /** 内置传输：用 fetch POST，读写都按文本处理 */
        _request(url, body) {
            if (this._transport) return this._transport(url, body);

            const controller = typeof AbortController === 'function' ? new AbortController() : null;
            const timer = controller ? setTimeout(function () { controller.abort(); }, RPC_TIMEOUT_MS) : null;

            return fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: body,
                signal: controller ? controller.signal : undefined
            })
                .then(function (response) { return response.text(); })
                .finally(function () { if (timer) clearTimeout(timer); });
        }

        // ---------- 对外方法 ----------

        /** 探活：拿到版本号说明地址与 token 都对 */
        async ping() {
            const info = await this.rpc('aria2.getVersion', []);
            return info && info.version ? String(info.version) : '';
        }

        /**
         * 投递下载任务。
         * items 可以是单项或数组，每项 { url, filename?, dir?, headers? }
         * 返回 gid 数组（与入参一一对应）。
         */
        async send(items) {
            const list = Array.isArray(items) ? items : [items];
            const gids = [];

            for (let i = 0; i < list.length; i++) {
                const item = list[i] || {};
                if (!item.url) {
                    const error = new Error('第 ' + (i + 1) + ' 项缺少 url');
                    this._emitError('aria2.addUri', error);
                    throw error;
                }

                const options = {
                    // 多连接是这个组件相对浏览器直写的核心价值：
                    // 单流被限速时，多连接往往能把总带宽吃回来
                    split: String(this.split),
                    'max-connection-per-server': String(this.split)
                };
                if (item.filename) options.out = String(item.filename);
                if (item.dir) options.dir = String(item.dir);
                // aria2 的 header 是数组形式，每项 "Key: Value"
                if (Array.isArray(item.headers) && item.headers.length) options.header = item.headers;

                const gid = await this.rpc('aria2.addUri', [[item.url], options]);
                gids.push(gid);
                this.dispatchEvent(new CustomEvent('task-added', {
                    detail: { gid: gid, item: item },
                    bubbles: true,
                    composed: true
                }));
            }

            return gids;
        }

        /** 查询单个任务状态，只取常用字段，避免把整份任务详情塞进事件 */
        async status(gid) {
            const keys = ['status', 'completedLength', 'totalLength', 'downloadSpeed', 'connections', 'errorMessage'];
            const info = await this.rpc('aria2.tellStatus', [gid, keys]);
            if (!info) return null;

            const total = Number(info.totalLength) || 0;
            const completed = Number(info.completedLength) || 0;
            return {
                status: info.status,
                completed: completed,
                total: total,
                percent: total ? Math.round((completed / total) * 100) : 0,
                speed: Number(info.downloadSpeed) || 0,
                connections: Number(info.connections) || 0,
                errorMessage: info.errorMessage || ''
            };
        }

        /**
         * 订阅任务进度：定期拉 tellStatus，把结构化进度喂给回调。
         * 返回停止函数；任务进入终态（complete / error / removed）后自动停。
         *
         * 为什么是轮询而不是 WebSocket：aria2 的 ws 事件需要额外开端口权限，
         * 且浏览器要跨主机连 ws 更容易被环境拦住；1 秒一次的 tellStatus 足够，
         * 也便于随时停。协议层字段与状态映射沿用已验证的作法。
         */
        watch(gid, onUpdate, options) {
            const opts = options || {};
            const intervalMs = Number(opts.intervalMs) > 0 ? Number(opts.intervalMs) : 1000;
            const self = this;
            let stopped = false;
            let timer = null;

            function stop() {
                if (stopped) return;
                stopped = true;
                if (timer) clearInterval(timer);
                timer = null;
                // 从实例的订阅表里摘掉，避免组件移除时重复清理
                const list = self._watchers || [];
                const at = list.indexOf(stop);
                if (at >= 0) list.splice(at, 1);
            }

            async function tick() {
                if (stopped) return;
                try {
                    const info = await self.status(gid);
                    if (stopped) return;
                    // gid 消失（任务被移除或已清理）视为终态，不再空转
                    if (!info) { stop(); return; }
                    if (typeof onUpdate === 'function') onUpdate(info);
                    const terminal = info.status === 'complete' || info.status === 'error' || info.status === 'removed';
                    if (terminal) stop();
                } catch (error) {
                    // 单次查询失败不当作终态：可能只是瞬时网络问题，
                    // 下一轮继续；真的没了会在 info 为空时停
                }
            }

            // 登记以便组件被移除时统一停掉，防止定时器在离场后继续跑
            if (!this._watchers) this._watchers = [];
            this._watchers.push(stop);

            timer = setInterval(tick, intervalMs);
            tick();   // 立刻来一次，别让调用方等满一个间隔
            return stop;
        }

        /** 组件从文档移除时，停掉所有仍在轮询的订阅 */
        disconnectedCallback() {
            const list = this._watchers || [];
            list.slice().forEach(function (stop) { stop(); });
            this._watchers = [];
        }

        /** 停止单个任务（aria2 会保留已下载部分，便于之后续传） */
        async pause(gid) {
            await this.rpc('aria2.pause', [gid]);
        }

        _emitError(method, error) {
            this.dispatchEvent(new CustomEvent('rpc-error', {
                detail: { method: method, message: error && error.message, code: error && error.code },
                bubbles: true,
                composed: true
            }));
        }
    }

    // 重复注册会抛错，外部脚本重复引入本文件时靠这行兜住
    if (!customElements.get('aria2-sender')) {
        customElements.define('aria2-sender', Aria2Sender);
    }
})();

    // ==================== 下载增强 ====================
    // 参考 Greasy Fork 三个脚本的机制（见 reference/）：
    //   - 官方 GenerateDownloadUrl 接口直接换直链，不抓下载页 DOM
    //   - 失败时回退到 ?tab=files&file_id=...&nmm=1 页面里的 data-download-url
    //   - 合集用 GraphQL collectionRevision(slug) 取 modFiles，逐个人工触发下载
    //   - 批量下载带间隔、连续下载上限、冷却、断点历史

    const DL_GEN = '/Core/Libs/Common/Managers/Downloads?GenerateDownloadUrl';
    const DL_HISTORY_KEY = 'nme.dlhistory';
    const DL_RATE_LIMIT = 150;   // 连续下载多少个后强制冷却
    const DL_COOLDOWN = 300;     // 冷却秒数
    const DL_MAX_LOG = 80;
    const DL_REPEAT_GUARD = 30000;  // 同一文件 30 秒内不重复触发，避免重复扣次数

    /**
     * 下载错误分类（借鉴 Vortex 的边界处理）：
     * 可重试的（网络/接口偶发）与必须停下的（未登录/被拦截/限流/无权限）分开。
     */
    class DlError extends Error {
        constructor(code, message) {
            super(message);
            this.name = 'DlError';
            this.code = code;
        }
        get fatal() {
            return this.code === 'AUTH' || this.code === 'FORBIDDEN' ||
                this.code === 'CLOUDFLARE' || this.code === 'RATE_LIMIT';
        }
    }

    const dlRecent = {};  // fileId → 最近一次触发时间
    function dlTooSoon(fileId) {
        const t = dlRecent[fileId];
        return !!t && (Date.now() - t) < DL_REPEAT_GUARD;
    }
    function markDl(fileId) {
        dlRecent[fileId] = Date.now();
        dlLocalDoneMark(fileId);
    }

    const Q_MOD_FILES = `query ModFiles($modId: ID!, $gameId: ID!) {
  modFiles(modId: $modId, gameId: $gameId) {
    fileId name version sizeInBytes category primary totalDownloads uri
  }
}`;

    const Q_COLLECTION_MODS = `query CollectionRevisionMods($slug: String!, $domain: String) {
  collectionRevision(slug: $slug, domainName: $domain, viewAdultContent: true) {
    modCount revisionNumber totalSize
    modFiles {
      optional
      fileId
      file { name sizeInBytes mod { modId name pictureUrl game { id domainName name } } }
    }
  }
}`;

    function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

    function isLoggedIn() {
        // 页面未水合时 USER_ID 与登录链接都可能不存在，无法可靠判断；
        // 只有能确定 USER_ID 时才拦截，其余交给接口 401/403 或文件页的登录链接提示。
        // 注意必须读页面真实 window：USER_ID 是站点写在页面上下文里的，沙箱 window 通常拿不到。
        const userId = pageWin().USER_ID;
        if (typeof userId !== 'undefined') return !!userId;
        return true;
    }

    function dlStatus(text, kind) {
        const el = $('#nme-dl-status');
        if (!el) return;
        el.textContent = text || '';
        el.className = 'nme-ai-status' + (kind ? ' nme-ai-status-' + kind : '');
    }

    /** 官方接口：fid + game_id → { url } */
    async function generateDownloadUrl(fileId, gameId) {
        let res;
        try {
            res = await fetch(DL_GEN, {
                method: 'POST',
                credentials: 'include',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                    'X-Requested-With': 'XMLHttpRequest'
                },
                body: 'fid=' + encodeURIComponent(fileId) + '&game_id=' + encodeURIComponent(gameId)
            });
        } catch (e) {
            throw new DlError('NETWORK', '网络错误，无法连接 Nexus');
        }
        if (!res.ok) {
            if (res.status === 401 || res.status === 403) {
                throw new DlError('AUTH', '没有下载权限（登录失效、需要 Premium，或作者未开放该文件）');
            }
            if (res.status === 429) throw new DlError('RATE_LIMIT', '请求过于频繁，Nexus 已限流');
            throw new DlError('API', '生成下载链接失败（HTTP ' + res.status + '）');
        }
        let data;
        try { data = await res.json(); } catch (e) { throw new DlError('API', '接口返回不是有效 JSON'); }
        if (!data || !data.url) throw new DlError('API', '接口没有返回下载地址');
        // 接口有时会一并给出真实文件名，比直链末段更准（CDN 末段常是混淆名）
        return {
            url: decodeDlUrl(data.url),
            filename: String(data.filename || data.fileName || data.name || '')
        };
    }

    function decodeDlUrl(u) {
        return String(u || '')
            .replace(/\\\//g, '/')
            .replace(/&amp;/g, '&')
            .replace(/&#38;/g, '&')
            .replace(/\\u0026/gi, '&');
    }

    /** 从文件页 HTML 兜底提取直链 */
    function extractDownloadUrl(html) {
        const patterns = [
            /const downloadUrl\s*=\s*['"]([^'"]+)['"]/,
            /id="slowDownloadButton"[^>]*data-download-url="([^"]+)"/,
            /data-download-url\s*=\s*["']([^"']+)["']/,
            /href\s*=\s*["'](nxm:\/\/[^"']+)["']/i
        ];
        for (let i = 0; i < patterns.length; i++) {
            const m = html.match(patterns[i]);
            if (m && m[1]) return decodeDlUrl(m[1]);
        }
        return '';
    }

    /** 统一取直链：官方接口优先，HTML 兜底 */
    async function resolveDownloadUrl(domain, modId, fileId, gameId) {
        if (!isLoggedIn()) throw new DlError('AUTH', '请先登录 Nexus Mods 账号');

        let apiError = null;
        try {
            return await generateDownloadUrl(fileId, gameId);
        } catch (e) {
            apiError = e;
            if (e && e.code === 'NETWORK') await sleep(800);
        }

        const pageUrl = 'https://www.nexusmods.com/' + encodeURIComponent(domain) + '/mods/' + modId +
            '?tab=files&file_id=' + encodeURIComponent(fileId) + '&nmm=1';
        let html = '', status = 0;
        try {
            const res = await fetch(pageUrl, { credentials: 'include' });
            status = res.status;
            html = res.ok ? await res.text() : '';
        } catch (e) {
            throw new DlError('NETWORK', '网络错误，无法打开文件页');
        }

        if (!html) {
            if (status === 429) throw new DlError('RATE_LIMIT', '请求过于频繁，Nexus 已限流');
            if (status === 401 || status === 403) {
                throw new DlError('FORBIDDEN', '没有下载权限（登录失效、需要 Premium，或作者未开放该文件）');
            }
            throw apiError || new DlError('API', '文件页返回空内容（HTTP ' + status + '）');
        }

        if (html.includes('class="replaced-login-link"')) throw new DlError('AUTH', '请先登录 Nexus Mods 账号');
        if (html.includes('Just a moment')) {
            throw new DlError('CLOUDFLARE', '触发 Cloudflare 校验，请手动打开该文件页完成校验');
        }
        if (html.includes('temporarily suspended')) throw new DlError('RATE_LIMIT', 'Nexus 临时限制了下载，请稍后再试');

        const url = extractDownloadUrl(html);
        if (!url) {
            if (apiError) throw apiError;
            throw new DlError('NO_URL', '未取到下载地址（该文件可能需要手动确认或 Premium）');
        }
        return { url: url, filename: '' };
    }

    /** 网络类错误重试一次；被拦截/无权限不重试 */
    async function resolveWithRetry(domain, modId, fileId, gameId) {
        try {
            return await resolveDownloadUrl(domain, modId, fileId, gameId);
        } catch (e) {
            if (e && e.code === 'NETWORK') {
                await sleep(1500);
                return await resolveDownloadUrl(domain, modId, fileId, gameId);
            }
            throw e;
        }
    }

    // ---------- aria2 发送 ----------

    // 全局唯一的发送器实例；配置每次调用时同步，改设置后无需重建
    let dlAria2Sender = null;

    /**
     * 组件的网络层：走 GM_xmlhttpRequest 绕开跨域限制。
     * 普通网页里 fetch 受 CORS 限制（aria2 默认不放行），油猴这层可以直连。
     */
    function dlAria2Transport(url, body) {
        return new Promise(function (resolve, reject) {
            if (typeof GM_xmlhttpRequest !== 'function') {
                reject(new Error('当前脚本管理器不支持跨域请求，无法连接 aria2'));
                return;
            }
            GM_xmlhttpRequest({
                method: 'POST',
                url: url,
                headers: { 'Content-Type': 'application/json' },
                data: body,
                timeout: 15000,
                onload: function (res) { resolve(res.responseText || ''); },
                onerror: function () { reject(new Error('连不上 aria2，检查地址与网络')); },
                ontimeout: function () { reject(new Error('连接 aria2 超时')); }
            });
        });
    }

    /** 取（或创建）发送器，并把当前配置同步进去 */
    function dlAria2SenderGet() {
        if (!dlAria2Sender) {
            dlAria2Sender = document.createElement('aria2-sender');
            dlAria2Sender.setTransport(dlAria2Transport);
            // 组件不渲染 UI，仅作为发送器存在；挂进 body 只是给它一个归属节点
            dlAria2Sender.hidden = true;
            document.body.appendChild(dlAria2Sender);
        }
        dlAria2Sender.rpcUrl = CFG.aria2Url || '';
        dlAria2Sender.token = CFG.aria2Token || '';
        dlAria2Sender.split = CFG.aria2Split;
        return dlAria2Sender;
    }

    /**
     * 把单个文件交给 aria2。
     * 与浏览器下载的区别：aria2 自己多线程从 CDN 拉，不占页面带宽，关掉页面也能继续。
     */
    async function dlSendToAria2(ctx, file, btn) {
        if (!CFG.aria2Url) {
            dlStatus('先在设置里填 aria2 RPC 地址', 'err');
            return;
        }

        // 已经下过的直接拦下：aria2 对已完整的文件会立刻判为完成（实测不重下、不留副本），
        // 发出这一趟只会白刷一遍状态行。要重下的走「清除已下载记录」再点。
        if (dlLocalDoneLoad()[String(file.fileId)]) {
            dlStatus('已下载过：' + (file.name || file.fileId) + '，未重复发送', 'warn');
            return;
        }

        // 同一个文件已经在 aria2 跑着：再发会多一个 gid、多一个定时器往同一行进度条写，
        // 顶部总进度还会被先完成的那条提前摘掉（总进度按 fileId 登记，两条共用一个键）。
        const runningGid = dlAria2FileGids.get(String(file.fileId));
        if (runningGid) {
            dlStatus('已在 aria2 下载中（gid ' + runningGid + '），未重复发送', 'warn');
            return;
        }

        const originalText = btn.textContent;
        btn.disabled = true;
        btn.textContent = '解析地址…';
        try {
            // gameId 不在 ctx 里，它由文件列表接口返回后存在 state.dlGameId；
            // 传 undefined 会让 Nexus 的生成接口拿不到地址
            const resolved = await resolveWithRetry(ctx.domain, ctx.modId, file.fileId, state.dlGameId);
            if (!resolved || !resolved.url) throw new DlError('EMPTY', '没拿到可用的下载地址');
            btn.textContent = '发送中…';

            // 文件名与归档路径全部复用归档下载那套现成逻辑，不另写一份：
            //   pickGameNameFromDom / pickModTitleFromDom 取上下文
            //   archiveFolderPath 生成 <游戏名>/<Mod名>
            //   pickDownloadFileName 做「接口名 → 标题 → URL 末段 → mod+版本」兜底并补扩展名
            //   sanitizeFileName 清洗非法字符与超长
            const gameName = pickGameNameFromDom();
            const modTitle = pickModTitleFromDom();
            const folderPath = archiveFolderPath(gameName, modTitle || ('mod-' + ctx.modId));
            const finalName = sanitizeFileName(pickDownloadFileName(
                { name: file.name, version: file.version },
                resolved.url,
                modTitle,
                resolved.filename,
                file.fileId
            ));

            const task = { url: resolved.url, filename: finalName };
            if (CFG.aria2BaseDir) {
                // aria2 的 dir 会覆盖它自己的 --dir，必须是绝对路径；
                // 传相对路径会落到 aria2 进程的 cwd，而不是它配置的下载目录
                const base = CFG.aria2BaseDir.replace(/\/+$/, '');
                task.dir = base + '/' + folderPath;
            }
            const sender = dlAria2SenderGet();
            const gids = await sender.send([task]);
            const gid = gids[0];
            dlStatus('已交给 aria2：' + finalName + '（gid ' + gid + '）', 'ok');

            // 订阅进度、行内进度条、总进度登记、完工补徽章，全部交给同一个函数。
            // 刷新页面后的「认领」走的也是它——两个入口各写一遍，就必然像上一版那样
            // 漏掉某条收尾动作（漏过 markPanelRowDownloaded、漏过 trackDownloadProgress）
            dlWatchAria2Task(sender, gid, file, btn.closest ? btn.closest('.nme-dl-row') : null, finalName);
        } catch (e) {
            dlStatus((e && e.message) || String(e), 'err');
        } finally {
            btn.disabled = false;
            btn.textContent = originalText;
        }
    }

    // ---------- aria2 进度订阅（发送与认领共用）----------

    // aria2 订阅表：gid → 停止函数。
    //
    // 为什么需要一张表：刷新（或重开）面板会重新认领同一个 gid。组件里的 watch()
    // 每次调用都新起一个定时器、返回各自的 stop，自己不按 gid 去重——直接再调一次，
    // 就是两个定时器同时轮询同一个任务，刷新几次叠几层。
    const dlAria2Watched = new Map();

    // 反查表：文件 → 正在跑的 gid。
    //
    // dlAria2Watched 以 gid 为键，认不出「这个文件是不是已经在跑」。而防重复要按文件判断：
    // 同一个文件点两次就拿到两个 gid、两套定时器抢同一行进度条，并发时还会把带宽占双份
    // （实测两任务写同一路径，最终文件正确，但两份数据流真的在跑）。
    // 刷新后认领会把订阅恢复回来，所以这张表也认得出来「刷新前就在下了」。
    const dlAria2FileGids = new Map();

    // 已经交给 aria2 的图片地址。图片直链不带签名，同一个 URL 就是同一张图，
    // 重复投递只会让 aria2 再认出一次「已完整」并刷一遍状态行。
    const dlAria2ImageUrls = new Set();

    /**
     * 订阅一个 aria2 任务的进度，喂进面板的三个地方：行内进度条、顶部总进度、状态行。
     *
     * 必须只有这一处实现：刚发出任务的 dlSendToAria2 与刷新后认领的
     * dlClaimAria2ActiveTasks 都走它。上一版这段回调只写在发送函数里，
     * 等认领需求出现时就必然要再抄一遍，而抄的时候极容易漏掉收尾动作
     * （markPanelRowDownloaded 与 trackDownloadProgress 就是这么漏掉的）。
     *
     * row 可为 null（认领时行可能还没渲染出来），那样只更新总进度与状态行。
     */
    function dlWatchAria2Task(sender, gid, file, row, displayName) {
        const key = String(gid);
        const fileKey = String(file.fileId);
        const previous = dlAria2Watched.get(key);
        if (previous) previous();          // 同一个 gid 先摘掉旧订阅，定时器不叠加
        // 登记「这个文件正在跑」：发送前的重复判断靠它。
        // 刷新后认领回来的任务也走这个函数，所以刷新过照样认得出来。
        dlAria2FileGids.set(fileKey, key);

        const rowUi = rowProgressUi(row);
        if (rowUi) rowUi.start();
        // 登记成「正在下载」的一员：不登记就只有行内进度条，顶部不汇总（浏览器通道也是这么进）
        trackDownloadProgress(file.fileId, 0, 0, 'aria2');

        const stop = sender.watch(gid, function (info) {
            if (info.status === 'complete') {
                if (rowUi) {
                    rowUi.update({ loaded: info.total || info.completed, total: info.total });
                    rowUi.finish();
                }
                untrackDownloadProgress(file.fileId);
                dlAria2Watched.delete(key);
                // 只摘掉自己这条登记：同一文件若因历史遗留有两个任务，别把别人的一起抹掉
                if (dlAria2FileGids.get(fileKey) === key) dlAria2FileGids.delete(fileKey);
                markDl(file.fileId);
                // markDl 只落存储；不补当前行徽章就要等下次刷新才看得见
                markPanelRowDownloaded(row);
                dlStatus('aria2 已完成：' + displayName, 'ok');
                return;
            }
            if (info.status === 'error' || info.status === 'removed') {
                if (rowUi) rowUi.finish();
                untrackDownloadProgress(file.fileId);
                dlAria2Watched.delete(key);
                // 只摘掉自己这条登记：同一文件若因历史遗留有两个任务，别把别人的一起抹掉
                if (dlAria2FileGids.get(fileKey) === key) dlAria2FileGids.delete(fileKey);
                dlStatus('aria2 中断：' + (info.errorMessage || info.status), 'err');
                return;
            }
            // 下载中不刷状态行：行内进度条与顶部总进度已经在报进度，
            // 状态行反复刷百分比既冗余又抢眼，只在开始/完成/中断三个节点留话
            if (rowUi) rowUi.update({ loaded: info.completed, total: info.total });
            trackDownloadProgress(file.fileId, info.completed, info.total, 'aria2');
        });
        dlAria2Watched.set(key, typeof stop === 'function' ? stop : function () {});
    }

    // aria2.tellActive 只取用得上的字段：少取字段能让响应小一截
    const DL_ARIA2_ACTIVE_KEYS = ['gid', 'status', 'files', 'completedLength', 'totalLength', 'downloadSpeed', 'errorMessage'];

    // 已结束任务只要状态和文件：补记已下载用不到字节数与速度
    const DL_ARIA2_STOPPED_KEYS = ['gid', 'status', 'files'];

    // 刷新时向前回看多少条已结束任务。
    // 取值理由：实测每条约 1.7 KB，100 条约 170 KB / 3 ms，局域网里没有把握感；
    // 数量取得太小会漏掉「关页面很久、期间连着下了好几批」的情况，
    // 取得太大则每次开面板都拖回上千条历史（1000 条约 155 KB / 4 ms 也能接受，但没必要）。
    const DL_ARIA2_FINISHED_LOOKBACK = 100;

    /** 按文件行序号取面板里的行元素（认领时要往那一行挂进度条） */
    function dlPanelRowByIndex(index) {
        const btn = $('#nme-dl-list .nme-dl-go[data-idx="' + index + '"]');
        return btn && typeof btn.closest === 'function' ? btn.closest('.nme-dl-row') : null;
    }

    /**
     * 把 aria2 上还在跑（或刚下完还没记账）的任务认领回当前面板。
     *
     * 为什么需要：任务列表在 aria2 服务端（能活几十分钟），而进度订阅是页面内存里的
     * 定时器——页面一刷新订阅就没了，服务端那边的下载却还在继续。不认领的话，刷新后
     * 面板上什么都看不到，进度条永远不动，直到下次手动回填才发现早就下完了。
     *
     * 复用：解析直链走 parseNexusCdnUrl，认 fileId 走 pickFileIdByUrl，
     * 订阅走 dlWatchAria2Task（它内部统一处理行内进度条 / 总进度 / 徽章 / 状态行）。
     *
     * 边界：
     *   - 不属于当前 mod 的任务跳过（不是错，只是不归这个面板管）
     *   - aria2 连不上就静默返回：认领是锦上添花，不能因为连不上就让面板打不开
     *   - 只认领当前文件列表里对得上的行，对不上的一律计入跳过
     */
    async function dlClaimAria2ActiveTasks(ctx, files) {
        if (!CFG.aria2Url || !ctx || ctx.mode !== 'detail') return { claimed: [], skipped: [] };
        const list = Array.isArray(files) ? files : [];
        if (!list.length) return { claimed: [], skipped: [] };

        const sender = dlAria2SenderGet();
        let tasks = [];
        try {
            tasks = await sender.rpc('aria2.tellActive', [DL_ARIA2_ACTIVE_KEYS]);
        } catch (e) {
            return { claimed: [], skipped: [] };
        }

        const indexByFileId = {};
        list.forEach(function (file, index) {
            if (file && file.fileId != null) indexByFileId[String(file.fileId)] = index;
        });

        const claimed = [];
        const skipped = [];
        (Array.isArray(tasks) ? tasks : []).forEach(function (task) {
            const uris = task && task.files && task.files[0] ? task.files[0].uris : null;
            const url = (Array.isArray(uris) && uris[0]) ? uris[0].uri : '';
            const parsed = parseNexusCdnUrl(url);
            if (!parsed) {
                skipped.push({ gid: task && task.gid, reason: '不是 N 网 CDN 直链' });
                return;
            }
            if (String(parsed.modId) !== String(ctx.modId)) {
                skipped.push({ gid: task.gid, reason: '不属于当前 mod' });
                return;
            }
            const fileId = pickFileIdByUrl(list, parsed.fileName, parsed.modId);
            if (!fileId) {
                skipped.push({ gid: task.gid, reason: '匹配不到 fileId' });
                return;
            }
            const index = indexByFileId[String(fileId)];
            if (index == null) {
                skipped.push({ gid: task.gid, reason: '不在当前文件列表' });
                return;
            }

            const file = list[index];
            const row = dlPanelRowByIndex(index);
            if (task.status === 'complete') {
                // 已完成但页面还不知道：补记录 + 补徽章，与手动下载完工同一套收尾
                markDl(fileId);
                markPanelRowDownloaded(row);
                claimed.push({ gid: task.gid, fileId: fileId, status: 'complete' });
                return;
            }
            dlWatchAria2Task(sender, task.gid, file, row, parsed.fileName || file.name);
            claimed.push({ gid: task.gid, fileId: fileId, status: task.status });
        });

        if (claimed.length) dlStatus('已恢复 ' + claimed.length + ' 个 aria2 任务的进度', 'ok');
        return { claimed: claimed, skipped: skipped };
    }

    // ---------- 补记「刷新前没下完、刷新后已经下完」的任务 ----------
    //
    // 与 dlClaimAria2ActiveTasks 的分工：那条只问 aria2「现在还在跑什么」，
    // 任务一结束就会从活动列表里消失，于是「关页面期间下完了」的文件永远补不到账，
    // 表现为徽章不亮、进度条也不出现。
    //
    // 这里不问状态、而是回看最近结束的一批任务，把状态为 complete 的按文件对上号。
    // 之所以不复用持久化 gid 去逐个确认：aria2 没有开 --save-session，进程一重启
    // 任务与历史会一起消失，那时旧 gid 全部失效——最需要它兜底的时候恰好不管用。
    // 而按文件匹配只需要一次 rpc，实测 100 条约 170 KB / 3 ms，没有感知成本。

    /**
     * 把已经下完的 aria2 任务补记成「已下载」。
     * 只认 complete，中断与删除的不标（文件可能只写了一半）。
     * @returns {Promise<{marked: number[], already: number[], skipped: Array}>}
     */
    async function dlClaimAria2FinishedTasks(ctx, files) {
        const result = { marked: [], already: [], skipped: [] };
        if (!CFG.aria2Url) return result;
        if (!ctx || ctx.mode !== 'detail') return result;
        const list = Array.isArray(files) ? files : [];
        if (!list.length) return result;

        const indexByFileId = {};
        list.forEach(function (file, index) {
            if (file && file.fileId != null) indexByFileId[String(file.fileId)] = index;
        });

        const sender = dlAria2SenderGet();
        let stopped = [];
        try {
            // offset 传负数表示「从末尾倒数」，0 是从最早那条开始数的：
            // 要的是最近跑完的那批，所以必须用负 offset，写 0 会拿到最老的记录
            stopped = await sender.rpc('aria2.tellStopped', [-DL_ARIA2_FINISHED_LOOKBACK, DL_ARIA2_FINISHED_LOOKBACK, DL_ARIA2_STOPPED_KEYS]);
        } catch (e) {
            return result;
        }

        const done = dlLocalDoneLoad();
        const seenFileIds = {};

        (Array.isArray(stopped) ? stopped : []).forEach(function (task) {
            if (!task || task.status !== 'complete') return;
            const taskFiles = Array.isArray(task.files) ? task.files : [];
            taskFiles.forEach(function (taskFile) {
                const uris = taskFile && Array.isArray(taskFile.uris) ? taskFile.uris : [];
                if (!uris.length || !uris[0]) return;
                const parsed = parseNexusCdnUrl(uris[0].uri);
                if (!parsed) {
                    result.skipped.push({ gid: task.gid, reason: '不是 N 网 CDN 直链' });
                    return;
                }
                if (String(parsed.modId) !== String(ctx.modId)) {
                    result.skipped.push({ gid: task.gid, reason: '不属于当前 mod' });
                    return;
                }
                const fileId = pickFileIdByUrl(list, parsed.fileName, parsed.modId);
                if (!fileId) {
                    result.skipped.push({ gid: task.gid, reason: '文件列表里没有这个文件' });
                    return;
                }
                if (seenFileIds[String(fileId)]) return;
                seenFileIds[String(fileId)] = true;
                if (done[String(fileId)]) {
                    result.already.push(fileId);
                    return;
                }
                markDl(fileId);
                markPanelRowDownloaded(dlPanelRowByIndex(indexByFileId[String(fileId)]));
                result.marked.push(fileId);
            });
        });

        if (result.marked.length) {
            dlStatus('已补记 ' + result.marked.length + ' 个 aria2 完成的文件', 'ok');
        }
        return result;
    }

    // ---------- 从 aria2 已完成记录回填「已下载」----------
    //
    // 定位：一次性历史补救，不是常规机制。
    // 常规链路是「下载完成 → markDl(fileId) → 落 GM 存储 → 徽章」——浏览器下载与
    // aria2 下载（dlSendToAria2 在 complete 时标）都走这条，不需要回填。
    // 需要回填的只有一种情况：本功能上线前就用 aria2 下完的文件，当时没有记过账，
    // 所以给一个手动扫一遍 aria2 历史、补写标记的入口。它不是日常操作，放在设置面板
    // aria2 分组里与「测试连接」并排，点一次即可。

    /**
     * 从 N 网 CDN 直链里取出 gameId / modId 与文件名。
     * 直链形如 https://files.nexus-cdn.com/<gameId>/<modId>/<文件名>?md5=…&expires=…&user_id=…
     *
     * 末段文件名直接复用 fileNameFromUrl：它已经处理了「去掉查询串 + 百分号解码」。
     * 文件名在 URL 里是编码的（空格 → %20），不先解码就永远匹配不上接口返回的 uri。
     */
    function parseNexusCdnUrl(url) {
        const raw = String(url || '');
        const matched = /nexus-cdn\.com\/(\d+)\/(\d+)\//i.exec(raw);
        if (!matched) return null;
        return {
            gameId: matched[1],
            modId: matched[2],
            fileName: fileNameFromUrl(raw)
        };
    }

    /**
     * 从 CDN 文件名里拆出「名字」与「版本」。
     *
     * Nexus 的文件命名是 `<名字>-<modId>-<版本>-<时间戳>.<扩展名>`。版本本身还能再带一段
     * （`-1-0` 就是 1.0 版本），而名字里也可能带数字与连字符，光靠这条规则切不开——
     * 所以把已知的 modId 当锚点（modId 从直链路径里取得到、可靠），版本只认后面紧跟的那段。
     * 切不出来返回 null，交给调用方计入跳过：宁可少标一个，也不要错标一个。
     */
    function parseNexusFileNameVersion(fileName, modId) {
        const withoutExt = String(fileName || '').replace(/\.[a-z0-9]{1,8}$/i, '');
        const digitsModId = String(modId == null ? '' : modId).replace(/\D/g, '');
        // 没有 modId 可用时退回「任意数字段当锚点」，仍按最短名字切，避免把名字里的数字吃进去
        const anchor = digitsModId ? '-(' + digitsModId + ')-' : '-(\\d+)-';
        const matched = new RegExp('^(.*?)' + anchor + '(\\d+(?:-\\d+)*)-(\\d{9,})$').exec(withoutExt);
        if (!matched) return null;
        return { name: matched[1], version: matched[3].split('-').join('.') };
    }

    /**
     * 在模组的文件列表里按直链文件名找出 fileId。
     *
     * 为什么不能从文件名里的数字硬解析 fileId：
     * 现代命名带 `-<modId>-<版本>-<时间戳>`，但老文件的命名是 `<名字> 99 P-<modId>-…`，
     * 里面只有 modId、不含任何 fileId 线索。实测 modId 997 的 Character Anti Censorship
     * 真实 fileId 是 2092，而文件名里只有 997（那是 modId）。所以一律以接口数据为准。
     *
     * 三级匹配，逐级放宽：
     *   ① uri 完全相同 —— 接口的 uri 就是 CDN 直链末段，最可靠，实测 5/5 都能中
     *   ② 名字 + 版本都相同 —— uri 字段被改过或缺失时兜底
     *   ③ 名字前缀 + 版本相同 —— 老文件在名字后面塞了 `99 P` 这类尾巴
     * 三级都不中就返回空串，由调用方计入「跳过」。
     */
    function pickFileIdByUrl(files, fileName, modId) {
        const list = Array.isArray(files) ? files : [];
        const target = normalizeFileName(fileName);
        if (!list.length || !target) return '';

        const sameAsUri = list.filter(function (f) { return normalizeFileName(f.uri) === target; });
        if (sameAsUri.length) return sameAsUri[0].fileId;

        const parsed = parseNexusFileNameVersion(fileName, modId);
        if (!parsed) return '';

        const baseName = normalizeFileName(parsed.name);
        const sameNameVersion = list.filter(function (f) {
            return normalizeFileName(f.name) === baseName && String(f.version) === parsed.version;
        });
        if (sameNameVersion.length) return sameNameVersion[0].fileId;

        const prefixVersion = list.filter(function (f) {
            const apiName = normalizeFileName(f.name);
            return !!apiName && baseName.indexOf(apiName) === 0 && String(f.version) === parsed.version;
        });
        if (prefixVersion.length === 1) return prefixVersion[0].fileId;
        return '';
    }

    /** 把跳过原因归类计数：几十条明细直接铺在状态行里没人看得完 */
    function summarizeSkipReasons(skipped) {
        const counts = {};
        (Array.isArray(skipped) ? skipped : []).forEach(function (item) {
            const reason = (item && item.reason) || '未知原因';
            counts[reason] = (counts[reason] || 0) + 1;
        });
        return Object.keys(counts).map(function (reason) {
            return reason + ' ' + counts[reason];
        }).join('、');
    }

    /**
     * 把 aria2 已完成的任务回填成本机「已下载」标记。
     *
     * report(text, kind) 沿用 archiveDownload 的 log 约定：把每一步写进调用处的状态行。
     * 单条记录失败只记跳过、不中断整轮——回填是批处理，一条坏数据不该让其余全部作废。
     * 返回 { marked, skipped } 便于调用处与测试断言。
     */
    async function dlBackfillFromAria2(report) {
        const say = typeof report === 'function' ? report : function () {};
        const sender = dlAria2SenderGet();
        say('正在读取 aria2 已完成记录…', 'busy');

        // offset 是从最早那条结束任务开始数的（实测 tellStopped(0,20) 拿到的是最老的 20 条），
        // 所以直接从 0 取上限条，历史一旦超过上限，被丢掉的恰恰是最新那批——正是用户最想补的。
        // 先问一次总条数，从「总数 - 上限」开始取，保证拿到的是最近结束的那些。
        let backfillStart = 0;
        try {
            const globalStat = await sender.rpc('aria2.getGlobalStat', []);
            const stoppedTotal = Number(globalStat && globalStat.numStopped) || 0;
            backfillStart = Math.max(0, stoppedTotal - DL_ARIA2_BACKFILL_LIMIT);
        } catch (e) {
            // 拿不到总数就退回从头取：最多漏掉最新的那批，不比原来的行为更差
        }

        const stopped = await sender.rpc('aria2.tellStopped', [backfillStart, DL_ARIA2_BACKFILL_LIMIT, ['status', 'files']]);
        const tasks = (Array.isArray(stopped) ? stopped : []).filter(function (task) {
            return task && task.status === 'complete';
        });

        // 一条任务可能含多个文件；同一 URL 在 uris 里会重复很多份（aria2 为每个连接记一条），按 URL 去重
        const urls = [];
        tasks.forEach(function (task) {
            const files = Array.isArray(task.files) ? task.files : [];
            files.forEach(function (file) {
                const uris = file && Array.isArray(file.uris) ? file.uris : [];
                const uri = uris.length && uris[0] ? uris[0].uri : '';
                if (uri && urls.indexOf(uri) < 0) urls.push(uri);
            });
        });

        if (!urls.length) {
            say('aria2 里没有已完成任务', 'warn');
            return { marked: [], already: [], skipped: [], failed: [] };
        }

        // 同一个 mod 的多个文件只需要查一次文件列表：键是 gameId/modId，
        // 值是 { files } 或 { error }——失败也缓存，免得同 mod 的后续文件反复重试同一个坏请求
        const fileCache = {};
        // 回填是补历史，可能被反复点。计数必须按「本次新增」算：
        // 写标记本身是覆盖（markDl 对同一 fileId 幂等），但同类重复写会让第二次点
        // 报一串「标记成功」，看着像又补了一批、其实是原地踏步。
        const existing = dlLocalDoneLoad();
        const marked = [];    // 本次真正新增的
        const already = [];   // 之前就标过的
        const skipped = [];   // 认得出是文件但匹配不到 fileId（含非 N 网直链）
        const failed = [];    // 接口报错，没能判断
        let panelMarkedCount = 0;   // 其中有多少正好落在当前详情页的文件列表里（能当场点徽章）

        for (let i = 0; i < urls.length; i++) {
            const url = urls[i];
            say('回填 ' + (i + 1) + '/' + urls.length + '…', 'busy');

            const parsed = parseNexusCdnUrl(url);
            if (!parsed) {
                skipped.push({ url: url, reason: '不是 N 网 CDN 直链' });
                continue;
            }

            const cacheKey = parsed.gameId + '/' + parsed.modId;
            if (!fileCache[cacheKey]) {
                try {
                    const data = await gqlRequest(Q_MOD_FILES, { modId: parsed.modId, gameId: parsed.gameId }, 'ModFiles');
                    fileCache[cacheKey] = { files: (data && data.modFiles) || [] };
                } catch (error) {
                    // 失败也进缓存（否则同一个 mod 的后续文件会反复重试同一个失败请求），
                    // 并且用 { error } 显式标记，不靠 instanceof 判断——跨 realm（沙箱、
                    // 不同全局环境）时 instanceof 会不成立，接口失败会被误当成「匹配不到 fileId」
                    fileCache[cacheKey] = { error: error, files: [] };
                }
            }

            const cached = fileCache[cacheKey];
            if (cached.error) {
                failed.push({ url: url, reason: '文件列表接口失败' });
                continue;
            }

            const fileId = pickFileIdByUrl(cached.files, parsed.fileName, parsed.modId);
            if (!fileId) {
                skipped.push({ url: url, reason: '匹配不到 fileId' });
                continue;
            }
            // 同一文件被多个任务下过（续传、重下会各留一条记录），也只算一次
            if (marked.indexOf(fileId) >= 0 || already.indexOf(fileId) >= 0) continue;

            if (Object.prototype.hasOwnProperty.call(existing, String(fileId))) {
                already.push(fileId);
                continue;
            }

            markDl(fileId);
            marked.push(fileId);
            // 回填补的是历史，很可能补的是别的 mod 的文件；只有它正好也在当前详情页的
            // 文件列表里时，才顺手把那一行的徽章点亮。少了这一步，用户点完回填看到
            // 界面毫无变化，会以为没生效——原来那句「重新打开文件列表即可看到徽章」
            // 其实是在替这个缺失背书。
            const panelIndex = (Array.isArray(state.dlFiles) ? state.dlFiles : []).findIndex(function (entry) {
                return String(entry && entry.fileId) === String(fileId);
            });
            if (panelIndex >= 0) {
                markPanelRowDownloaded(dlPanelRowByIndex(panelIndex));
                panelMarkedCount++;
            }
        }

        // 反馈给出四个数：本次新增 / 已存在 / 跳过 / 失败。
        // 已存在单列，避免第二次点被读成「又补了一批」
        const summary = ['新增 ' + marked.length + '、已存在 ' + already.length +
            '、跳过 ' + skipped.length + '、失败 ' + failed.length];
        if (skipped.length) summary.push('跳过原因：' + summarizeSkipReasons(skipped));
        if (marked.length) summary.push(panelMarkedCount ? '当前列表里 ' + panelMarkedCount + ' 个已点亮徽章' : '重新打开文件列表即可看到徽章');
        if (!marked.length && already.length) summary.push('没有需要补记的文件');
        const kind = (failed.length && !marked.length) ? 'err' : (marked.length ? 'ok' : 'warn');
        say(summary.join('，'), kind);
        return { marked: marked, already: already, skipped: skipped, failed: failed };
    }

    /** 触发下载：a[download] 点击，不离开当前页；nxm:// 交给 Vortex */
    function triggerDownload(url, fileName) {
        if (/^nxm:\/\//i.test(url)) { location.href = url; return; }
        const a = document.createElement('a');
        a.href = url;
        // 没有扩展名时交给 Content-Disposition 决定，避免存成无后缀文件
        const name = (fileName || '').trim();
        if (name && /\.[a-z0-9]{1,8}$/i.test(name)) a.download = name;
        a.rel = 'noopener';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(function () { if (a.parentElement) a.remove(); }, 1000);
    }

    // ---------- 按 mod 归档下载（1.4.0 新增）----------
    //
    // 目标：一次下载 = 一个 <Mod名>/ 文件夹，里面放该 mod 的压缩包与预览图。
    //
    // 为什么不能沿用上面的 triggerDownload：
    //   a[download] 的 download 属性只是「建议文件名」，不含路径。Chrome 会把其中的 / 换成 _，
    //   靠它永远建不出文件夹。要建子目录只能走扩展的 downloads API（GM_download → filename）。
    //
    // ScriptCat 的两个源码级行为，决定参数怎么写（写错就整条链路失效）：
    //   1) GM_download 默认 downloadMode='native'，会先用 GM_xmlhttpRequest 把文件整个读进内存，
    //      几百 MB 的 mod 会拖死标签页。必须显式传 downloadMode:'browser'，
    //      它才是「URL 直传 chrome.downloads.download」，原生下载、零内存占用。
    //   2) 它只把 [\x00-\x1F\\:*?"<>|] 换成 '-'，正斜杠 / 不在其中，
    //      所以 name:'Mod名/file.zip' 会原样传到 filename，Chrome 据此创建子目录。
    //
    // 图片为什么也走 GM_download：
    //   fetch 图片会被 staticdelivery.nexusmods.com 的 CORS 拦住；
    //   跨域 <a download> 指定的文件名会被浏览器忽略（只会跳转打开图片）。
    //   只有 GM_download 能把图片按指定相对路径落进目录。

    const DL_FOLDER_BAD = /[\x00-\x1F\\/:*?"<>|]/g;  // 目录名里一个都不许留（/ 也要，否则会多建一层）
    const DL_FOLDER_MAX = 80;                         // 目录名长度上限，避开各系统路径长度限制
    const DL_FILE_NAME_MAX = 120;                     // 文件名长度上限（保留扩展名）
    const DL_IMG_GAP_MS = 400;                        // 相邻图片下载间隔，避免一次弹太多下载被浏览器拦
    // 把图片交给 aria2 时每批多少个任务：一次投几十上百个会把 aria2 的待下载队列
    // 和回显状态行一起压垮，分批投递还能在批次之间更新「已发 M/N」的进度
    const DL_ARIA2_IMAGE_BATCH = 20;
    const DL_FILE_EXT = /\.(zip|7z|rar|tar|gz|tgz|xz|bz2|zst|fomod|omod|exe|bin|pak|jar|pdf|txt)$/i;
    const DL_IMG_EXT = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;

    // ---------- File System Access 通道（自己建目录，不依赖管理器）----------
    //
    // 为什么需要它：GM_download 能不能建子目录，取决于管理器是否把 name 原样传给
    // chrome.downloads.filename —— 实测在部分环境里没生效，文件直接落在下载根目录。
    // 这条路不经过管理器、不经过浏览器下载设置：脚本自己 getDirectoryHandle(名字,{create:true})
    // 建目录、自己 createWritable() 写文件，路径 100% 可控，还能把根目录指到任意位置（含网络盘）。
    //
    // 代价：用户点一次「选择保存目录」授权。handle 存 IndexedDB 之后一直复用；
    // 浏览器重启后权限退回 prompt，面板会提示重新授权。

    const DL_DB_NAME = 'nme-archive';
    const DL_DB_VERSION = 1;
    const DL_DB_STORE = 'root';
    const DL_DB_KEY = 'dir';
    const DL_ROOT_NAME_KEY = 'nme.archive.rootName';   // GM 存储里的目录名标记，用于诊断记录丢失
    const DL_PROGRESS_THROTTLE_MS = 500;   // 进度刷面板的最小间隔，避免大文件把 DOM 刷爆

    /** 页面真实的 showDirectoryPicker：油猴沙箱里的 window 可能是代理对象 */
    function dlPickerApi() {
        const realWindow = (typeof unsafeWindow !== 'undefined' && unsafeWindow) ? unsafeWindow : window;
        if (realWindow && typeof realWindow.showDirectoryPicker === 'function') {
            return realWindow.showDirectoryPicker.bind(realWindow);
        }
        return null;
    }

    function dlOpenDb() {
        // 用页面真实 indexedDB：沙箱若把 indexedDB 隔离，handle 会存进另一个库，下次读不到
        const idb = (typeof unsafeWindow !== 'undefined' && unsafeWindow && unsafeWindow.indexedDB)
            ? unsafeWindow.indexedDB
            : indexedDB;
        return new Promise(function (resolve, reject) {
            let request;
            try { request = idb.open(DL_DB_NAME, DL_DB_VERSION); }
            catch (e) { reject(e); return; }
            request.onupgradeneeded = function () {
                const db = request.result;
                if (!db.objectStoreNames.contains(DL_DB_STORE)) db.createObjectStore(DL_DB_STORE);
            };
            request.onsuccess = function () { resolve(request.result); };
            request.onerror = function () { reject(request.error || new Error('IndexedDB 打不开')); };
        });
    }

    async function dlSaveRootHandle(handle) {
        const db = await dlOpenDb();
        try {
            await new Promise(function (resolve, reject) {
                const tx = db.transaction(DL_DB_STORE, 'readwrite');
                tx.objectStore(DL_DB_STORE).put(handle, DL_DB_KEY);
                tx.oncomplete = function () { resolve(true); };
                tx.onerror = function () { reject(tx.error || new Error('保存目录授权失败')); };
            });
        } finally { db.close(); }
    }

    async function dlLoadRootHandle() {
        const db = await dlOpenDb();
        try {
            return await new Promise(function (resolve, reject) {
                const tx = db.transaction(DL_DB_STORE, 'readonly');
                const request = tx.objectStore(DL_DB_STORE).get(DL_DB_KEY);
                request.onsuccess = function () { resolve(request.result || null); };
                request.onerror = function () { reject(request.error || new Error('读取目录授权失败')); };
            });
        } finally { db.close(); }
    }

    /** 授权是否仍有效。只查询不弹窗：requestPermission 必须在用户手势里调用 */
    async function dlPermissionGranted(handle) {
        if (!handle || typeof handle.queryPermission !== 'function') return false;
        try { return (await handle.queryPermission({ mode: 'readwrite' })) === 'granted'; }
        catch (e) { return false; }
    }

    /** 让用户选一次保存根目录（必须在点击事件里调用，浏览器要求用户手势） */
    async function chooseArchiveRoot() {
        const picker = dlPickerApi();
        if (!picker) {
            showToast('浏览器不支持', '当前浏览器没有 File System Access（需要 Chrome / Edge），只能落到浏览器下载目录', 'err');
            return null;
        }
        try {
            const handle = await picker({ mode: 'readwrite', id: 'nme-archive-root' });
            await dlSaveRootHandle(handle);
            // GM 存储留个名字：万一下次 IDB 读不到，能区分「没选过」和「选过但记录丢了」
            try { GM_setValue(DL_ROOT_NAME_KEY, handle.name); } catch (ignored) { /* 存不了不影响主流程 */ }
            showToast('已选择保存目录', '之后下载会自动存到「' + handle.name + '/<Mod名>/」', 'ok');
            return handle;
        } catch (e) {
            if (e && e.name === 'AbortError') return null;   // 用户取消，不算失败
            showToast('选择目录失败', (e && e.message) || String(e), 'err');
            return null;
        }
    }

    /**
     * 取可用根目录，授权失效时在用户手势窗口内自动恢复。
     *
     * 为什么必须「点击后立刻调用」：requestPermission 依赖用户激活状态（约 5 秒），
     * 中间只要先 await 过一次网络请求就可能失效，于是静默降级到浏览器下载、不再建文件夹。
     * 返回值带 reason，调用方据此决定是提示去选目录、还是提示重新授权。
     */
    async function dlEnsureRoot() {
        let handle = null;
        try { handle = await dlLoadRootHandle(); } catch (e) { handle = null; }
        if (!handle) {
            // IDB 读不到：可能是沙箱隔离了 indexedDB，也可能是浏览器清了站点数据。
            // 用 GM 存储里的名字标记判断是「从没选过」还是「选过但记录丢了」。
            let remembered = '';
            try { remembered = GM_getValue(DL_ROOT_NAME_KEY, '') || ''; } catch (ignored) { remembered = ''; }
            return { handle: null, reason: remembered ? 'lost' : 'not-chosen' };
        }
        const permission = { mode: 'readwrite' };
        try {
            if (await handle.queryPermission(permission) === 'granted') {
                return { handle: handle, reason: 'ok' };
            }
            const granted = await handle.requestPermission(permission);
            if (granted === 'granted') return { handle: handle, reason: 'renewed' };
            return { handle: null, reason: 'denied' };
        } catch (e) {
            return { handle: null, reason: 'error' };
        }
    }

    /** 把 dlEnsureRoot 的 reason 翻成用户能看懂的一句话 */
    function dlRootProblemText(reason) {
        if (reason === 'not-chosen') return '还没选保存目录';
        if (reason === 'lost') return '保存目录记录丢失（浏览器可能清了站点数据），需要重选一次';
        if (reason === 'denied') return '保存目录授权被拒绝';
        if (reason === 'error') return '保存目录授权状态异常';
        return '';
    }

    /**
     * 拼 <游戏名>/<Mod名> 目录路径。游戏名取不到时只留 Mod 名一层，
     * 不要用 unknown-game 之类占位目录把文件埋起来。
     */
    function archiveFolderPath(gameName, modFolder) {
        const mod = sanitizeFolderName(modFolder, 'unknown-mod');
        const game = String(gameName || '').trim() ? sanitizeFolderName(gameName, '') : '';
        return game ? game + '/' + mod : mod;
    }

    /**
     * 当前页面的游戏显示名。
     * 面包屑里第一个是「游戏」总入口，第二个才是具体游戏页；
     * 只认 /games/<domain> 这一层，避开 /games/<domain>/mods 之类的子链接。
     */
    function pickGameNameFromDom() {
        const links = document.querySelectorAll('#breadcrumb a[href*="/games/"]');
        for (let i = 0; i < links.length; i++) {
            const href = links[i].getAttribute('href') || '';
            if (!/\/games\/[^/]+\/?$/.test(href)) continue;
            const text = (links[i].textContent || '').trim();
            if (text) return text;
        }
        return '';
    }

    /** GM_xmlhttpRequest 取整个响应为 blob（跨域兜底通道） */
    function dlFetchBlobViaGm(url, onProgress) {
        return new Promise(function (resolve, reject) {
            GM_xmlhttpRequest({
                method: 'GET',
                url: url,
                responseType: 'blob',
                timeout: 0,
                onprogress: function (event) {
                    if (typeof onProgress === 'function') onProgress({ loaded: event.loaded, total: event.total });
                },
                onload: function (response) {
                    if (response.status >= 200 && response.status < 300) {
                        resolve({
                            blob: response.response,
                            headers: response.responseHeaders || '',
                            finalUrl: response.finalUrl || ''
                        });
                    } else {
                        reject(new Error('HTTP ' + response.status));
                    }
                },
                onerror: function () { reject(new Error('网络错误')); },
                ontimeout: function () { reject(new Error('下载超时')); }
            });
        });
    }

    /**
     * 把 url 流式写入 dirHandle/name。
     *
     * 关键顺序：先把数据拿到手，再创建文件。
     * 反过来（先 getFileHandle({create:true}) 再 fetch）一旦请求失败，
     * abort() 只丢弃写入内容、不会删掉已创建的文件，磁盘上就留下一个 0 字节的压缩包。
     * 另外无论走哪条通道，最后都校验写入字节数，0 字节一律删文件并报错。
     */
    async function dlWriteUrlToFile(dirHandle, fileNameHint, url, onProgress) {
        let loadedBytes = 0;
        let finalName = sanitizeFileName(fileNameHint, 'file.zip');
        // 已落盘的文件名：任何失败都要按它清掉，否则会留下 0 字节空壳
        let createdName = '';
        try {
            const response = await dlFetchForDownload(url);
            if (!response.ok) throw new Error('HTTP ' + response.status);
            // 响应到手才知道真实文件名（重定向之后才有 CDN 直链）
            finalName = dlResolveFinalFileName(response, fileNameHint);
            const fileName = finalName;
            if (!response.body || typeof response.body.getReader !== 'function') {
                const buffer = await response.arrayBuffer();
                loadedBytes = buffer.byteLength;
                await dlWriteBuffer(dirHandle, fileName, buffer);
            } else {
                // 同名文件不覆盖：生成 xxx (1).zip 这样的名字，与浏览器下载行为一致
                const uniqueName = await dlUniquifyName(dirHandle, fileName);
                finalName = uniqueName;
                const fileHandle = await dirHandle.getFileHandle(uniqueName, { create: true });
                createdName = uniqueName;
                const writable = await fileHandle.createWritable();
                const total = Number(response.headers.get('content-length') || 0);
                const reader = response.body.getReader();
                try {
                    for (;;) {
                        const chunk = await reader.read();
                        if (chunk.done) break;
                        await writable.write(chunk.value);
                        loadedBytes += chunk.value.byteLength;
                        if (typeof onProgress === 'function') onProgress({ loaded: loadedBytes, total: total });
                    }
                    await writable.close();
                } catch (streamError) {
                    try { await writable.abort(); } catch (ignored) { /* 已失败，忽略 */ }
                    throw streamError;
                }
            }
        } catch (fetchError) {
            // 先清掉可能已创建的空壳文件再决定后续：
            // 切后台中止时响应还没到手、名字仍是兜底名，不删就会留下 0 字节压缩包
            await dlRemoveEntry(dirHandle, createdName || finalName);
            createdName = '';
            // 切后台主动中止时直接抛出：交给前台的守卫处理，
            // 绝不能落到 GM_xhr 兜底，否则会把整个文件读进内存
            if (dlIsAbortError(fetchError)) throw fetchError;
            // fetch 通道失败（CORS / 403 / 网络）：改用 GM_xhr 取完整 blob 再写
            if (typeof GM_xmlhttpRequest !== 'function') {
                throw fetchError;
            }
            let fetched = null;
            try {
                fetched = await dlFetchBlobViaGm(url, onProgress);
            } catch (gmError) {
                await dlRemoveEntry(dirHandle, finalName);
                throw gmError;
            }
            if (!fetched || !fetched.blob || !fetched.blob.size) {
                await dlRemoveEntry(dirHandle, finalName);
                throw new Error('下载内容为空（0 字节）');
            }
            // 兜底通道同样定名：GM_xhr 的 finalUrl 就是重定向后的 CDN 直链
            finalName = dlPickFileNameFromParts(fetched.headers, fetched.finalUrl, fileNameHint);
            loadedBytes = fetched.blob.size;
            await dlWriteBuffer(dirHandle, finalName, fetched.blob);
        }
        if (!loadedBytes) {
            await dlRemoveEntry(dirHandle, finalName);
            throw new Error('下载内容为空（0 字节），已删除空文件');
        }
        return finalName;
    }

    /**
     * 决定最终落盘文件名。
     *
     * Nexus 给的下载地址通常不是 CDN 直链，而是会 302 到 CDN 的接口地址，
     * 直链末段拿不到真实文件名 —— 真实名（形如 <标题>-<modId>-<fileId>-<版本>-<时间戳>.zip）
     * 只在跟随重定向之后才出现，所以必须在响应到手之后才定名。
     * 优先级：Content-Disposition → 重定向后的最终 URL 末段 → 调用方提示名。
     */
    function dlResolveFinalFileName(response, hint) {
        let disposition = '';
        let finalUrl = '';
        try { disposition = response.headers.get('content-disposition') || ''; } catch (ignored) { /* 头读不到就跳过 */ }
        try { finalUrl = response.url || ''; } catch (ignored) { /* 同上 */ }
        return dlPickFileNameFromParts(disposition, finalUrl, hint);
    }

    /** 从 Content-Disposition 文本里取文件名 */
    function dlDispositionFileName(disposition) {
        const match = /filename\*=UTF-8''([^;]+)|filename="?([^";]+)"?/i.exec(String(disposition || ''));
        if (!match) return '';
        const raw = match[1] || match[2] || '';
        try { return decodeURIComponent(raw); } catch (e) { return raw; }
    }

    /**
     * 从「响应头文本 + 最终 URL + 提示名」里定名。
     * GM_xmlhttpRequest 兜底通道拿不到 Response 对象，只能把它的 responseHeaders 与 finalUrl 传进来。
     */
    function dlPickFileNameFromParts(disposition, finalUrl, hint) {
        const candidates = [dlDispositionFileName(disposition), fileNameFromUrl(finalUrl), String(hint || '')];
        for (let i = 0; i < candidates.length; i++) {
            const raw = String(candidates[i] || '').trim();
            if (!raw) continue;
            const cleaned = raw.replace(DL_FOLDER_BAD, '_').trim();
            if (DL_FILE_EXT.test(cleaned)) return sanitizeFileName(cleaned, cleaned);
        }
        return sanitizeFileName(hint, 'file.zip');
    }

    /**
     * 下载文件专用的 fetch。
     *
     * 关键：不能带 credentials:'include'。
     * Nexus 的下载地址会 302 到 CDN，而 CDN 返回 access-control-allow-origin: *，
     * 按 CORS 规范带凭据的请求不允许通配符源，浏览器直接抛 TypeError: Failed to fetch（实测）。
     * 用默认的 same-origin：同源请求自动带 cookie，跨域重定向自动降级为无凭据，两种场景都成立。
     * 若仍被 401/403 拒绝（个别文件确实要凭据），再用 include 重试一次。
     */
    async function dlFetchForDownload(url, options) {
        const opts = options || {};
        const baseInit = { method: opts.method || 'GET' };
        if (opts.headers) baseInit.headers = opts.headers;
        if (opts.signal) baseInit.signal = opts.signal;
        let response = await fetch(url, baseInit);
        if (response.status === 401 || response.status === 403) {
            try {
                const retryInit = Object.assign({}, baseInit, { credentials: 'include' });
                response = await fetch(url, retryInit);
            } catch (ignored) {
                // 带凭据被 CORS 拒绝时保留第一次的响应，走原有错误处理
            }
        }
        return response;
    }

    /**
     * 探测真实文件名。
     * GM_download 是 URL 直传，下载完没法改名，只能先 HEAD 一次拿响应头；
     * 探测失败（405/403/网络）不影响下载，退回提示名。
     */
    async function dlProbeFileName(url, hint) {
        try {
            const response = await dlFetchForDownload(url, { method: 'HEAD' });
            if (response.ok) return dlResolveFinalFileName(response, hint);
        } catch (ignored) { /* 探测失败就用提示名 */ }
        return hint;
    }

    /** 整块写入：小文件与 blob 兜底通道用 */
    async function dlWriteBuffer(dirHandle, fileName, data) {
        const fileHandle = await dirHandle.getFileHandle(fileName, { create: true });
        const writable = await fileHandle.createWritable();
        await writable.write(data);
        await writable.close();
    }

    /**
     * 目标目录里若已有同名文件，生成不冲突的名字（`xxx (1).zip`）。
     * 与浏览器原生下载行为一致：不覆盖已有文件。
     * 正常情况不会触发——N 网 CDN 真名自带 fileId 与版本；
     * 只有拿不到真名、退回兜底名时，同 mod 的同名文件才会撞名。
     */
    /**
     * 目标目录里若已有同名文件，生成不冲突的名字（`xxx (1).zip`）。
     * 与浏览器原生下载行为一致：不覆盖用户的已有文件。
     *
     * allowOverwrite 用于「这是我们自己上次没下完的文件」的情况：
     * 浏览器关掉重开后，续传可能因为链接换了、服务器忽略 Range 等原因归零重下，
     * 此时目录里躺着的半截文件是残次品，应当直接覆盖，
     * 否则会被当成「用户的文件」保护起来，多出一个 xxx (1).zip。
     * 判定交给调用方（依据断点记录），这里只按传入的意愿执行。
     */
    async function dlUniquifyName(dirHandle, fileName, allowOverwrite) {
        // 返回 'free'（不存在）/ 'empty'（存在但是 0 字节）/ 'taken'（存在且有内容）
        const probe = async function (name) {
            try {
                const handle = await dirHandle.getFileHandle(name);
                const file = await handle.getFile();
                return (Number(file.size) || 0) > 0 ? 'taken' : 'empty';
            } catch (e) {
                return 'free';
            }
        };
        const first = await probe(fileName);
        // 0 字节文件是上一次中断留下的空壳，没有任何内容值得保留：
        // 直接复用这个名字覆盖它，否则每次重试都会多出一个「xxx (1).zip」，
        // 空壳越攒越多，还让人以为下载出了两种文件。
        if (first === 'free' || first === 'empty') return fileName;
        if (allowOverwrite) return fileName;   // 自己的未完成文件，覆盖它继续
        const dot = fileName.lastIndexOf('.');
        const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
        const ext = dot > 0 ? fileName.slice(dot) : '';
        for (let i = 1; i <= 50; i++) {
            const candidate = stem + ' (' + i + ')' + ext;
            const state = await probe(candidate);
            if (state === 'free' || state === 'empty') return candidate;
        }
        return stem + ' (' + Date.now() + ')' + ext;
    }

    /** 删掉失败时留下的空文件，避免磁盘上出现 0 字节压缩包 */
    async function dlRemoveEntry(dirHandle, fileName) {
        try { await dirHandle.removeEntry(fileName); } catch (ignored) { /* 本来就不存在就算了 */ }
    }

    /**
     * 在根目录下按 folderPath 逐级建目录并写入一个文件。
     * getDirectoryHandle 只接受单级名字，所以 <游戏名>/<Mod名> 必须自己逐段拆开建。
     */
    // ---------- 目标目录断点续传 ----------
    //
    // 早先的续传把下载先落 OPFS（要 Worker + createSyncAccessHandle 才能实时落盘），
    // 那条链依赖页面允许 blob Worker 等外部条件，实测在目标页面一直不可用、
    // 每次都被迫降级，等于续传从没生效过。
    //
    // 现在改为直接对目标目录里的文件续写，只用已授权成功的 File System Access：
    //   · 文件名与已写偏移记在 GM 存储里，刷新页面也还在
    //   · FileSystemWritableFileStream 是「close 才落到目标文件」，所以按段 close，
    //     段内数据才真正进磁盘；中断最多丢最后一段，下次从上次 close 的偏移继续
    //   · 断点记录只在 close 成功后更新，保证记录不超过磁盘实际大小

    const DL_SEGMENT_BYTES = 4 * 1024 * 1024;   // 写满 4MB 落一次盘（快网速下主要靠这条）
    const DL_ABORT_ON_HIDDEN = false;           // 切后台是否主动中止下载（详见 init 处说明）
    // 时间兜底：距上次落盘满这么久才考虑落盘。
    // 定得比「希望的中断损失」大，是因为落盘本身有成本：close 要 fsync、重开要
    // getFileHandle + createWritable，保存目录若是网络盘（SMB/CIFS）每次都是网络往返。
    // 慢速网络下按体积要等好几分钟，但按时间频繁落盘反而把带宽耗在落盘上。
    const DL_SEGMENT_MS = 180 * 1000;
    // 时间到了也至少攒够这么多才落盘，避免「只写了几十 KB 就 close 一次」
    const DL_SEGMENT_MIN_BYTES = 1 * 1024 * 1024;
    // 单次落盘超过这个耗时就打日志：网络盘上 fsync 走网络往返，
    // 出现过就说明慢在落盘而不是带宽
    const DL_FLUSH_WARN_MS = 300;

    /** 打开可续写的 writable：offset>0 时保留已有内容并定位到末尾 */
    async function dlOpenWritable(dirHandle, fileName, offset) {
        const fileHandle = await dirHandle.getFileHandle(fileName, { create: true });
        const writable = await fileHandle.createWritable({ keepExistingData: offset > 0 });
        if (offset > 0) await writable.seek(offset);
        return writable;
    }

    /**
     * 从目标目录续写下载。返回 { fileName, totalBytes }。
     * 不依赖 OPFS/Worker，只要目录授权可用就能续。
     */
    /** 读上次断点：记录里有文件名、且目录里确实存在该文件，才算可续 */
    async function resolveResumeState(dirHandle, record) {
        let fileName = (record && record.fileName) || '';
        let offset = 0;
        if (fileName) {
            try {
                const existing = await dirHandle.getFileHandle(fileName);
                const file = await existing.getFile();
                offset = Number(file.size) || 0;
            } catch (e) {
                fileName = '';
                offset = 0;
            }
        }
        return { fileName: fileName, offset: offset };
    }

    /**
     * 发出续传请求并解析响应头，返回校正后的偏移与总大小。
     * 服务器给的起点不对、或 ETag 变了，都会把偏移归零（宁可重下也不能拼错文件）。
     */
    async function beginResumeFetch(url, offset, record, say) {
        dlVisibilityController = new AbortController();
        dlAbortReason = '';
        const headers = {};
        if (offset > 0) headers['Range'] = 'bytes=' + offset + '-';
        const response = await dlFetchForDownload(url, {
            headers: headers,
            signal: dlVisibilityController.signal
        });
        if (!response.ok) throw new Error('HTTP ' + response.status);

        let total = 0;
        if (response.status === 206) {
            const contentRange = response.headers.get('content-range') || '';
            total = dlTotalFromContentRange(contentRange);
            if (!total) {
                const segmentLength = Number(response.headers.get('content-length') || 0);
                if (segmentLength) total = offset + segmentLength;
            }
            const serverStart = dlStartFromContentRange(contentRange);
            if (serverStart >= 0 && serverStart !== offset) {
                say('服务器续传起点与本地不一致，重新下载', 'warn');
                offset = 0;
            }
            const etag = response.headers.get('etag') || '';
            if (record && record.etag && etag && etag !== record.etag) {
                say('文件已更新，旧断点作废，重新下载', 'warn');
                offset = 0;
            }
        } else {
            if (offset > 0) say('服务器未按断点返回，改为从头下载', 'warn');
            offset = 0;
            total = Number(response.headers.get('content-length') || 0);
        }
        return { response: response, offset: offset, total: total };
    }

    /** 分段写入目标目录，每满一段落盘一次并更新断点；返回实际写入字节数 */
    /**
     * 这一段是否该落盘了。
     * 两个条件任一满足即可：写满 4MB（快网速下按体积分块，减少 close 次数），
     * 或距上次落盘满 30 秒（慢网速下 4MB 要等几分钟，按时间兜底把中断损失压到半分钟）。
     * 抽成纯函数便于单测这两个条件的边界。
     */
    function shouldFlushSegment(sinceClose, lastCloseAt, now) {
        if (sinceClose >= DL_SEGMENT_BYTES) return true;
        if (sinceClose < DL_SEGMENT_MIN_BYTES) return false;
        return (now - lastCloseAt) >= DL_SEGMENT_MS;
    }

    async function writeSegmentedToDir(dirHandle, fileName, response, offset, total, resumeKey, onProgress, say) {
        let written = offset;
        let sinceClose = 0;
        let lastCloseAt = Date.now();
        // 停滞看门狗：read() 挂起时事件循环仍能跑，所以定时器可以主动掐断请求。
        // 触发前先核实「磁盘上文件的实际大小」：
        //   内存里的 written 与磁盘不一定同步（写入有缓冲），只要磁盘确实变大了，
        //   就说明数据在进，立刻刷新计时、不中断。
        //   这一步是必要的：read() 按服务器分块返回，块内到达的字节感知不到，
        //   慢速网络下若服务器分块很大，光看内存计数会误判成停滞。
        let lastAdvanceAt = Date.now();
        let stalled = false;
        const watchdog = setInterval(async function () {
            if (stalled) return;
            if (!isStalled(lastAdvanceAt, Date.now())) return;
            try {
                const probeHandle = await dirHandle.getFileHandle(fileName);
                const probeFile = await probeHandle.getFile();
                const onDisk = Number(probeFile.size) || 0;
                if (onDisk > written) {
                    written = onDisk;          // 以磁盘为准，顺手把内存计数补齐
                    lastAdvanceAt = Date.now();
                    return;
                }
            } catch (e) {
                // 读不到大小（文件被删 / 权限问题）就按原判据继续
            }
            stalled = true;
            dlAbortCurrentFetch('stall');
        }, DL_STALL_CHECK_MS);
        let writable = await dlOpenWritable(dirHandle, fileName, offset);
        try {
            if (!response.body || typeof response.body.getReader !== 'function') {
                const buffer = await response.arrayBuffer();
                if (buffer.byteLength) {
                    await writable.write(buffer);
                    written += buffer.byteLength;
                }
                await writable.close();
            } else {
                const reader = response.body.getReader();
                for (;;) {
                    const chunk = await reader.read();
                    if (chunk.done) break;
                    const value = chunk.value;
                    if (!value || !value.byteLength) continue;
                    await writable.write(value);
                    written += value.byteLength;
                    sinceClose += value.byteLength;
                    lastAdvanceAt = Date.now();
                    if (typeof onProgress === 'function') onProgress({ loaded: written, total: total });
                    // 两个条件任一满足就落盘：
                    //   · 写满 4MB —— 快网速下按体积分块，避免 close 次数过多；
                    //   · 距上次落盘超过 30 秒 —— 慢网速下 4MB 要等好几分钟，
                    //     只靠体积会让「中断一次丢几分钟进度」，用时间兜底把损失压到半分钟。
                    const now = Date.now();
                    if (shouldFlushSegment(sinceClose, lastCloseAt, now)) {
                        // 记录一次落盘耗时：网络盘上这一步可能吃掉大量带宽，
                        // 超过 300ms 就打进日志，便于判断慢是落盘还是网络造成的
                        const flushStartedAt = Date.now();
                        await writable.close();
                        if (resumeKey) dlResumeSave(resumeKey, { fileName: fileName, offset: written, total: total });
                        writable = await dlOpenWritable(dirHandle, fileName, written);
                        const flushCost = Date.now() - flushStartedAt;
                        if (flushCost > DL_FLUSH_WARN_MS && typeof say === 'function') {
                            say('落盘耗时 ' + flushCost + 'ms（本次写入 ' + fmtSize(sinceClose) + '）', 'warn');
                        }
                        sinceClose = 0;
                        lastCloseAt = now;
                    }
                }
                await writable.close();
            }
        } catch (streamError) {
            try { await writable.close(); } catch (ignored) { /* 已失效就忽略 */ }
            if (resumeKey && written > offset) {
                dlResumeSave(resumeKey, { fileName: fileName, offset: written, total: total });
            }
            throw streamError;
        } finally {
            clearInterval(watchdog);
        }
        return written;
    }

    async function dlDownloadToDirResumable(dirHandle, fileNameHint, url, resumeKey, onProgress, log) {
        const say = typeof log === 'function' ? log : function () {};
        const record = resumeKey ? dlResumeLoad(resumeKey) : null;

        // 1) 上次下到哪
        const state = await resolveResumeState(dirHandle, record);
        let fileName = state.fileName;
        let offset = state.offset;

        // 2) 发请求并解析响应（服务器起点不符 / ETag 变化都会把偏移归零）
        const fetched = await beginResumeFetch(url, offset, record, say);
        const response = fetched.response;
        offset = fetched.offset;
        const total = fetched.total;

        if (!fileName) fileName = dlResolveFinalFileName(response, fileNameHint);
        // 从头下载且目录里已有同名文件时换名，别盖掉用户已有的文件。
        // 例外：断点记录指向同一个文件、且记录显示确实没下完（偏移小于总大小），
        // 说明那个半截文件是我们自己上次留下的残次品，直接覆盖继续，
        // 不能加 (1)——否则浏览器重开后每次都会多出一个 xxx (1).zip。
        if (offset === 0) {
            const isOwnIncomplete = !!(record && record.fileName === fileName &&
                Number(record.total) > 0 && Number(record.offset) < Number(record.total));
            fileName = await dlUniquifyName(dirHandle, fileName, isOwnIncomplete);
        }
        if (offset > 0) say('从断点 ' + fmtSize(offset) + ' 继续下载', 'ok');

        // 3) 分段写入，每段落盘一次
        const written = await writeSegmentedToDir(
            dirHandle, fileName, response, offset, total, resumeKey, onProgress, say
        );

        if (!written) {
            await dlRemoveEntry(dirHandle, fileName);
            throw new Error('下载内容为空（0 字节）');
        }
        if (total && written !== total) {
            if (resumeKey) dlResumeSave(resumeKey, { fileName: fileName, offset: written, total: total });
            throw new Error('下载不完整（' + fmtSize(written) + ' / ' + fmtSize(total) + '），可重试续传');
        }
        if (resumeKey) dlResumeClear(resumeKey);
        return { fileName: fileName, totalBytes: written };
    }

    async function dlSaveToRoot(rootHandle, folderPath, fileName, url, onProgress, resumeKey, log) {
        const segments = String(folderPath || '').split('/').filter(Boolean);
        let dirHandle = rootHandle;
        for (let i = 0; i < segments.length; i++) {
            dirHandle = await dirHandle.getDirectoryHandle(segments[i], { create: true });
        }
        // 慢速网络走断点续传：中断后从已下载位置接上，而不是从头再来。
        // 用目标目录续写（不依赖 OPFS/Worker），实测那条路在目标页面一直降级。
        if (resumeKey) {
            const resumed = await dlDownloadToDirResumable(
                dirHandle, fileName, url, resumeKey, onProgress, log
            );
            return resumed.fileName;
        }
        return await dlWriteUrlToFile(dirHandle, fileName, url, onProgress);
    }

    // ---------- OPFS 断点续传（已弃用）----------
    //
    // 【已弃用】下载已改为「目标目录续写」（dlDownloadToDirResumable）：
    // 那条路只依赖已授权的 File System Access，不再需要 Worker 与 OPFS。
    // 保留本段仅为回退参考，当前没有任何调用点，将来可整段删除。
    //
    // 为什么单独做一套：
    //   站点限速时单个 mod 可能要下几十分钟，任何一次网络抖动都会让「直接写目标目录」从头重来。
    //   实测对比（同一浏览器）：
    //     主线程 createWritable() 写 1MB 但不 close → 目标文件恒为 0，中断即丢；
    //     Worker 里 OPFS createSyncAccessHandle 写 512KB + flush() 不 close → 已是 512KB，落盘了。
    //   所以下载先落到 OPFS 的 .part 文件（实时落盘、可续写），下完再流式复制到用户选的目录。
    //
    // 两个必须知道的约束：
    //   · createSyncAccessHandle 只在 Worker 里可用，主线程没有这个方法；
    //   · 页面 CSP 可能禁止 blob: Worker，创建失败时抛错，调用方据此降级到原直写通道。

    const DL_RESUME_PREFIX = 'nme.resume.';       // 断点记录的存储前缀
    const DL_LOCAL_DONE_KEY = 'nme.downloadedFiles';   // 本机下载过的文件（fileId → 时间戳）
    const DL_LOCAL_DONE_MAX = 3000;                    // 记录上限，超出按最旧淘汰
    let dlVisibilityController = null;            // 当前下载的 fetch 控制器：切后台时用它主动中止
    /** 断点记录：{ partName, offset, etag, total } —— 存 GM 存储，刷新页面也不丢 */
    function dlResumeLoad(key) {
        try {
            const raw = GM_getValue(DL_RESUME_PREFIX + key, '');
            return raw ? JSON.parse(raw) : null;
        } catch (e) { return null; }
    }

    function dlResumeSave(key, record) {
        try { GM_setValue(DL_RESUME_PREFIX + key, JSON.stringify(record)); } catch (e) { /* 存不了不影响下载 */ }
    }

    function dlResumeClear(key) {
        try { GM_deleteValue(DL_RESUME_PREFIX + key); } catch (e) { /* 同上 */ }
    }

    /**
     * 从 Content-Range 里取总大小：bytes 100-199/1000 → 1000
     */
    function dlTotalFromContentRange(headerValue) {
        const match = /\/\s*(\d+)\s*$/.exec(String(headerValue || ''));
        return match ? Number(match[1]) : 0;
    }

    /**
     * 解析 Content-Range 的起始偏移：bytes 100-199/1000 → 100
     * 服务器给的起点和我们请求的不一致时，必须以服务器为准，否则会拼错文件。
     */
    function dlStartFromContentRange(headerValue) {
        const match = /bytes\s+(\d+)\s*-/i.exec(String(headerValue || ''));
        return match ? Number(match[1]) : -1;
    }

    // ---------- 页面可见性：切后台优雅暂停 ----------
    //
    // 浏览器把后台页面冻结后，fetch 的响应回调无法继续执行，下载会以「网络错误」告终。
    // 与其让它自然断掉报错，不如自己先中止：断点本来就每块都存着，
    // 回到前台再重入一次就是从 offset 接着下，用户看不到失败。

    /** 主动中止当前下载请求（仅用于切后台场景） */
    // 上一次主动中止的原因：'visibility'（切后台）/ 'stall'（网速卡死）
    // 两者都需要 abort 当前请求，但后续处理完全不同：
    //   切后台 → 等页面可见再重试；卡死 → 立刻退避重试（此时页面本来就可见）。
    let dlAbortReason = '';

    function dlAbortCurrentFetch(reason) {
        if (!dlVisibilityController) return;
        dlAbortReason = reason || 'visibility';
        try { dlVisibilityController.abort(); } catch (ignored) { /* 已结束就忽略 */ }
    }

    /** 是否为「我们自己中止」造成的错误，用来把它和真正的网络错误区分开 */
    function dlIsAbortError(err) {
        if (!err) return false;
        if (err.name === 'AbortError') return true;
        return /abort/i.test(String(err.message || ''));
    }

    /** 等到页面重新可见；已经可见则立即返回 */
    function dlWaitVisible() {
        return new Promise(function (resolve) {
            if (!document.hidden) { resolve(true); return; }
            const onVisible = function () {
                if (document.hidden) return;
                document.removeEventListener('visibilitychange', onVisible);
                resolve(true);
            };
            document.addEventListener('visibilitychange', onVisible);
        });
    }

    /**
     * 在前台约束下执行下载动作。
     * fn 必须可安全重入（靠断点从 offset 继续），所以切后台中止后重试不会重复下载。
     */
    async function dlRunWithVisibilityGuard(fn, log) {
        const say = typeof log === 'function' ? log : function () {};
        for (let attempt = 0; attempt < 20; attempt++) {
            if (document.hidden) {
                say('已暂停：浏览器切到后台，回到前台会自动继续', 'warn');
                await dlWaitVisible();
                say('已回到前台，继续下载', 'ok');
            }
            try {
                return await fn();
            } catch (err) {
                // 卡死导致的主动中止：页面本来就可见，不该走「等可见」分支，
                // 直接标记成可重试错误抛给上层，由它退避后重新发起（断点会续上）
                if (dlIsAbortError(err) && dlAbortReason === 'stall') {
                    const stallError = new Error('下载停滞（' + Math.round(DL_STALL_MS / 1000) + ' 秒无进展）');
                    stallError.isStall = true;
                    throw stallError;
                }
                if (!dlIsAbortError(err)) {
                    // 非中止类错误：如果页面此刻不可见，多半是浏览器冻结导致的，
                    // 按「暂停」处理等回前台重试，别把「网络错误」直接甩给用户。
                    if (!document.hidden) throw err;
                    say('下载被浏览器中断（页面在后台），回到前台会自动继续', 'warn');
                    await dlWaitVisible();
                    continue;
                }
                // 被切后台中止：等回到前台再重试，断点会让它接着下
                say('已暂停：浏览器切到后台，回到前台会自动继续', 'warn');
                await dlWaitVisible();
                say('已回到前台，继续下载', 'ok');
            }
        }
        throw new Error('反复切换前后台，下载未完成，请保持页面在前台');
    }

    /** 进度节流：大文件每读一块都改 DOM 会把页面拖卡 */
    function dlThrottledProgress(render) {
        let lastAt = 0;
        return function (progress) {
            const now = Date.now();
            if (now - lastAt < DL_PROGRESS_THROTTLE_MS) return;
            lastAt = now;
            render(progress);
        };
    }

    /**
     * 落一个文件到 <Mod名>/<文件名>：优先 FS 直写（路径可控），否则退回 GM_download 子目录。
     * 返回实际使用的通道，便于日志里说清楚「文件到底去了哪」。
     */
    async function archivePutFile(folder, fileName, url, options) {
        const opts = options || {};
        // 两个通道都先探一次真名：Nexus 的下载地址是 302 接口，直链末段没有真名，
        // 只有跟随重定向后才出现（形如 <标题>-<modId>-<fileId>-<版本>-<时间戳>.zip）。
        // 写盘函数拿到响应后还会再确认一次，这里探测只是让落盘名从一开始就正确。
        if (opts.rootHandle) {
            // 文件系统通道：不再用 HEAD 预探测文件名。
            // 预探测与真正下载是两次请求，可能得到不同的名字（一次兜底名、一次真名），
            // 结果是同一次下载在目录里留下两个文件。这里让名字统一由本次 GET 响应决定。
            const finalName = await dlSaveToRoot(
                opts.rootHandle, folder, fileName, url, opts.onProgress, opts.resumeKey, opts.log
            );
            return { channel: 'fs', fileName: finalName };
        }
        // 浏览器下载通道只能 URL 直传、事后无法改名，所以仍需先探测一次
        const probedName = await dlProbeFileName(url, fileName);
        await gmDownloadTo(url, folder + '/' + probedName, {
            mode: 'start',
            onLateError: opts.onLateError
        });
        return { channel: 'gm', fileName: probedName };
    }

    /** 是否有任何能建目录的通道：File System Access 或 GM_download 子目录 */
    function dlHasArchiveChannel() {
        return !!(dlPickerApi() || dlHasDownloadApi());
    }

    /** 当前脚本管理器名（GM_info.scriptHandler），用于按实现差异决定通道可用性 */
    function dlManagerName() {
        try {
            return (typeof GM_info !== 'undefined' && GM_info && GM_info.scriptHandler) || '';
        } catch (e) { return ''; }
    }

    /** 当前脚本管理器是否提供可用的 GM_download */
    function dlHasDownloadApi() {
        if (typeof GM_download !== 'function') return false;
        // Violentmonkey 的实现是 fetch + blob 再转下载：几百 MB 的 mod 会整包进内存，
        // 这种环境一律不用它，让调用方退回原生 a[download] 或文件系统通道。
        return !/violentmonkey/i.test(dlManagerName());
    }

    /**
     * 目录名清洗。
     * 除常规非法字符外，额外去掉开头的点和结尾的点/空格 —— Windows 不允许以点结尾的目录名，
     * 建目录会直接失败；超长则截断（mod 标题经常很长，整条路径会超系统限制）。
     */
    function sanitizeFolderName(raw, fallback) {
        let name = String(raw == null ? '' : raw)
            .replace(DL_FOLDER_BAD, '_')
            .replace(/\s+/g, ' ')
            .replace(/^[.\s]+|[.\s]+$/g, '');
        if (name.length > DL_FOLDER_MAX) {
            name = name.slice(0, DL_FOLDER_MAX).replace(/[.\s]+$/g, '');
        }
        return name || fallback || 'unknown-mod';
    }

    /** 文件名清洗：只换非法字符，截断时必须保住扩展名，否则文件打不开 */
    function sanitizeFileName(raw, fallback) {
        let name = String(raw == null ? '' : raw).replace(DL_FOLDER_BAD, '_').trim();
        if (name.length > DL_FILE_NAME_MAX) {
            const dot = name.lastIndexOf('.');
            const ext = dot > 0 ? name.slice(dot) : '';
            name = name.slice(0, DL_FILE_NAME_MAX - ext.length) + ext;
        }
        return name || fallback || 'file.zip';
    }

    /** 详情页 mod 标题：站点自己渲染的 h1 最可靠，不必额外打一次接口 */
    function pickModTitleFromDom() {
        const el = document.querySelector('#pagetitle h1') || document.querySelector('#pagetitle > h1');
        return el && el.textContent ? el.textContent.trim() : '';
    }

    /** 从直链里取末段文件名（解码 %20 之类，去掉查询串） */
    function fileNameFromUrl(url) {
        try {
            const parsed = new URL(url);
            const last = parsed.pathname.split('/').filter(Boolean).pop() || '';
            return decodeURIComponent(last);
        } catch (e) {
            return '';
        }
    }

    /**
     * 决定落盘文件名。
     * Nexus 的 file.name 经常没有扩展名（如 "Siris-FreeFin_Azure Drift_a little naughty"），
     * 直接当文件名会存成无后缀文件、双击打不开 —— 所以按「原名 → 直链末段 → mod 名+版本」三级兜底。
     */
    function pickDownloadFileName(file, url, modTitle, apiFileName, fileId) {
        // 优先级：接口给的真实文件名 → 文件标题 → 直链末段 → mod 名+版本兜底
        const fromApi = String(apiFileName || '').trim();
        const declared = String((file && file.name) || '').trim();
        const fromUrl = fileNameFromUrl(url);
        if (fromApi && DL_FILE_EXT.test(fromApi)) return fromApi;
        if (declared && DL_FILE_EXT.test(declared)) return declared;
        if (fromUrl && DL_FILE_EXT.test(fromUrl)) return fromUrl;
        // 兜底用 Nexus 的文件标题，不要用 mod 标题：
        // 同一 mod 下的多个文件用 mod 标题会撞名，且和站点上的实际文件名对不上。
        // 扩展名从直链末段借，借不到按 .zip 处理（Nexus 绝大多数 mod 文件是 zip）。
        const urlExt = (fromUrl.match(/\.([a-z0-9]{1,8})$/i) || [])[1];
        const base = sanitizeFolderName(declared || modTitle, 'file');
        // 兜底名按站点风格拼：<文件名>-<fileId>-<版本点转横>，例如 xxx-716-1-0
        // 站点真名是 <文件名>-<fileId>-<版本>-<时间戳>（如 -716-1-0-1754482857），
        // 我们拿不到时间戳，但保持前缀风格一致；同时 fileId 保证同 mod 同名文件不会撞。
        const versionPart = (file && file.version) ? '-' + String(file.version).replace(/\./g, '-') : '';
        const withId = fileId ? base + '-' + fileId + versionPart : base;
        return withId + '.' + (urlExt || 'zip');
    }

    /**
     * 从当前页面 DOM 取真实文件名。
     *
     * Nexus 文件页把直链放在 data-download-url 上，末段就是站点自己的文件名
     * （<标题>-<modId>-<fileId>-<版本>-<时间戳>.zip）。
     * 这是唯一既不用拼装、也不用等重定向就能拿到的真名来源，优先用它。
     */
    function pickRealFileNameFromDom(fileId) {
        const nodes = document.querySelectorAll('[data-download-url]');
        let firstMatch = '';
        for (let i = 0; i < nodes.length; i++) {
            const url = decodeDlUrl(nodes[i].getAttribute('data-download-url') || '');
            const name = fileNameFromUrl(url);
            if (!name || !DL_FILE_EXT.test(name)) continue;
            if (!firstMatch) firstMatch = name;
            // 同一页可能有多个文件：按 fileId 命中，避免拿到别的文件的真名
            if (fileId && url.indexOf(String(fileId)) >= 0) return name;
        }
        return firstMatch;
    }

    /**
     * 详情页图库原图。
     * 站点把原图放在 li.thumb 的 data-src 上，img.src 是 thumbnails/ 下的缩略图 ——
     * 两者混用等于下回来一堆糊图，所以这里只认 data-src，并显式排掉 /thumbnails/ 路径。
     */
    function collectImagesFromDom() {
        const urls = [];
        const push = function (candidate) {
            const url = String(candidate || '').trim();
            if (!url || /^data:/i.test(url)) return;
            const pathOnly = url.split('?')[0];
            if (!DL_IMG_EXT.test(pathOnly)) return;
            if (/\/thumbnails\//i.test(pathOnly)) return;
            if (urls.indexOf(url) >= 0) return;
            urls.push(url);
        };
        const thumbs = document.querySelectorAll('ul.thumbgallery li.thumb[data-src], .thumbgallery .thumb[data-src]');
        for (let i = 0; i < thumbs.length; i++) push(thumbs[i].getAttribute('data-src'));
        return urls;
    }

    /**
     * 汇总要下载的图片：详情页图库原图 + GraphQL 封面（pictureUrl）。
     * 封面通常与图库第一张相同，push 里已去重；没有图库的 mod 只靠 pictureUrl 也能拿到主图。
     */
    function collectArchiveImages(opts) {
        const limit = Math.max(0, parseInt(CFG.dlImgLimit, 10) || 0);
        const urls = [];
        const push = function (candidate) {
            const url = String(candidate || '').trim();
            if (!url || /^data:/i.test(url)) return;
            if (!DL_IMG_EXT.test(url.split('?')[0])) return;
            if (urls.indexOf(url) >= 0) return;
            urls.push(url);
        };
        if (opts.ctxMode !== 'collection') {
            const dom = collectImagesFromDom();
            for (let i = 0; i < dom.length; i++) push(dom[i]);
        }
        push(opts.pictureUrl);
        return limit > 0 ? urls.slice(0, limit) : urls;
    }

    /**
     * 用 GM_download 把 url 落到 relPath（相对浏览器下载目录，含 / 会自动建子目录）。
     *
     * options.mode 决定语义（两种场景需求相反，不能一刀切）：
     *   'await'（默认）：等到 onload 才算成功 —— 单文件下载用，用户要看得到「下完了」。
     *   'start'        ：发起成功即返回，异步的 onerror 走 onLateError 上报 ——
     *                    合集批量下载用。几百 MB 的 mod 若逐个等完成，批量会慢到不可用；
     *                    浏览器的下载队列自己会排队，我们只需要保证「发起没被拒」。
     */
    function gmDownloadTo(url, relPath, options) {
        const opts = options || {};
        const mode = opts.mode === 'start' ? 'start' : 'await';
        return new Promise(function (resolve, reject) {
            if (!dlHasDownloadApi()) {
                reject(new Error('当前脚本管理器没有 GM_download，无法自动建文件夹'));
                return;
            }
            let settled = false;
            const settle = function (err) {
                if (settled) return;
                settled = true;
                if (err) reject(err); else resolve(true);
            };
            const reportLate = function (reason) {
                if (typeof opts.onLateError === 'function') opts.onLateError(reason);
            };
            try {
                GM_download({
                    url: url,
                    name: relPath,
                    // ScriptCat：'browser' 才是 URL 直传下载；默认 native 会整包读进内存
                    downloadMode: 'browser',
                    // 一旦弹「另存为」，用户选的路径会取代我们给的子目录，等于功能失效
                    saveAs: false,
                    // 同名自动加 (1)，不覆盖已下载的旧版本
                    conflictAction: 'uniquify',
                    onload: function () { settle(null); },
                    onerror: function (err) {
                        const reason = (err && (err.error || err.reason || err.message)) || '未知原因';
                        if (mode === 'start') {
                            reportLate(reason);
                            settle(null);
                            return;
                        }
                        settle(new Error('浏览器拒绝下载：' + reason));
                    },
                    ontimeout: function () {
                        if (mode === 'start') { reportLate('超时'); settle(null); return; }
                        settle(new Error('下载超时'));
                    },
                    onprogress: function (progress) {
                        if (typeof opts.onProgress === 'function') opts.onProgress(progress);
                    }
                });
                // 发起阶段没有抛错就认为已进入浏览器下载队列
                if (mode === 'start') settle(null);
            } catch (e) {
                settle(new Error((e && e.message) || String(e)));
            }
        });
    }

    /**
     * 归档下载主流程：解析直链 → 落 <Mod名>/<文件名> → 串行补图片。
     * opts: { domain, modId, fileId, gameId, fileName, version, modTitle, pictureUrl, ctxMode, log }
     * log(text, kind) 把每一步写进面板日志 —— 失败时用户能立刻看出断在哪一步，而不是「点了没反应」。
     */
    async function archiveDownload(opts) {
        const log = typeof opts.log === 'function' ? opts.log : function () {};
        const modTitle = opts.modTitle || '';
        // 多一层游戏名：<游戏名>/<Mod名>/，同一游戏的 mod 聚在一起
        const folder = archiveFolderPath(opts.gameName, modTitle || ('mod-' + (opts.modId || opts.fileId || 'unknown')));

        const resolved = await resolveWithRetry(opts.domain, opts.modId, opts.fileId, opts.gameId);
        const url = resolved.url;
        // 页面 DOM 里的直链末段就是站点自己的文件名，比任何接口字段与拼装都准
        const domFileName = pickRealFileNameFromDom(opts.fileId);
        const fileName = sanitizeFileName(
            pickDownloadFileName(
                { name: opts.fileName, version: opts.version },
                url,
                modTitle,
                domFileName || resolved.filename,
                opts.fileId
            ),
            'file.zip'
        );
        const relPath = folder + '/' + fileName;

        log('保存到 ' + relPath, 'ok');
        // 进度节流：大文件每块都刷面板会把页面拖卡
        const progress = dlThrottledProgress(function (p) {
            const loaded = Number(p && p.loaded) || 0;
            const total = Number(p && p.total) || 0;
            // 单文件下载：进度交给行内进度条与总进度条显示，状态行不再重复刷同一串数字
            if (typeof opts.onProgress === 'function') {
                opts.onProgress({ loaded: loaded, total: total });
                return;
            }
            // 合集批量：没有行内进度条
            const percent = total ? Math.min(100, Math.round(loaded / total * 100)) : 0;
            const text = '下载中 ' + fmtProgressBar(loaded, total) + ' ' +
                (total ? percent + '% · ' + fmtSize(loaded) + ' / ' + fmtSize(total) : fmtSize(loaded));
            // 优先交给调用方的状态行回调（同一行反复覆盖）；
            // 绝不能走日志：合集下载时每 500ms 写一行，80 行日志区几十秒就被进度冲光，
            // 真正的成功/失败记录全被埋掉。
            if (typeof opts.onProgressText === 'function') {
                opts.onProgressText(text);
                return;
            }
            log(text, 'busy');
        });
        const putOptions = {
            rootHandle: opts.rootHandle,
            // 断点续传按 fileId 记账：同一文件重试能接上，不同文件互不干扰
            resumeKey: opts.fileId ? ('file-' + opts.fileId) : '',
            onProgress: progress,
            log: log,
            onLateError: function (reason) { log('下载中断：' + fileName + ' — ' + reason, 'err'); }
        };
        // 文件系统通道由本页自己发请求，切后台会被冻结 → 用守卫优雅暂停并在回前台自动续；
        // 浏览器下载通道（GM_download）由浏览器进程管理，后台照常下，不需要守卫。
        // 卡死自动重试：每次重试都重新走 archivePutFile，
        // 断点记录还在，所以会从上次落盘的位置接着下，而不是从头来。
        let put = null;
        for (let attempt = 0; ; attempt++) {
            try {
                put = opts.rootHandle
                    ? await dlRunWithVisibilityGuard(function () {
                        return archivePutFile(folder, fileName, url, putOptions);
                    }, log)
                    : await archivePutFile(folder, fileName, url, putOptions);
                break;
            } catch (stallError) {
                const retriable = !!(stallError && stallError.isStall);
                if (!retriable || attempt >= DL_STALL_RETRY_MAX) throw stallError;
                log('下载停滞，正在重试（' + (attempt + 1) + '/' + DL_STALL_RETRY_MAX + '）…', 'warn');
                await sleep(1000 * (attempt + 1));   // 逐步退避，别连发
            }
        }
        // put.fileName 才是真正落盘的名字（重定向后才拿到 CDN 真实文件名）
        const finalRelPath = folder + '/' + put.fileName;
        if (put.channel === 'fs') log('已写入所选目录：' + finalRelPath, 'ok');
        else log('⚠ 没走保存目录（' + (dlRootProblemText(opts.rootReason) || '未授权') +
            '），已退回浏览器下载，这条通道不保证建文件夹', 'warn');

        // 图片只由独立的「下载图片」按钮触发（forceImages）；下载压缩包时不再顺带请求图片
        if (!opts.forceImages) return { folder: folder, file: put.fileName, images: 0 };

        const images = collectArchiveImages(opts);
        if (!images.length) {
            log('该 mod 没有可下载的图片', 'warn');
            return { folder: folder, file: fileName, images: 0 };
        }

        let saved = 0;
        for (let i = 0; i < images.length; i++) {
            const imageUrl = images[i];
            const imageName = sanitizeFileName(
                fileNameFromUrl(imageUrl) || ('image-' + (i + 1) + '.png'),
                'image.png'
            );
            try {
                await archivePutFile(folder, imageName, imageUrl, { rootHandle: opts.rootHandle });
                saved++;
                log('图片 ' + (i + 1) + '/' + images.length + '：' + imageName, 'ok');
            } catch (e) {
                // 单张图失败不该影响已经下好的 mod，记一行日志继续
                log('图片跳过：' + imageName + ' — ' + ((e && e.message) || String(e)), 'err');
            }
            if (i < images.length - 1) await sleep(DL_IMG_GAP_MS);
        }
        return { folder: folder, file: put.fileName, images: saved };
    }

    /** 详情页归档所需的 mod 元信息：目录名、封面、版本（接口失败也不阻塞下载） */
    async function resolveArchiveMeta(ctx) {
        const domTitle = pickModTitleFromDom();
        let mod = null;
        try { mod = await ensureModDetail(ctx); } catch (e) { mod = null; }
        const title = domTitle || (mod && mod.name) || ('mod-' + ctx.modId);
        return {
            modTitle: sanitizeFolderName(title, 'mod-' + ctx.modId),
            // 游戏名优先取面包屑（站点展示名），接口返回兜底
            gameName: pickGameNameFromDom() || (mod && mod.game && mod.game.name) || '',
            pictureUrl: (mod && mod.pictureUrl) || '',
            version: (mod && mod.version) || ''
        };
    }

    /**
     * 下载当前 mod 的全部预览图到 <Mod名>/（独立按钮）。
     * 与「下载压缩包时附带图片」的区别：这条路只下图片，不解析直链、不碰压缩包，
     * 目录不存在时 GM_download 会按 name 里的路径自动建出来。
     */
    async function downloadModImages(ctx, btn) {
        if (!dlHasArchiveChannel()) {
            dlStatus('当前环境既没有 GM_download 也不支持 File System Access，无法自动建文件夹', 'err');
            return;
        }
        const old = btn.textContent;
        btn.disabled = true;
        btn.textContent = '获取中…';
        dlStatus('正在收集该 mod 的图片…', 'busy');
        try {
            const root = await dlEnsureRoot();
            if (!root.handle) {
                dlStatus('⚠ ' + dlRootProblemText(root.reason) + '，将退回浏览器下载（不保证建文件夹）', 'warn');
            }
            const meta = await resolveArchiveMeta(ctx);
            const folder = archiveFolderPath(meta.gameName, meta.modTitle);
            const images = collectArchiveImages({ ctxMode: 'detail', pictureUrl: meta.pictureUrl });
            if (!images.length) {
                dlStatus('该 mod 没有可下载的图片', 'warn');
                return;
            }
            dlStatus('开始下载 ' + images.length + ' 张图片到 ' + folder + '/ …', 'busy');
            let saved = 0;
            for (let i = 0; i < images.length; i++) {
                const imageUrl = images[i];
                const imageName = sanitizeFileName(
                    fileNameFromUrl(imageUrl) || ('image-' + (i + 1) + '.png'),
                    'image.png'
                );
                try {
                    await archivePutFile(folder, imageName, imageUrl, { rootHandle: root.handle });
                    saved++;
                    dlStatus('图片 ' + (i + 1) + '/' + images.length + '：' + imageName, 'ok');
                } catch (e) {
                    dlStatus('图片跳过：' + imageName + ' — ' + ((e && e.message) || String(e)), 'err');
                }
                if (i < images.length - 1) await sleep(DL_IMG_GAP_MS);
            }
            dlStatus('已下载 ' + saved + '/' + images.length + ' 张图片到 ' + folder + '/', 'ok');
        } catch (e) {
            dlStatus((e && e.message) || String(e), 'err');
        } finally {
            btn.disabled = false;
            btn.textContent = old;
        }
    }

    /**
     * 按批切分任务列表。
     * 分批是「别一次把 aria2 队列压垮、并在批次之间能报进度」的手段，
     * 切成什么形状纯算术决定，抽出来单独可测。
     */
    function splitIntoBatches(list, size) {
        const items = Array.isArray(list) ? list : [];
        const perBatch = Number(size) > 0 ? Math.floor(Number(size)) : items.length || 1;
        const batches = [];
        for (let i = 0; i < items.length; i += perBatch) batches.push(items.slice(i, i + perBatch));
        return batches;
    }

    /**
     * 把当前 mod 的图片整批交给 aria2。
     *
     * 为什么单独开这条通道：图片张数多、又不需要浏览器带宽，交给 aria2 比逐个
     * 走浏览器下载通道省事，也不会像「下载图片」那样在画廊里弹一串下载确认。
     *
     * 图源与归档目录完全复用现成的两处：collectArchiveImages 负责认图库、过滤缩略图与
     * 非图片地址；resolveArchiveMeta + archiveFolderPath 给出与压缩包一致的
     * <游戏名>/<Mod名> 目录。这条函数只换「谁来下」，不重写「下什么、放哪」。
     */
    async function dlSendImagesToAria2(ctx, btn) {
        if (!CFG.aria2Url) {
            dlStatus('先在设置里填 aria2 RPC 地址', 'err');
            return;
        }
        const old = btn.textContent;
        btn.disabled = true;
        try {
            const meta = await resolveArchiveMeta(ctx);
            const folderPath = archiveFolderPath(meta.gameName, meta.modTitle || ('mod-' + ctx.modId));
            const allImages = collectArchiveImages({ ctxMode: 'detail', pictureUrl: meta.pictureUrl });
            if (!allImages.length) {
                dlStatus('该 mod 没有可下载的图片', 'warn');
                return;
            }
            // 已经交给过 aria2 的图片跳过：图片直链不带签名，同一个 URL 就是同一张图，
            // 再投一遍只会让 aria2 又认一次「已完整」，白刷一遍状态行
            const images = allImages.filter(function (imageUrl) { return !dlAria2ImageUrls.has(imageUrl); });
            const repeatedImageCount = allImages.length - images.length;
            if (!images.length) {
                dlStatus('这 ' + allImages.length + ' 张图片已经交给过 aria2，未重复发送', 'warn');
                return;
            }

            const sender = dlAria2SenderGet();
            // aria2 的 dir 必须是绝对路径；归档根目录留空就交给 aria2 自己的 --dir
            const base = CFG.aria2BaseDir ? CFG.aria2BaseDir.replace(/\/+$/, '') : '';
            const batches = splitIntoBatches(images, DL_ARIA2_IMAGE_BATCH);
            let sent = 0;

            for (let b = 0; b < batches.length; b++) {
                const batchIndexOffset = b * DL_ARIA2_IMAGE_BATCH;
                const batch = batches[b].map(function (imageUrl, indexInBatch) {
                    const fileName = sanitizeFileName(
                        fileNameFromUrl(imageUrl) || ('image-' + (batchIndexOffset + indexInBatch + 1) + '.png'),
                        'image.png'
                    );
                    const task = { url: imageUrl, filename: fileName };
                    if (base) task.dir = base + '/' + folderPath;
                    return task;
                });
                btn.textContent = '发送 ' + (sent + batch.length) + '/' + images.length + '…';
                const gids = await sender.send(batch);
                sent += gids.length;
                // 发送成功才登记：失败的那批并没真正投出去，下次还得能重投
                batch.forEach(function (task) { dlAria2ImageUrls.add(task.url); });
                dlStatus('已交给 aria2 ' + sent + '/' + images.length + ' 张图片（' + folderPath + '/）', 'ok');
            }

            const skippedImageNote = repeatedImageCount ? '，跳过已投递 ' + repeatedImageCount + ' 张' : '';
            dlStatus('图片已全部交给 aria2：' + sent + ' 张' + skippedImageNote + ' → ' + (base ? base + '/' + folderPath : 'aria2 默认目录') + '/', 'ok');
        } catch (e) {
            dlStatus((e && e.message) || String(e), 'err');
        } finally {
            btn.disabled = false;
            btn.textContent = old;
        }
    }

    /**
     * 归档开关（详情页与合集页共用）。
     * 复选框直接读写 CFG；管理器没有 GM_download 时禁用并给出原因，
     * 避免用户以为「勾了就会建文件夹」结果什么都没发生。
     */
    function bindArchiveToggles(root, ctx) {
        if (!root) return;
        const supported = dlHasArchiveChannel();
        const folderBox = root.querySelector('#nme-dl-folder');

        if (folderBox) {
            folderBox.checked = !!CFG.dlFolder && supported;
            folderBox.disabled = !supported;
            if (folderBox.parentElement) {
                folderBox.parentElement.title = supported
                    ? '下载时自动创建 <Mod名> 文件夹，压缩包与图片都放进去'
                    : '当前脚本管理器没有 GM_download（或脚本未声明 @grant GM_download），无法自动建文件夹';
            }
            folderBox.addEventListener('change', function () {
                CFG.dlFolder = folderBox.checked;
                saveCfg();
            });
        }
        // 独立的「下载图片」按钮：只在详情页绑定（合集页没有单个 mod 的图库 DOM）
        const imageBtn = root.querySelector('#nme-dl-images-btn');
        if (imageBtn) {
            if (!ctx) {
                imageBtn.style.display = 'none';
            } else {
                imageBtn.disabled = !supported;
                imageBtn.addEventListener('click', function () { downloadModImages(ctx, imageBtn); });
            }
        }
        // 图片走 aria2：与「下载图片」并列的第二个通道。
        // 没配 RPC 地址就不显示，与文件行「→ aria2」同一条规矩，免得页面上多出点了没反应的入口
        const imageAria2Btn = root.querySelector('#nme-dl-images-aria2-btn');
        if (imageAria2Btn) {
            if (!ctx || !CFG.aria2Url) {
                imageAria2Btn.style.display = 'none';
            } else {
                imageAria2Btn.addEventListener('click', function () { dlSendImagesToAria2(ctx, imageAria2Btn); });
            }
        }
        // 保存目录按钮：只有浏览器支持 File System Access 时才出现
        const rootBtn = root.querySelector('#nme-dl-root-btn');
        if (rootBtn) {
            if (!dlPickerApi()) {
                rootBtn.style.display = 'none';
            } else {
                rootBtn.addEventListener('click', async function () {
                    const handle = await chooseArchiveRoot();
                    if (handle) await refreshRootButtonLabel(rootBtn);
                });
                refreshRootButtonLabel(rootBtn);
            }
        }
    }

    // 归档自测用的固定图片：Nexus 静态 CDN，无需登录（实测 HTTP 200，211KB）
    const DL_SELFTEST_IMAGE = 'https://staticdelivery.nexusmods.com/mods/5577/images/868/868-1760599327-512078410.png';
    const DL_SELFTEST_FOLDER = 'NME自测';

    /**
     * 归档自测：把一张图下载到 <下载目录>/NME自测/self-test.png。
     *
     * 为什么需要这个入口：
     *   子目录能不能建出来不只取决于脚本 —— Chrome 若勾了「下载前询问每个文件的保存位置」，
     *   saveAs:false 会被该设置覆盖，用户选的路径会取代我们给的子目录；
     *   管理器版本差异也可能丢掉 downloadMode 字段（退回 native 的整包进内存）。
     *   与其下完几百 MB 才发现没建目录，不如先花 5 秒验证一次。
     */
    async function runArchiveSelfTest() {
        if (!dlHasArchiveChannel()) {
            showToast('自测失败', '当前环境既没有 GM_download 也不支持 File System Access，无法自动建文件夹', 'err');
            return;
        }
        const relPath = DL_SELFTEST_FOLDER + '/self-test.png';
        const root = await dlEnsureRoot();
        const usableRoot = root.handle;
        if (dlPickerApi() && !usableRoot) {
            showToast('请先选择保存目录',
                '你的浏览器支持文件系统通道，但还没选目录。先点面板上的「选择保存目录」——' +
                '只有这条通道能保证自动建文件夹，GM_download 通道建不建子目录取决于脚本管理器。', 'warn');
            return;
        }
        showToast('归档自测', '正在下载到 ' + relPath + ' …', 'busy');
        archivePutFile(DL_SELFTEST_FOLDER, 'self-test.png', DL_SELFTEST_IMAGE, { rootHandle: root.handle })
            .then(function (put) {
                const viaFs = put.channel === 'fs';
                showToast('自测成功（' + (viaFs ? '文件系统通道' : 'GM_download 通道') + '）',
                    '请确认' + (viaFs ? '所选保存目录' : '浏览器下载目录') + '下出现「' + relPath + '」。' +
                    (viaFs ? '' : '若文件落在根目录、名字里带下划线，说明管理器没把子目录传给浏览器 —— 请点「选择保存目录」改用文件系统通道。'),
                    'ok');
            })
            .catch(function (e) {
                showToast('自测失败', (e && e.message) || String(e), 'err');
            });
    }

    /** 保存目录按钮的文案：未选 / 已选可用 / 已选但授权过期 */
    async function refreshRootButtonLabel(btn) {
        if (!btn) return;
        let handle = null;
        try { handle = await dlLoadRootHandle(); } catch (e) { handle = null; }
        if (!handle) {
            btn.textContent = '① 选择保存目录（建文件夹必选）';
            btn.title = '选一次目录，之后下载自动在该目录下建 <Mod名> 文件夹。' +
                '不选则退回浏览器下载目录，那条通道是否建子目录取决于脚本管理器，不保证';
            return;
        }
        const granted = await dlPermissionGranted(handle);
        btn.textContent = granted ? ('保存到：' + handle.name) : ('重新授权：' + handle.name);
        btn.title = granted
            ? '下载会存到「' + handle.name + '/<Mod名>/」，点一下可更换目录'
            : '浏览器重启后目录授权会过期，点一下重新授权';
    }

    // ---------- 模组详情页：文件列表 + 一键下载 ----------

    // 两个页面共用的面板控件：详情页与合集页都要这套，抽常量避免两处各写一遍
    const DL_FOLDER_TOGGLE_HTML =
        '<label class="nme-dl-opt"><input id="nme-dl-folder" type="checkbox"> 按 mod 建文件夹</label>';
    const DL_ROOT_BUTTON_HTML =
        '<button id="nme-dl-root-btn" class="nme-dl-btn" type="button">选择保存目录</button>';

    // 预览用：强制指定一个角色，仅本机生效，用来查看不同身份的徽章配色
    let dlRolePreview = '';

    /**
     * 当前登录用户的身份文案（用户菜单里的 Member / Premium Member / Supporter …）。
     * 预览模式下返回被强行指定的值。
     */
    function pickViewerRole() {
        if (dlRolePreview) return dlRolePreview;
        const node = document.querySelector('.user-profile-menu-role');
        return node ? (node.textContent || '').trim() : '';
    }

    /**
     * 把身份文案归到四个配色档。
     * 用「包含」而不是全等：站点文案可能是 Member / Premium Member / Supporter 等变体。
     */
    function roleBadgeKind(roleText) {
        const text = String(roleText || '').toLowerCase();
        if (text.indexOf('premium') >= 0) return 'premium';
        if (text.indexOf('supporter') >= 0) return 'supporter';
        if (text.indexOf('author') >= 0) return 'author';
        return 'member';
    }

    /**
     * 当前登录用户名。
     * 取自导航栏用户菜单的 .user-profile-menu-username（任意页面都存在）；
     * 该节点同时带 title 属性，优先用它，避免文本被截断或加装饰。
     * 取不到返回空串，调用方据此隐藏徽章，不留空壳。
     */
    function pickViewerName() {
        const node = document.querySelector('.user-profile-menu-username');
        if (!node) return '';
        const title = (node.getAttribute('title') || '').trim();
        const text = (node.textContent || '').trim();
        return title || text;
    }

    /**
     * 标题区徽章的统一渲染。
     * 浮动坞标题（#nme-fab-title）与面板 head（.nme-dl-head）共用这一处，
     * 否则两处各写一套，改了一边另一边不生效。
     */
    function renderPanelBadges(badges) {
        const list = (badges || []).filter(function (b) { return b && b.text; });
        if (!list.length) return '';
        return list.map(function (badge) {
            const kind = badge.kind || 'mod';
            const full = badge.title || badge.text;
            const roleClass = badge.role ? ' nme-role-' + badge.role : '';
            return '<span' + (badge.id ? ' id="' + badge.id + '"' : '') +
                ' class="nme-dl-badge nme-dl-badge-' + kind + roleClass + '" title="' +
                escapeHtml(full) + '">' + escapeHtml(badge.text) + '</span>';
        }).join('');
    }

    /** 重新渲染已挂载的徽章（预览角色后立即生效，不用刷新页面） */
    function refreshPanelBadges() {
        const fabTitle = document.getElementById('nme-fab-title');
        if (fabTitle) fabTitle.innerHTML = renderPanelBadges(panelBadgesFromPage('N网 下载'));
        // 详情页面板的 head；合集页的 head 里有动态 id（合集名），跳过错开
        const heads = document.querySelectorAll('#nme-dl-bar .nme-dl-head');
        for (let i = 0; i < heads.length; i++) {
            if (heads[i].querySelector('#nme-dl-sub')) continue;
            heads[i].innerHTML = renderPanelBadges(panelBadgesFromPage('N网 下载'));
        }
    }

    /** 徽章默认数据源：mod 名（取页面标题）+ 当前登录用户名（带身份配色） */
    function panelBadgesFromPage(fallbackModName) {
        const userName = pickViewerName();
        return [
            { text: pickModTitleFromDom() || fallbackModName || '', kind: 'mod' },
            {
                text: userName,
                kind: 'user',
                role: roleBadgeKind(pickViewerRole())
            }
        ];
    }

    /**
     * 下载面板外壳：统一 title / 副标题 / 按钮区 / 状态行 的拼装。
     * 详情页与合集页只有「按钮清单、内容区、标题」不同，结构与容器都一致，
     * 抽出来避免两处各维护一套相同骨架（改样式或加通用控件时会漏改其中一边）。
     *
     * opts: { title, subtitle, subtitleId, actions: [], withTotal, body: [] }
     */
    function buildDownloadPanel(opts) {
        const lines = ['<div class="nme-dl-head">'];
        // 优先用徽章（mod 名 / 用户名）；没有徽章数据时退回原标题+副标题
        const badges = (opts.badges || []).filter(function (b) { return b && b.text; });
        if (badges.length) {
            lines.push('  ' + renderPanelBadges(badges));
        } else {
            lines.push('  <span class="nme-dl-title">' + opts.title + '</span>');
            lines.push(opts.subtitleId
                ? '  <span id="' + opts.subtitleId + '" class="nme-dl-sub">' + opts.subtitle + '</span>'
                : '  <span class="nme-dl-sub">' + opts.subtitle + '</span>');
        }
        lines.push('</div>');
        lines.push('<div class="nme-dl-actions">');
        (opts.actions || []).forEach(function (actionHtml) { lines.push('  ' + actionHtml); });
        if (opts.withTotal) {
            lines.push(
                '  <div id="nme-dl-total" class="nme-dl-total" hidden>',
                '    <div class="nme-dl-total-track"><div class="nme-dl-total-bar"></div></div>',
                '    <div id="nme-dl-total-text" class="nme-dl-total-text"></div>',
                '  </div>'
            );
        }
        lines.push('  <span id="nme-dl-status" class="nme-ai-status"></span>');
        lines.push('</div>');
        (opts.body || []).forEach(function (bodyHtml) { lines.push(bodyHtml); });
        const bar = el('div', { id: 'nme-dl-bar' });
        bar.innerHTML = lines.join('');
        return bar;
    }

    function mountDetailDownload(ctx) {
        if (!ctx || ctx.mode !== 'detail' || $('#nme-dl-bar')) return;
        const sec = fabSection(FAB_SEC_DL);
        if (!sec) return;

        const bar = buildDownloadPanel({
            badges: panelBadgesFromPage('mod #' + ctx.modId),
            actions: [
                '<button id="nme-dl-refresh" class="nme-dl-btn" type="button">刷新文件列表</button>',
                DL_FOLDER_TOGGLE_HTML,
                '<button id="nme-dl-images-btn" class="nme-dl-btn" type="button">下载图片</button>',
                // 与「下载图片」并列：默认隐藏，bindArchiveToggles 只在配好 aria2 后放出来
                '<button id="nme-dl-images-aria2-btn" class="nme-dl-btn" type="button" title="把当前 mod 的图片整批交给 aria2 下载">图片 → aria2</button>',
                DL_ROOT_BUTTON_HTML
            ],
            withTotal: true,
            body: [
                '<div id="nme-dl-list" class="nme-dl-list"><div class="nme-dl-empty">正在读取文件列表…</div></div>'
            ]
        });

        sec.appendChild(bar);

        const refresh = bar.querySelector('#nme-dl-refresh');
        if (refresh) refresh.addEventListener('click', function () { loadDetailFiles(ctx); });
        const list = bar.querySelector('#nme-dl-list');
        if (list) {
            list.addEventListener('click', function (e) {
                // 两个入口共用同一份文件数据，只是通道不同
                const goBtn = e.target.closest('.nme-dl-go');
                const ariaBtn = e.target.closest('.nme-dl-aria2');
                const btn = goBtn || ariaBtn;
                if (!btn) return;
                const idx = parseInt(btn.getAttribute('data-idx'), 10);
                const f = state.dlFiles[idx];
                if (!f) return;
                if (ariaBtn) dlSendToAria2(ctx, f, ariaBtn);
                else runSingleDownload(ctx, f, btn);
            });
        }
        bindArchiveToggles(bar, ctx);
        loadDetailFiles(ctx);
    }

    async function loadDetailFiles(ctx) {
        const list = $('#nme-dl-list');
        if (!list) return;
        list.innerHTML = '<div class="nme-dl-empty">正在读取文件列表…</div>';
        dlStatus('', '');
        try {
            const mod = await ensureModDetail(ctx);
            const gameId = mod.game && mod.game.id;
            if (!gameId) throw new Error('未取到 gameId');
            const d = await gqlRequest(Q_MOD_FILES, { modId: ctx.modId, gameId: gameId }, 'ModFiles');
            const files = (d && d.modFiles) || [];
            state.dlFiles = files;
            state.dlGameId = gameId;
            renderDetailFiles(files);
            // 行刚画好：把 aria2 上还在跑的任务认领回来接着显示进度。
            // 刷新页面后订阅（定时器）已随页面消失，但服务端的下载还在继续。
            // 不 await：认领失败/连不上都不该挡住文件列表显示（函数内部自己吞掉异常）
            dlClaimAria2ActiveTasks(ctx, files);
            // 再说一遍已经下完的：如果关页面的这段时间里正好下完，任务已经离开活动列表，
            // 上面那条认领不到，这里按最近一批已结束任务补记成已下载（同样不 await）
            dlClaimAria2FinishedTasks(ctx, files);
        } catch (e) {
            list.innerHTML = '<div class="nme-dl-empty nme-dl-err">' + escapeHtml((e && e.message) || String(e)) + '</div>';
        }
    }

    // ---------- 下载进度显示 ----------
    //
    // 进度只有一个状态行时，并发下载会互相覆盖（谁最后回调就显示谁），
    // 所以每个文件行自带一条进度，行内各自独立；状态行只留摘要。

    const DL_PROGRESS_BAR_WIDTH = 10;   // 文本进度条的格数

    const DL_SPEED_WINDOW_MS = 5000;   // 速度按最近 5 秒的滑动窗口估算（太短会跳，太长反应慢）

    // 连续 30 秒没有任何推进 → 判定卡死。
    // 不能定太小：read() 按服务器分块返回，慢速网络下读完一个大块可能要几十秒，
    // 这期间磁盘也不会增长，阈值太小会误杀正常下载。
    const DL_STALL_MS = 30 * 1000;
    const DL_STALL_CHECK_MS = 3000;       // 每 3 秒检查一次（不必更密，省开销）
    const DL_STALL_RETRY_MAX = 3;         // 自动重试上限，超过转手动

    // 进行中的下载：fileId → { loaded, total }。用于汇总成一条总进度，
    // 而不是让多个下载抢状态行那一个位置。
    // 注意常量必须写在 dlTotalMeter 之前：下面这行是模块级立即执行，
    // createSpeedMeter() 内部要读 DL_SPEED_WINDOW_MS，落在后面就是 TDZ 报错，
    // 整个脚本会一行都不跑。
    const dlActiveDownloads = new Map();
    const dlTotalMeter = createSpeedMeter();   // 总下载速度：按汇总后的累计字节采样
    let dlLastTotalLoaded = -1;

    /** 按百分比取颜色：0% 红 → 50% 橙黄 → 100% 绿 */
    function progressHue(percent) {
        const ratio = Math.max(0, Math.min(100, Number(percent) || 0)) / 100;
        const hue = Math.round(ratio * 120);            // 0° 红 → 120° 绿
        return 'hsl(' + hue + ', 78%, 52%)';
    }

    /** 单文件进度条着色（渐变，按百分比变色） */
    function paintProgressBar(bar, percent) {
        if (!bar) return;
        const color = progressHue(percent);
        bar.style.width = Math.max(0, Math.min(100, percent)) + '%';
        bar.style.background = 'linear-gradient(90deg, ' +
            progressHue(Math.max(0, percent - 18)) + ', ' + color + ')';
    }

    /** 刷新面板顶部的总进度条；没有进行中的下载就收起 */
    function refreshTotalProgress() {
        const wrap = document.getElementById('nme-dl-total');
        if (!wrap) return;
        let loaded = 0;
        let total = 0;
        let active = 0;
        // 按来源分开计数：同一屏里可能浏览器在下一个、aria2 在下一批，
        // 只说「2 个文件」看不出谁是谁，慢的时候没法判断该盯哪边
        let browserCount = 0;
        let aria2Count = 0;
        dlActiveDownloads.forEach(function (item) {
            active++;
            loaded += Number(item.loaded) || 0;
            total += Number(item.total) || 0;
            if (item.source === 'aria2') aria2Count++;
            else browserCount++;
        });
        // 只要有下载在进行就显示总进度；不再按「并发数 ≥2」隐藏
        if (!active) {
            wrap.hidden = true;
            dlLastTotalLoaded = -1;   // 全部结束后重置，下次重新开始采样
            return;
        }
        wrap.hidden = false;

        // 总速度：只在汇总字节真的推进时采样。
        // 多文件并发时 refreshTotalProgress 会被高频调用，
        // 若每次都 push，同一时刻的重复样本会把窗口增量摊薄、速度被算小。
        let totalSpeed = 0;
        if (loaded !== dlLastTotalLoaded) {
            dlLastTotalLoaded = loaded;
            totalSpeed = dlTotalMeter.push(loaded);
        }

        const percent = total ? Math.min(100, Math.round(loaded / total * 100)) : 0;
        paintProgressBar(wrap.querySelector('.nme-dl-total-bar'), percent);
        const text = document.getElementById('nme-dl-total-text');
        if (text) {
            const speedText = fmtSpeed(totalSpeed);
            // 来源标注：两种都有才拆开写，只有一种就只写那一个，理论上的「都没有」不写括号
            let sourceText = '';
            if (browserCount && aria2Count) sourceText = browserCount + ' 浏览器 · ' + aria2Count + ' aria2';
            else if (aria2Count) sourceText = 'aria2';
            else if (browserCount) sourceText = '浏览器';
            text.textContent = '总进度 ' + active + ' 个文件' + (sourceText ? '（' + sourceText + '）' : '') + ' · ' +
                (total ? percent + '% · ' + fmtSize(loaded) + ' / ' + fmtSize(total) : fmtSize(loaded)) +
                (speedText ? ' · ' + speedText : '');
        }
    }

    /**
     * 登记/更新某个下载的进度，并刷新总进度条。
     *
     * source 可空：'browser' | 'aria2'，默认按浏览器算，这样已有的调用点不改也能跑。
     * 来源只用于顶部那行摘要的「几个浏览器 · 几个 aria2」，不参与进度计算。
     */
    function trackDownloadProgress(fileId, loaded, total, source) {
        if (fileId == null) return;
        dlActiveDownloads.set(String(fileId), {
            loaded: loaded,
            total: total,
            source: source === 'aria2' ? 'aria2' : 'browser'
        });
        refreshTotalProgress();
    }

    /** 下载结束（成功或失败）后移除，避免总进度一直挂着 */
    function untrackDownloadProgress(fileId) {
        if (fileId == null) return;
        dlActiveDownloads.delete(String(fileId));
        refreshTotalProgress();
    }

    /** 文本进度条：[██████░░░░] */
    function fmtProgressBar(loaded, total, width) {
        const cells = width || DL_PROGRESS_BAR_WIDTH;
        const totalBytes = Number(total) || 0;
        if (!totalBytes) return '';
        const ratio = Math.max(0, Math.min(1, (Number(loaded) || 0) / totalBytes));
        const filled = Math.round(ratio * cells);
        return '[' + '█'.repeat(filled) + '░'.repeat(cells - filled) + ']';
    }

    /**
     * 是否已经卡死。
     * 判据只看「距上次有字节推进过了多久」，不看速度快慢——
     * 慢速网络下 15KB/s 也一直在推进，不能被误判成卡死。
     */
    function isStalled(lastAdvanceAt, now) {
        if (!lastAdvanceAt) return false;
        return (now - lastAdvanceAt) >= DL_STALL_MS;
    }

    /**
     * 下载速度估算器。
     * 只保留窗口内的 (时间, 累计字节) 采样，速度 = 窗口内增量 / 时间差，
     * 比「上一块 ÷ 上一块耗时」稳得多——后者在慢速网络下抖动极大。
     */
    function createSpeedMeter(windowMs) {
        const windowSize = windowMs || DL_SPEED_WINDOW_MS;
        const samples = [];
        return {
            /** 记录一次进度，返回当前速度（字节/秒）；样本不足两个时返回 0 */
            push: function (loaded, now) {
                const at = now == null ? Date.now() : now;
                samples.push({ at: at, loaded: Number(loaded) || 0 });
                while (samples.length > 2 && at - samples[0].at > windowSize) samples.shift();
                if (samples.length < 2) return 0;
                const first = samples[0];
                const last = samples[samples.length - 1];
                const elapsed = last.at - first.at;
                if (elapsed <= 0) return 0;
                const bytes = last.loaded - first.loaded;
                return bytes > 0 ? (bytes * 1000) / elapsed : 0;
            }
        };
    }

    /** 速度格式化成可读文本；0 或无效值返回空串，调用方据此决定要不要显示 */
    function fmtSpeed(bytesPerSecond) {
        const speed = Number(bytesPerSecond) || 0;
        if (speed <= 0) return '';
        if (speed < 1024) return '<1 KB/s';
        const kb = speed / 1024;
        return (kb < 100 ? kb.toFixed(1) : Math.round(kb)) + ' KB/s';
    }

    /**
     * 拿到（或创建）某个文件行自己的进度条 UI。
     * 每个行独立，天然互不干扰，多个下载同时进行也不会抢同一个位置。
     */
    function rowProgressUi(row) {
        if (!row) return null;
        let wrap = row.querySelector('.nme-dl-prog-wrap');
        if (!wrap) {
            const main = row.querySelector('.nme-dl-main');
            if (!main) return null;
            wrap = document.createElement('div');
            wrap.className = 'nme-dl-prog-wrap';
            wrap.style.display = 'none';
            wrap.innerHTML = '<div class="nme-dl-prog"><div class="nme-dl-prog-bar"></div></div>' +
                '<div class="nme-dl-prog-text"></div>';
            main.appendChild(wrap);
        }
        const bar = wrap.querySelector('.nme-dl-prog-bar');
        const text = wrap.querySelector('.nme-dl-prog-text');
        const meter = createSpeedMeter();
        return {
            start: function () {
                wrap.style.display = '';
                bar.style.width = '0%';
                text.textContent = '准备中…';
            },
            update: function (p) {
                const loaded = Number(p && p.loaded) || 0;
                const total = Number(p && p.total) || 0;
                const percent = total ? Math.min(100, Math.round(loaded / total * 100)) : 0;
                const speedText = fmtSpeed(meter.push(loaded));
                paintProgressBar(bar, percent);   // 颜色随百分比渐变：红 → 橙 → 绿
                text.textContent = fmtSize(loaded) +
                    (total ? ' / ' + fmtSize(total) + ' · ' + percent + '%' : '') +
                    (speedText ? ' · ' + speedText : '');
            },
            finish: function () { wrap.style.display = 'none'; }
        };
    }

    /** 读取本机下载过的文件记录：{ fileId: 时间戳 } */
    function dlLocalDoneLoad() {
        try {
            const raw = GM_getValue(DL_LOCAL_DONE_KEY, '');
            const map = raw ? JSON.parse(raw) : {};
            return (map && typeof map === 'object') ? map : {};
        } catch (e) { return {}; }
    }

    /**
     * 记一笔「这个文件本机下载过」。
     * 页面上的 Downloaded 状态只在文件页有；本机记录则任意页面都能用，
     * 所以两者合并后，描述页也能标出下载过的文件。
     */
    function dlLocalDoneMark(fileId) {
        if (fileId == null || fileId === '') return;
        try {
            const map = dlLocalDoneLoad();
            map[String(fileId)] = Date.now();
            const ids = Object.keys(map);
            if (ids.length > DL_LOCAL_DONE_MAX) {
                ids.sort(function (a, b) { return (map[a] || 0) - (map[b] || 0); });
                ids.slice(0, ids.length - DL_LOCAL_DONE_MAX).forEach(function (id) { delete map[id]; });
            }
            GM_setValue(DL_LOCAL_DONE_KEY, JSON.stringify(map));
        } catch (e) { /* 存不了不影响下载 */ }
    }

    /** 文件名归一：折叠空白 + 转小写，用于「页面上的文件名」与接口返回的文件名对号 */
    function normalizeFileName(raw) {
        return String(raw || '').replace(/\s+/g, ' ').trim().toLowerCase();
    }

    /**
     * 读取页面文件行里的「已下载」状态。
     *
     * Nexus 对登录账号会渲染两个已下载信号：
     *   ① <li class="stat-downloaded">（统计区里带 Downloaded 日期）
     *   ② <i class="material-icons" title="You downloaded this mod file on ...">cloud_download</i>
     * 两个都认，任何一个存在即算下载过，避免单点改版失效。
     *
     * 文件行里没有 fileId（只有文件名 <p> 与统计区），所以用文件名做匹配键；
     * 若外层将来出现 data-file-id，也一并收下，fileId 命中优先。
     */
    function collectDownloadedFilesFromPage() {
        const byFileId = {};
        const byName = {};

        // 主路径：N 网新版文件行是 <dt class="file-expander-header" data-id="<fileId>">，
        // data-id 与 GraphQL 的 fileId 是同一套 ID（实测 modId=22：页面 41/1555 对应接口 41/1555）。
        // 用它可以精确区分「同一 mod 内同名的不同版本文件」，按文件名匹配会把它们混为一谈。
        const headers = document.querySelectorAll('dt.file-expander-header[data-id]');
        let hasRowStructure = false;
        for (let i = 0; i < headers.length; i++) {
            const row = headers[i];
            const id = row.getAttribute('data-id');
            if (!id) continue;
            hasRowStructure = true;
            const marked = row.querySelector('li.stat-downloaded') ||
                row.querySelector('i.material-icons[title*="downloaded"]') ||
                row.querySelector('i.material-icons[title*="下载"]');
            if (marked) byFileId[String(id)] = true;
        }

        // 只要页面出现带 data-id 的文件行，就完全以 fileId 为准，不再按文件名兜底，
        // 否则同名文件（如 v1.0.0 与 v1.1 都叫同一个名字）会被误标。
        if (hasRowStructure) return { byFileId: byFileId, byName: byName };

        // 旧结构兜底：页面没有 data-id 文件行时，退回文件名匹配
        const markers = [];
        const pushMarker = function (node) { if (node && markers.indexOf(node) < 0) markers.push(node); };
        const downloadedStats = document.querySelectorAll('li.stat-downloaded');
        for (let i = 0; i < downloadedStats.length; i++) pushMarker(downloadedStats[i]);
        const downloadedIcons = document.querySelectorAll('i.material-icons[title*="downloaded"], i.material-icons[title*="下载"]');
        for (let i = 0; i < downloadedIcons.length; i++) pushMarker(downloadedIcons[i]);

        markers.forEach(function (marker) {
            let row = marker.parentElement;
            for (let depth = 0; depth < 10 && row; depth++) {
                if (row.querySelector && row.querySelector('p') && row.querySelector('.file-download-stats')) break;
                row = row.parentElement;
            }
            if (!row || !row.querySelector) return;
            const idHost = row.closest('[data-file-id]');
            if (idHost) {
                const id = idHost.getAttribute('data-file-id');
                if (id) byFileId[String(id)] = true;
            }
            const nameEl = row.querySelector('p');
            const name = nameEl ? nameEl.textContent : '';
            if (normalizeFileName(name)) byName[normalizeFileName(name)] = true;
        });
        return { byFileId: byFileId, byName: byName };
    }

    /**
     * 判断某个文件是否在「页面已下载集合」里。
     * fileId 命中优先；页面文件行没有 fileId 时退回文件名比对。
     */
    function isFileDownloaded(downloaded, file) {
        if (!downloaded || !file) return false;
        if (file.fileId != null && downloaded.byFileId[String(file.fileId)]) return true;
        const key = normalizeFileName(file.name || '');
        return !!key && downloaded.byName[key] === true;
    }

    /** 下载成功后立刻在面板该行打「已下载」，不必等页面刷新才有状态 */
    function markPanelRowDownloaded(btn) {
        const row = (btn && typeof btn.closest === 'function') ? btn.closest('.nme-dl-row') : null;
        if (!row) return;
        const nameEl = row.querySelector('.nme-dl-name');
        if (!nameEl || nameEl.querySelector('.nme-dl-done')) return;
        const badge = el('span', { className: 'nme-dl-done' });
        badge.textContent = '已下载';
        nameEl.appendChild(badge);
    }

    /**
     * 记下当前 mod 的「我下载过没」（来自 GraphQL viewerDownloaded）。
     * 文件级的个人下载状态 API 不提供，只有文件页 DOM 有；
     * mod 级状态则任何页面都能查，用来在没有文件级信息时给一句总体提示。
     */
    function rememberViewerDownloaded(mod) {
        if (!mod) return;
        state.dlViewerDownloaded = (mod.viewerDownloaded === true);
    }

    /**
     * 生成单个文件行的 HTML（纯函数，无 DOM 依赖，可单测）。
     * 详情页与合集页的文件行结构一致，抽出来便于复用与测试。
     */
    function buildFileRowHtml(file, index, downloaded, opts) {
        const tag = file.category
            ? '<span class="nme-dl-tag">' + escapeHtml(file.category) + '</span>'
            : '';
        const doneTag = isFileDownloaded(downloaded, file)
            ? '<span class="nme-dl-done">已下载</span>'
            : '';
        const meta = [
            file.version ? '版本 ' + file.version : '',
            file.sizeInBytes ? fmtSize(file.sizeInBytes) : '',
            file.totalDownloads != null ? '下载 ' + fmtNum(file.totalDownloads) : ''
        ].filter(Boolean).join(' · ');
        return '<div class="nme-dl-row">' +
            '<div class="nme-dl-main">' +
            '<div class="nme-dl-name">' + escapeHtml(file.name || ('文件 #' + file.fileId)) + tag + doneTag + '</div>' +
            '<div class="nme-dl-meta">' + escapeHtml(meta) + '</div>' +
            '</div>' +
            '<div class="nme-dl-row-btns">' +
            '<button class="nme-dl-btn nme-dl-go" type="button" data-idx="' + index + '">一键下载</button>' +
            // 只有配了 aria2 地址才出现这个按钮：没配的人看不到多余入口
            (opts && opts.showAria2
                ? '<button class="nme-dl-btn nme-dl-aria2" type="button" data-idx="' + index + '" title="交给 aria2 下载，不占浏览器带宽">→ aria2</button>'
                : '') +
            '</div>' +
            '</div>';
    }

    function renderDetailFiles(files) {
        const list = $('#nme-dl-list');
        if (!list) return;
        if (!files.length) {
            list.innerHTML = '<div class="nme-dl-empty">该模组还没有公开文件。</div>';
            return;
        }
        // 已下载状态 = 页面信号（仅文件页有）+ 本机记录（任意页面可用）
        const downloaded = collectDownloadedFilesFromPage();
        const localDone = dlLocalDoneLoad();
        Object.keys(localDone).forEach(function (id) {
            if (!downloaded.byFileId[id]) downloaded.byFileId[id] = true;
        });
        const isDownloaded = function (file) { return isFileDownloaded(downloaded, file); };
        // 文件级标记全空、但 mod 级显示下载过：说明是在别处（官网/Vortex/旧记录）下过的，
        // 这时给一句总体提示，避免用户以为「页面说有下载、面板却啥都不标」。
        // 注意要拼进 innerHTML 前缀，写在赋值之后再 append 会被整体覆盖。
        const anyFileDone = files.some(function (f) { return isDownloaded(f); });
        const modLevelHint = (!anyFileDone && state.dlViewerDownloaded)
            ? '<div class="nme-dl-meta">你下载过这个 mod（具体是哪个文件，接口查不到）</div>'
            : '';
        list.innerHTML = modLevelHint + files.map(function (f, i) {
            return buildFileRowHtml(f, i, downloaded, { showAria2: !!CFG.aria2Url });
        }).join('');
    }

    async function runSingleDownload(ctx, file, btn) {
        if (dlTooSoon(file.fileId)) {
            dlStatus('刚刚已触发过该文件，请 30 秒后再试', 'warn');
            return;
        }
        const old = btn.textContent;
        let failed = false;
        btn.disabled = true;
        btn.textContent = '获取中…';
        // 每个文件行自带一条进度：并发下载时各更新各的，不会互相覆盖
        const rowUi = rowProgressUi(btn && typeof btn.closest === 'function' ? btn.closest('.nme-dl-row') : null);
        dlStatus('正在获取「' + (file.name || file.fileId) + '」的下载地址…', 'busy');
        try {
            // 归档模式：<游戏名>/<Mod名>/，压缩包与预览图都进去
            if (CFG.dlFolder && dlHasArchiveChannel()) {
                // 第一件事就是确认目录授权：用户激活窗口只有几秒，先等网络请求会把它耗掉
                const root = await dlEnsureRoot();
                if (!root.handle) {
                    dlStatus('⚠ ' + dlRootProblemText(root.reason) + '，将退回浏览器下载（不保证建文件夹）', 'warn');
                }
                const meta = await resolveArchiveMeta(ctx);
                const target = archiveFolderPath(meta.gameName, meta.modTitle);
                dlStatus('正在下载到 ' + target + '/ …', 'busy');
                if (rowUi) rowUi.start();
                btn.textContent = '下载中…';
                trackDownloadProgress(file.fileId, 0, 0);
                const result = await archiveDownload({
                    domain: ctx.domain,
                    modId: ctx.modId,
                    fileId: file.fileId,
                    gameId: state.dlGameId,
                    fileName: file.name,
                    version: file.version || meta.version,
                    modTitle: meta.modTitle,
                    gameName: meta.gameName,
                    pictureUrl: meta.pictureUrl,
                    ctxMode: 'detail',
                    rootHandle: root.handle,
                    rootReason: root.reason,
                    onProgress: function (p) {
                        if (rowUi) rowUi.update(p);
                        trackDownloadProgress(file.fileId, p.loaded, p.total);
                    },
                    log: function (text, kind) { dlStatus(text, kind); }
                });
                if (rowUi) rowUi.finish();
                untrackDownloadProgress(file.fileId);
                markDl(file.fileId);
                markPanelRowDownloaded(btn);
                dlStatus('已加入下载：' + result.folder + '/' + result.file +
                    (result.images ? '（另 ' + result.images + ' 张图片）' : ''), 'ok');
                return;
            }
            // 未启用归档 / 管理器不支持 GM_download：保持 1.3.3 的单文件下载行为
            const resolved = await resolveWithRetry(ctx.domain, ctx.modId, file.fileId, state.dlGameId);
            triggerDownload(resolved.url, file.name);
            markDl(file.fileId);
            markPanelRowDownloaded(btn);
            dlStatus('已开始下载：' + (file.name || file.fileId), 'ok');
        } catch (e) {
            if (rowUi) rowUi.finish();
            untrackDownloadProgress(file.fileId);
            dlStatus((e && e.message) || String(e), 'err');
            failed = true;
        } finally {
            btn.disabled = false;
            // 失败后按钮直接变成「重试」，一眼看出还能再试一次（断点还在，会接着下）
            btn.textContent = failed ? '重试' : old;
        }
    }

    // ---------- 合集页：批量下载 ----------

    function dlHistoryLoad() {
        try { return JSON.parse(GM_getValue(DL_HISTORY_KEY, '{}') || '{}'); } catch (e) { return {}; }
    }

    function dlHistorySave(h) {
        try { GM_setValue(DL_HISTORY_KEY, JSON.stringify(h)); } catch (e) { /* 忽略 */ }
    }

    function dlHistoryKey(ctx) {
        return (ctx.domain || '') + '/' + (ctx.collectionSlug || '');
    }

    function dlLog(text, kind) {
        const box = $('#nme-dl-log');
        if (!box) return;
        const line = document.createElement('div');
        if (kind) line.className = 'nme-dl-log-' + kind;
        line.textContent = '[' + new Date().toLocaleTimeString() + '] ' + text;
        box.appendChild(line);
        while (box.children.length > DL_MAX_LOG) box.removeChild(box.firstChild);
        box.scrollTop = box.scrollHeight;
    }

    function mountCollectionDownload(ctx) {
        if (!ctx || ctx.mode !== 'collection' || $('#nme-dl-bar')) return;
        const sec = fabSection(FAB_SEC_DL);
        if (!sec) return;

        const bar = buildDownloadPanel({
            // 合集名是异步读出来的，先占位并带 id，读到后再更新这一个徽章
            badges: [
                { text: '正在读取合集…', kind: 'mod', id: 'nme-dl-sub' },
                { text: pickViewerName(), kind: 'user' }
            ],
            actions: [
                '<label class="nme-dl-meta">间隔 <input id="nme-dl-gap" class="nme-dl-gap" type="number" min="1" max="60" step="1"></label>',
                DL_FOLDER_TOGGLE_HTML,
                DL_ROOT_BUTTON_HTML,
                '<button id="nme-dl-start" class="nme-dl-btn nme-dl-btn-accent" type="button" disabled>开始下载</button>',
                '<button id="nme-dl-pause" class="nme-dl-btn" type="button" disabled>暂停</button>',
                '<button id="nme-dl-stop" class="nme-dl-btn" type="button" disabled>停止</button>',
                '<button id="nme-dl-clear" class="nme-dl-btn" type="button">清空历史</button>'
            ],
            body: [
                '<div class="nme-dl-prog"><div id="nme-dl-prog-fill" class="nme-dl-prog-fill"></div></div>',
                '<div id="nme-dl-log" class="nme-dl-log"></div>'
            ]
        });
        sec.appendChild(bar);

        const gapEl = bar.querySelector('#nme-dl-gap');
        gapEl.value = CFG.dlGap;
        gapEl.addEventListener('change', function () {
            const v = Math.max(1, Math.min(60, parseInt(gapEl.value, 10) || 5));
            CFG.dlGap = v;
            gapEl.value = v;
            saveCfg();
        });

        bar.querySelector('#nme-dl-start').addEventListener('click', function () { startCollectionDownload(ctx); });
        bar.querySelector('#nme-dl-pause').addEventListener('click', function () {
            state.dlPaused = !state.dlPaused;
            this.textContent = state.dlPaused ? '继续' : '暂停';
            dlStatus(state.dlPaused ? '已暂停' : '继续下载…', state.dlPaused ? 'warn' : 'busy');
        });
        bar.querySelector('#nme-dl-stop').addEventListener('click', function () {
            state.dlStop = true;
            dlStatus('正在停止…', 'warn');
        });
        bar.querySelector('#nme-dl-clear').addEventListener('click', function () {
            const h = dlHistoryLoad();
            delete h[dlHistoryKey(ctx)];
            dlHistorySave(h);
            dlLog('已清空本合集下载历史', 'ok');
        });

        bindArchiveToggles(bar);
        loadCollection(ctx);
    }

    /**
     * 合集面板的副标题：文件总数、必装/可选，以及已经下过几个。
     *
     * 为什么单独抽出来：详情页每个文件有自己的行和徽章，合集页不逐文件列行，
     * 「哪些下过」只能靠这行统计体现；每成功下载一个都得刷新一次，不抽函数就会
     * 散落在加载与下载两处、各写一份口径。
     */
    function refreshCollectionSubText() {
        const sub = $('#nme-dl-sub');
        const queue = Array.isArray(state.dlQueue) ? state.dlQueue : [];
        if (!sub || !queue.length) return;
        const doneMap = dlLocalDoneLoad();
        const mandatoryCount = queue.filter(function (entry) { return !entry.optional; }).length;
        const doneCount = queue.filter(function (entry) { return doneMap[String(entry.fileId)]; }).length;
        let text = queue.length + ' 个文件（必装 ' + mandatoryCount + ' / 可选 ' + (queue.length - mandatoryCount) + '）';
        if (doneCount) text += '，已下载 ' + doneCount + ' 个';
        sub.textContent = text;
    }

    async function loadCollection(ctx) {
        const sub = $('#nme-dl-sub');
        try {
            const d = await gqlRequest(Q_COLLECTION_MODS, {
                slug: ctx.collectionSlug,
                domain: ctx.domain || null
            }, 'CollectionRevisionMods');
            const rev = d && d.collectionRevision;
            if (!rev) throw new Error('未找到合集数据');
            const mods = (rev.modFiles || []).map(function (mf) {
                // 归档下载要用 mod 自己的名字建文件夹，所以这里必须保留 modName / pictureUrl，
                // 不能像 1.3.3 那样只取文件名 —— 否则合集里所有文件都会被塞进同一个目录。
                const modInfo = (mf.file && mf.file.mod) || {};
                const gameInfo = modInfo.game || {};
                return {
                    fileId: mf.fileId,
                    name: (mf.file && mf.file.name) || '',
                    sizeInBytes: mf.file && mf.file.sizeInBytes,
                    modId: modInfo.modId,
                    modName: modInfo.name || '',
                    pictureUrl: modInfo.pictureUrl || '',
                    domain: gameInfo.domainName || ctx.domain,
                    gameId: gameInfo.id,
                    gameName: gameInfo.name || '',
                    optional: !!mf.optional
                };
            }).filter(function (m) { return m.fileId && m.modId && m.gameId; });

            state.dlQueue = mods;
            state.dlTotal = mods.length;
            refreshCollectionSubText();
            const start = $('#nme-dl-start');
            if (start) start.disabled = mods.length === 0;
            dlLog('已读取合集：' + mods.length + ' 个文件');
        } catch (e) {
            if (sub) sub.textContent = '读取合集失败';
            dlStatus((e && e.message) || String(e), 'err');
        }
    }

    function setDlProgress(done, total) {
        const fill = $('#nme-dl-prog-fill');
        if (fill) fill.style.width = (total ? Math.round(done / total * 100) : 0) + '%';
    }

    function setDlButtons(running) {
        const start = $('#nme-dl-start');
        const pause = $('#nme-dl-pause');
        const stop = $('#nme-dl-stop');
        if (start) { start.disabled = running; start.textContent = running ? '下载中…' : '开始下载'; }
        if (pause) { pause.disabled = !running; pause.textContent = '暂停'; }
        if (stop) stop.disabled = !running;
    }

    /**
     * 合集批量下载的准备阶段：校验、向使用者确认、目录授权、读取历史。
     * 返回 null 表示条件不满足或用户取消，调用方直接结束。
     * 抽出来是为了让 startCollectionDownload 只保留「循环 + 状态推进」这条主线。
     */
    async function prepareCollectionQueue(ctx) {
        if (state.dlQueue.length === 0) await loadCollection(ctx);
        const queue = state.dlQueue || [];
        if (!queue.length) { dlStatus('合集里没有可下载的文件', 'err'); return null; }
        if (!isLoggedIn()) { dlStatus('请先登录 Nexus Mods 账号', 'err'); return null; }

        const ok = window.confirm(
            '即将逐个请求下载合集里的 ' + queue.length + ' 个文件。\n\n' +
            '· 会在当前页连续触发浏览器下载，出现「允许下载多个文件」时请允许；\n' +
            '· 免费账号会走慢速通道，间隔太短容易触发站点限流；\n' +
            '· 批量下载可能不符合 Nexus 的使用条款，请自行判断。\n\n' +
            '继续？'
        );
        if (!ok) return null;

        // 目录授权：confirm 的「确定」同样是一次用户激活，趁激活窗口还在先确认
        if (CFG.dlFolder && dlHasArchiveChannel()) {
            const root = await dlEnsureRoot();
            state.dlRootHandle = root.handle;
            state.dlRootReason = root.reason;
            if (!root.handle) {
                dlLog('⚠ ' + dlRootProblemText(root.reason) + '，将退回浏览器下载（不保证建文件夹）', 'warn');
            }
        }

        const history = dlHistoryLoad();
        const key = dlHistoryKey(ctx);
        if ((history[key] || []).length) {
            const skip = window.confirm('历史里已有 ' + history[key].length + ' 个已下载文件。\n\n确定 = 跳过它们，只下缺的；取消 = 重新下载全部。');
            if (!skip) { history[key] = []; dlHistorySave(history); }
        }
        return { queue: queue, history: history, key: key, done: history[key] || [] };
    }

    /**
     * 下载合集里的一个文件（只管下载动作本身，不碰历史与状态）。
     * 返回 { ok, logText } 或 { ok:false, msg, fatal }，由调用方决定如何推进状态。
     */
    async function downloadCollectionItem(f) {
        try {
            if (CFG.dlFolder && dlHasArchiveChannel()) {
                const result = await archiveDownload({
                    domain: f.domain,
                    modId: f.modId,
                    fileId: f.fileId,
                    gameId: f.gameId,
                    fileName: f.name,
                    modTitle: f.modName,
                    gameName: f.gameName,
                    pictureUrl: f.pictureUrl,
                    ctxMode: 'collection',
                    rootHandle: state.dlRootHandle,
                    rootReason: state.dlRootReason,
                    // 进度写状态行（同一行覆盖），日志只留「保存到 / 失败」这类真实事件，
                    // 否则批量下载时进度行会把日志区冲光
                    onProgressText: function (text) { dlStatus(text, 'busy'); },
                    log: function (text, kind) { dlLog('    ' + text, kind); }
                });
                return {
                    ok: true,
                    logText: '已保存到 ' + result.folder + '/' + result.file +
                        (result.images ? '（+' + result.images + ' 图）' : '')
                };
            }
            const resolved = await resolveWithRetry(f.domain, f.modId, f.fileId, f.gameId);
            triggerDownload(resolved.url, f.name);
            return { ok: true, logText: '已开始下载：' + f.name };
        } catch (e) {
            return {
                ok: false,
                fatal: !!(e && e.fatal),
                msg: (e && e.message) || String(e)
            };
        }
    }

    async function startCollectionDownload(ctx) {
        openFab(FAB_SEC_DL);
        if (state.dlRunning) return;
        const prep = await prepareCollectionQueue(ctx);
        if (!prep) return;
        const queue = prep.queue;
        const history = prep.history;
        const key = prep.key;
        const done = prep.done;

        state.dlRunning = true;
        state.dlStop = false;
        state.dlPaused = false;
        state.dlDone = 0;
        state.dlCount = 0;
        let fails = 0;
        setDlButtons(true);
        dlStatus('开始下载…', 'busy');
        setDlProgress(0, queue.length);
        dlLog('开始下载，共 ' + queue.length + ' 个文件');

        for (let i = 0; i < queue.length; i++) {
            if (state.dlStop) break;
            while (state.dlPaused && !state.dlStop) await sleep(500);
            if (state.dlStop) break;

            const f = queue[i];
            if (done.indexOf(f.fileId) >= 0) {
                dlLog('[' + (i + 1) + '/' + queue.length + '] 跳过（历史已下载）：' + f.name);
                state.dlDone++;
                setDlProgress(state.dlDone, queue.length);
                continue;
            }
            if (dlTooSoon(f.fileId)) {
                dlLog('[' + (i + 1) + '/' + queue.length + '] 跳过（刚刚已手动触发）：' + f.name);
                state.dlDone++;
                setDlProgress(state.dlDone, queue.length);
                continue;
            }

            if (state.dlCount >= DL_RATE_LIMIT) {
                dlLog('已连续下载 ' + DL_RATE_LIMIT + ' 个，冷却 ' + DL_COOLDOWN + ' 秒…', 'warn');
                let left = DL_COOLDOWN;
                while (left > 0 && !state.dlStop) {
                    dlStatus('安全冷却中，剩余 ' + left + ' 秒', 'warn');
                    await sleep(1000);
                    left--;
                }
                state.dlCount = 0;
            }
            if (state.dlStop) break;

            dlStatus('[' + (i + 1) + '/' + queue.length + '] 正在获取：' + f.name, 'busy');
            const result = await downloadCollectionItem(f);
            if (result.ok) {
                markDl(f.fileId);
                done.push(f.fileId);
                history[key] = done;
                dlHistorySave(history);
                state.dlCount++;
                state.dlDone++;
                fails = 0;
                // 每成功一个就刷新统计：合集面板没有逐文件的行可挂徽章，
                // 「已下载几个」全靠这行副标题表达，不刷新用户就看不到进展
                refreshCollectionSubText();
                dlLog('[' + (i + 1) + '/' + queue.length + '] ' + result.logText, 'ok');
            } else {
                fails++;
                dlLog('[' + (i + 1) + '/' + queue.length + '] 失败：' + f.name + ' — ' + result.msg, 'err');
                dlStatus(result.msg, 'err');
                if (result.fatal || fails >= 3) {
                    dlLog(result.fatal ? '遇到「' + result.msg + '」，已停止批量下载' : '连续 3 个文件失败，已停止批量下载', 'err');
                    state.dlStop = true;
                    break;
                }
            }
            setDlProgress(state.dlDone, queue.length);

            if (i < queue.length - 1 && !state.dlStop) {
                const gap = Math.max(1, CFG.dlGap || 5) * 1000;
                await sleep(gap);
            }
        }

        state.dlRunning = false;
        state.dlPaused = false;
        setDlButtons(false);
        if (state.dlStop) dlStatus('已停止（已下载的会记入历史）', 'warn');
        else dlStatus('批量下载结束：' + state.dlDone + ' / ' + queue.length + '（含历史跳过）', 'ok');
        setDlProgress(state.dlDone, queue.length);
    }

    // ---------- 下载等待页自动跳过 ----------

    function setupDownloadSkip() {
        if (!CFG.skipWait) return;
        const isWaitPage =
            /\/Core\/Libs\/Common\/Widgets\/DownloadPopUp/i.test(location.pathname + location.search) ||
            (/[?&]file_id=\d+/i.test(location.search) && /[?&]nmm=1/i.test(location.search));
        if (!isWaitPage) return;

        const guard = 'nme.skip.' + location.href;
        try { if (sessionStorage.getItem(guard)) return; } catch (e) { /* 忽略 */ }

        let tries = 0;
        const tick = function () {
            const btn = document.querySelector('#slowDownloadButton[data-download-url], [data-download-url]');
            const url = btn && decodeDlUrl(btn.getAttribute('data-download-url') || '');
            if (url && /^(https?:|nxm:)/i.test(url)) {
                try { sessionStorage.setItem(guard, '1'); } catch (e) { /* 忽略 */ }
                location.href = url;
                return;
            }
            tries++;
            if (tries < 120) setTimeout(tick, 250);
        };
        tick();
    }

    // ==================== 列表页：AI 解读当前页 ====================

    function renderPageDigest(data) {
        const groups = (data.groups || []).map(function (g) {
            const picks = (g.picks || []).map(function (p) {
                const name = escapeHtml(p.name || ('#' + p.id));
                const id = parseInt(p.id, 10);
                const dom = state.ctx && state.ctx.domain;
                const title = (dom && id > 0)
                    ? '<a href="https://www.nexusmods.com/games/' + encodeURIComponent(dom) + '/mods/' + id + '">' + name + '</a>'
                    : name;
                return '<li>' + title + '<span class="nme-ai-why">' + escapeHtml(p.why || '') + '</span></li>';
            }).join('');
            return '<div class="nme-ai-sec-title">' + escapeHtml(g.theme || '推荐') + '</div><ul class="nme-ai-list">' + picks + '</ul>';
        }).join('');
        return '<div class="nme-ai-card">' +
            '<div class="nme-ai-card-head">AI 解读本页</div>' +
            (groups || '<div class="nme-ai-text">AI 没有给出推荐。</div>') +
            (data.tip ? '<div class="nme-ai-sec-title">提示</div><div class="nme-ai-text">' + escapeHtml(data.tip) + '</div>' : '') +
            '</div>';
    }

    async function runPageDigest() {
        const btn = $('#nme-ai-digest');
        const out = $('#nme-ai-digest-out');
        if (!out) return;
        if (!aiConfigured()) { openAiSettings(); return; }
        if (!state.mods || !state.mods.length) {
            out.hidden = false;
            out.innerHTML = '<div class="nme-ai-card nme-ai-text">当前还没有加载到模组，先滚动加载一些再试。</div>';
            return;
        }
        const mods = state.mods.slice(0, 60);
        const fingerprint = 'pg.' + normKey(state.ctx.domain || '') + '.' + mods.map(function (m) { return m.modId; }).join('-');
        const cached = aiCacheGet(fingerprint);
        if (cached) {
            out.hidden = false;
            out.innerHTML = renderPageDigest(cached.v);
            return;
        }
        if (btn) btn.disabled = true;
        out.hidden = false;
        out.innerHTML = '<div class="nme-ai-card nme-ai-text">AI 正在解读本页 ' + mods.length + ' 个模组…</div>';
        try {
            const lines = mods.map(function (m) {
                return m.modId + ' | ' + (m.name || '') + ' | ' + (m.summary || '').slice(0, 90) +
                    ' | 下载 ' + (m.downloads || 0) + ' | 点赞 ' + (m.endorsements || 0) +
                    ' | ' + (m.modCategory && m.modCategory.name || '');
            }).join('\n');
            const prompt = '下面是 Nexus Mods 一个游戏模组列表页当前加载的模组（格式：id | 名称 | 简介 | 下载 | 点赞 | 分类）。\n' +
                '请从中挑选最值得安装的 5-8 个，并按用途分组。输出 JSON（只输出 JSON，不要 markdown 代码块）：\n' +
                '{"groups":[{"theme":"分组名","picks":[{"id":123,"name":"模组名","why":"一句话推荐理由"}]}],"tip":"一句总体建议"}\n\n' +
                '只从给定列表里选，id 必须原样保留。列表：\n' + lines;
            const text = await callAi(prompt, { temperature: 0.3, maxTokens: 1600 });
            const data = parseAiJson(text);
            aiCacheSet(fingerprint, data);
            out.innerHTML = renderPageDigest(data);
        } catch (e) {
            out.innerHTML = '<div class="nme-ai-card nme-ai-status-err">' + escapeHtml((e && e.message) || String(e)) + '</div>';
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    // ==================== 中文找游戏：工具条交互 ====================

    function setCnMsg(text, kind) {
        const el = $('#nme-cn-msg');
        if (!el) return;
        el.textContent = text || '';
        el.className = 'nme-cn-msg' + (kind ? ' nme-cn-msg-' + kind : '');
    }

    function renderGameResults(list) {
        const box = $('#nme-cn-results');
        if (!box) return;
        box.hidden = false;
        if (!list || !list.length) {
            box.innerHTML = '<div class="nme-cn-empty">没有匹配到游戏。可以试试英文名或 Nexus 游戏域名（如 <code>stellarblade</code>）。</div>';
            return;
        }
        box.innerHTML = list.map(function (g) {
            const href = 'https://www.nexusmods.com/games/' + encodeURIComponent(g.domain) + '/mods';
            const count = g.modCount == null ? '' : '<span class="nme-cn-count">' + fmtNum(g.modCount) + ' 个模组</span>';
            return '<a class="nme-cn-item" href="' + href + '">' +
                '<span class="nme-cn-name">' + escapeHtml(g.name) + '</span>' +
                '<span class="nme-cn-domain">' + escapeHtml(g.domain) + '</span>' +
                count +
                '<span class="nme-cn-src">' + escapeHtml(g.source || '') + '</span>' +
                '</a>';
        }).join('');
    }

    async function runCnGameSearch() {
        const input = $('#nme-cn');
        const btn = $('#nme-cn-go');
        const term = (input && input.value || '').trim();
        if (!term) return;
        if (btn) btn.disabled = true;
        setCnMsg('正在解析「' + term + '」…', 'busy');
        const box = $('#nme-cn-results');
        if (box) { box.hidden = false; box.innerHTML = ''; }
        try {
            const list = await resolveGame(term);
            renderGameResults(list);
            if (!list.length) setCnMsg('未找到对应游戏', 'warn');
            else setCnMsg('找到 ' + list.length + ' 个候选，点选进入游戏模组页', 'ok');
        } catch (e) {
            setCnMsg((e && e.message) || String(e), 'err');
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    // ==================== 页面上下文 ====================

    /**
     * 解析当前页面属于哪类列表页，以及 URL 上已有的筛选条件。
     * 只认站点自己已经在用的 URL 参数，不臆造参数名。
     */
    /**
     * 解析当前页面上下文。
     *
     * 字段就是下面 return 的那几个，没有别的——想用别的信息请自己取，
     * 不要假设这里有；往这里加字段时，这份类型与 test/test-context-fields.mjs 的判据要一起更新。
     *
     * @returns {{ mode: string, domain: string|null, modId: number, collectionSlug: string|null,
     *   keyword: string, categoryName: string[], tags: string[], languageName: string[],
     *   page: number } | null}
     */
    function getContext() {
        const u = new URL(location.href);
        const path = u.pathname;
        let mode = null, domain = null, modId = 0, collectionSlug = null;

        const mGame = path.match(/^\/games\/([^/]+)\/mods\/?$/);
        const mLegacy = path.match(/^\/([^/]+)\/mods\/?$/);
        const mDetail = path.match(/^\/games\/([^/]+)\/mods\/(\d+)/) || path.match(/^\/([^/]+)\/mods\/(\d+)/);
        const mColl = path.match(/^\/games\/([^/]+)\/collections\/([^/?#]+)/) || path.match(/^\/([^/]+)\/collections\/([^/?#]+)/);
        if (mDetail) { mode = 'detail'; domain = mDetail[1]; modId = parseInt(mDetail[2], 10) || 0; }
        else if (mColl) { mode = 'collection'; domain = mColl[1]; collectionSlug = mColl[2]; }
        else if (mGame) { mode = 'list'; domain = mGame[1]; }
        else if (mLegacy) { mode = 'list'; domain = mLegacy[1]; }
        else if (/^\/search\/?$/.test(path) || path.indexOf('/search') === 0) {
            mode = 'search';
        }
        if (!mode) return null;

        const sp = u.searchParams;
        const categoryName = sp.getAll('categoryName').filter(Boolean);
        const tagNames = sp.getAll('tag').filter(Boolean);
        const languageName = sp.getAll('languageName').filter(Boolean);
        const keyword = sp.get('keyword') || '';

        return {
            mode: mode,
            domain: domain,
            modId: modId,
            collectionSlug: collectionSlug,
            keyword: keyword,
            categoryName: categoryName,
            tags: tagNames,
            languageName: languageName,
            page: parseInt(sp.get('page') || '1', 10) || 1
        };
    }

    // ==================== 增强视图 ====================

    const SORTS = [
        ['createdAt', '发布日期'],
        ['updatedAt', '最近更新'],
        ['downloads', '下载量'],
        ['uniqueDownloads', '独立下载量'],
        ['endorsements', '点赞数'],
        ['name', '模组名称'],
        ['size', '文件大小'],
        ['lastComment', '最近评论'],
        ['random', '随机惊喜']
    ];

    const PAGE_SIZES = [20, 40, 60, 80];
    const SORT_KEYS = SORTS.map(function (s) { return s[0]; });

    function normChips(c) {
        c = (c && typeof c === 'object') ? c : {};
        return { zh: !!c.zh, zht: !!c.zht, tr: !!c.tr, hot: !!c.hot };
    }

    /** 修正旧版本或手改过的配置，避免把非法参数发给 GraphQL */
    function sanitizeCfg() {
        const size = Number(CFG.pageSize);
        CFG.pageSize = PAGE_SIZES.indexOf(size) >= 0 ? size : DEFAULTS.pageSize;
        if (CFG.view !== 'native' && CFG.view !== 'enhanced') CFG.view = DEFAULTS.view;
        if (SORT_KEYS.indexOf(CFG.sortBy) < 0) CFG.sortBy = DEFAULTS.sortBy;
        if (CFG.sortDir !== 'ASC' && CFG.sortDir !== 'DESC') CFG.sortDir = DEFAULTS.sortDir;
        CFG.minDownloads = Math.max(0, parseInt(CFG.minDownloads, 10) || 0);
        CFG.minEndorsements = Math.max(0, parseInt(CFG.minEndorsements, 10) || 0);
        CFG.maxSizeMB = Math.max(0, parseFloat(CFG.maxSizeMB) || 0);
        CFG.dlGap = Math.min(60, Math.max(1, parseInt(CFG.dlGap, 10) || DEFAULTS.dlGap));
        CFG.keyword = String(CFG.keyword || '');
        CFG.zhUI = !!CFG.zhUI;
        CFG.badges = !!CFG.badges;
        CFG.skipWait = !!CFG.skipWait;
        // 归档下载三项：类型与范围就地纠正，避免手改 GM 存储后出现字符串/越界值
        CFG.dlFolder = !!CFG.dlFolder;
        CFG.dlImagesWithMod = !!CFG.dlImagesWithMod;
        CFG.dlImgLimit = Math.min(50, Math.max(0, parseInt(CFG.dlImgLimit, 10) || 0));
        CFG.chips = normChips(CFG.chips);
        state.chips = normChips(CFG.chips);
        saveCfg();
    }

    const state = {
        ctx: null,
        offset: 0,
        total: 0,
        loaded: 0,
        loading: false,
        done: false,
        error: '',
        retried: false,
        chips: normChips(CFG.chips),
        tpl: null,
        mods: [],
        modCache: null,
        modLoading: null,
        io: null,
        // 下载增强
        dlFiles: [],
        dlGameId: 0,
        dlQueue: [],
        dlTotal: 0,
        dlRunning: false,
        dlPaused: false,
        dlStop: false,
        dlDone: 0,
        dlCount: 0,
        // 下载历史
        histOnly: false,
        // React 水合：站点是否走 React、是否已提交、容器在哪
        reactApp: false,
        reactSeen: false,
        hydrated: false,
        reactContainer: null
    };

    function buildVariables(offset) {
        const ctx = state.ctx;
        const chips = state.chips;

        const facets = {
            categoryName: ctx.categoryName.slice(),
            languageName: ctx.languageName.slice(),
            tag: ctx.tags.slice()
        };

        if (chips.zh && facets.languageName.indexOf('Simplified Chinese') < 0) {
            facets.languageName.push('Simplified Chinese');
        }
        if (chips.zht && facets.languageName.indexOf('Traditional Chinese') < 0) {
            facets.languageName.push('Traditional Chinese');
        }
        if (chips.tr && facets.tag.indexOf('Translation') < 0) {
            facets.tag.push('Translation');
        }

        const filter = {
            adultContent: [{ op: 'EQUALS', value: false }],
            filter: [],
            gameDomainName: ctx.mode === 'list' ? [{ op: 'EQUALS', value: ctx.domain }] : [],
            name: [],
            op: 'AND'
        };

        const kw = (CFG.keyword || '').trim() || ctx.keyword;
        if (kw) {
            // 名称（WILDCARD）与描述（MATCHES）取并集，再与其它条件 AND 组合
            filter.filter = [{
                op: 'OR',
                filter: [
                    { name: [{ op: 'WILDCARD', value: kw }] },
                    { description: [{ op: 'MATCHES', value: kw }] }
                ]
            }];
        }
        if (ctx.mode === 'search') filter.status = [{ op: 'EQUALS', value: 'published' }];

        const minDl = state.chips.hot ? Math.max(CFG.minDownloads || 0, 1000) : (CFG.minDownloads || 0);
        if (minDl > 0) filter.downloads = [{ op: 'GTE', value: minDl }];
        if (CFG.minEndorsements > 0) filter.endorsements = [{ op: 'GTE', value: CFG.minEndorsements }];
        if (CFG.maxSizeMB > 0) filter.fileSize = [{ op: 'LTE', value: Math.round(CFG.maxSizeMB * 1024 * 1024) }];

        const sort = {};
        sort[CFG.sortBy] = { direction: CFG.sortDir };

        return {
            count: CFG.pageSize,
            offset: offset,
            facets: facets,
            filter: filter,
            postFilter: {},
            sort: sort
        };
    }

    function makeTile(mod) {
        const tpl = state.tpl;
        const tile = tpl.cloneNode(true);

        // 去掉原生菜单按钮（headlessui 依赖 React，克隆后无功能且 id 重复）
        const menuBtn = tile.querySelector('button[aria-label="Mod options"]');
        if (menuBtn && menuBtn.parentElement) menuBtn.parentElement.removeChild(menuBtn);

        // 模板可能已经被原生视图的徽章逻辑装饰过，克隆后要先清掉，避免徽章重复
        $$('.nme-badges', tile).forEach(function (h) { h.remove(); });
        tile.removeAttribute('data-nme-badged');

        const setText = (sel, text) => {
            const el = tile.querySelector(sel);
            if (el) el.textContent = text;
            return el;
        };

        // 缩略图
        const thumbLink = tile.querySelector('a[href*="/mods/"]');
        const thumbImg = tile.querySelector('img');
        if (thumbLink) thumbLink.setAttribute('href', 'https://www.nexusmods.com/' + (mod.game && mod.game.domainName ? mod.game.domainName : '') + '/mods/' + mod.modId);
        if (thumbImg) {
            if (mod.thumbnailUrl) thumbImg.setAttribute('src', mod.thumbnailUrl);
            thumbImg.setAttribute('alt', mod.name || '');
        }

        // 标题
        const title = tile.querySelector('[data-e2eid="mod-tile-title"]');
        if (title) {
            title.textContent = mod.name || '';
            title.setAttribute('href', 'https://www.nexusmods.com/' + (mod.game && mod.game.domainName ? mod.game.domainName : '') + '/mods/' + mod.modId);
        }

        // 上传者
        const userLink = tile.querySelector('[data-e2eid="user-link"]');
        if (userLink) {
            const uname = (mod.uploader && mod.uploader.name) || '—';
            userLink.setAttribute('href', 'https://www.nexusmods.com/profile/' + encodeURIComponent(uname));
            const span = userLink.querySelector('span');
            if (span) span.textContent = uname;
            const avatar = userLink.querySelector('img[data-testid="user-link-avatar"]');
            if (avatar && mod.uploader && mod.uploader.avatar) avatar.setAttribute('src', mod.uploader.avatar);
        }

        // 分类
        const cat = tile.querySelector('[data-e2eid="mod-tile-category"]');
        if (cat) {
            const cname = (mod.modCategory && mod.modCategory.name) || '';
            cat.textContent = cname;
            if (cname && mod.game && mod.game.domainName) {
                cat.setAttribute('href', 'https://www.nexusmods.com/games/' + mod.game.domainName + '/mods?categoryName=' + encodeURIComponent(cname));
            }
        }

        // 时间
        const upd = tile.querySelector('[data-e2eid="mod-tile-updated"] time');
        if (upd) { upd.textContent = fmtRelative(mod.updatedAt); upd.setAttribute('datetime', mod.updatedAt || ''); }
        const upl = tile.querySelector('[data-e2eid="mod-tile-uploaded"] time');
        if (upl) { upl.textContent = fmtDate(mod.createdAt); upl.setAttribute('datetime', mod.createdAt || ''); }

        // 摘要
        const sum = tile.querySelector('[data-e2eid="mod-tile-summary"]');
        if (sum) sum.textContent = mod.summary || '';

        // 数值
        setText('[data-e2eid="mod-tile-endorsements"]', fmtNum(mod.endorsements));
        setText('[data-e2eid="mod-tile-downloads"]', fmtNum(mod.downloads));
        setText('[data-e2eid="mod-tile-file-size"]', fmtSize(mod.fileSize));

        // 语言徽章
        const badges = detectBadges(mod);
        if (badges.length && title && title.parentElement) {
            const holder = document.createElement('span');
            holder.className = 'nme-badges';
            for (let i = 0; i < badges.length; i++) {
                const b = document.createElement('span');
                b.className = 'nme-badge ' + badges[i].cls;
                b.textContent = badges[i].text;
                holder.appendChild(b);
            }
            title.parentElement.insertBefore(holder, title.nextSibling);
        }

        return tile;
    }

    function renderStatus() {
        const status = $('#nme-status');
        const msg = $('#nme-msg');
        const total = $('#nme-total');
        const loaded = $('#nme-loaded');
        if (!status) return;
        if (total) total.textContent = state.total ? fmtNum(state.total) : '—';
        if (loaded) loaded.textContent = fmtNum(state.loaded);

        if (state.error) {
            status.className = 'nme-status nme-status-err';
            if (msg) {
                msg.textContent = '';
                msg.appendChild(document.createTextNode('加载失败：' + state.error + ' '));
                const retry = document.createElement('button');
                retry.className = 'nme-btn';
                retry.type = 'button';
                retry.textContent = '重试';
                retry.addEventListener('click', function () {
                    state.retried = false;
                    loadPage(true);
                });
                msg.appendChild(retry);
            }
        } else if (state.done) {
            status.className = 'nme-status';
            if (msg) msg.textContent = '已全部加载。';
        } else if (state.loading) {
            status.className = 'nme-status';
            if (msg) msg.textContent = '加载中…';
        } else {
            status.className = 'nme-status';
            if (msg) msg.textContent = '继续滚动加载更多。';
        }
    }

    async function loadPage(reset) {
        if (state.loading) return;
        if (reset) {
            state.offset = 0;
            state.loaded = 0;
            state.total = 0;
            state.mods = [];
            state.done = false;
            state.error = '';
            state.retried = false;
            const grid = $('#nme-grid');
            if (grid) grid.innerHTML = '';
        }
        if (state.done) return;

        state.loading = true;
        renderStatus();

        try {
            const data = await queryMods(buildVariables(state.offset));
            state.error = '';
            state.total = data.totalCount || 0;
            const nodes = data.nodes || [];
            const grid = $('#nme-grid');
            if (grid) {
                const frag = document.createDocumentFragment();
                for (let i = 0; i < nodes.length; i++) frag.appendChild(makeTile(nodes[i]));
                grid.appendChild(frag);
            }
            state.loaded += nodes.length;
            state.offset += nodes.length;
            for (let i = 0; i < nodes.length; i++) state.mods.push(nodes[i]);
            if (nodes.length === 0 || state.offset >= state.total) state.done = true;
        } catch (e) {
            state.error = (e && e.message) || String(e);
            // 站点偶发限流/断连（实测批量请求后会出现 Failed to fetch），自动重试一次
            if (!state.retried) {
                state.retried = true;
                setTimeout(function () { loadPage(false); }, 1500);
                return; // finally 会统一收尾
            }
        } finally {
            state.loading = false;
            renderStatus();
        }
    }

    // ==================== 工具条 ====================

    function buildPanel(ctx) {
        const panel = el('div', { id: 'nme-panel' });

        const sortOptions = SORTS.map(function (s) {
            return '<option value="' + s[0] + '"' + (s[0] === CFG.sortBy ? ' selected' : '') + '>' + s[1] + '</option>';
        }).join('');

        panel.innerHTML = [
            '<div id="nme-toolbar">',
            '<div class="nme-bar">',
            '  <span class="nme-label">每页</span>',
            '  <select id="nme-size" class="nme-sel">',
            '    <option value="20"' + (CFG.pageSize === 20 ? ' selected' : '') + '>20</option>',
            '    <option value="40"' + (CFG.pageSize === 40 ? ' selected' : '') + '>40</option>',
            '    <option value="60"' + (CFG.pageSize === 60 ? ' selected' : '') + '>60</option>',
            '    <option value="80"' + (CFG.pageSize === 80 ? ' selected' : '') + '>80</option>',
            '  </select>',
            '  <span class="nme-label">排序</span>',
            '  <select id="nme-sort" class="nme-sel">' + sortOptions + '</select>',
            '  <button id="nme-dir" class="nme-btn" type="button">' + (CFG.sortDir === 'DESC' ? '降序' : '升序') + '</button>',
            '  <input id="nme-kw" class="nme-input" type="search" placeholder="关键词（模组名 / 描述）" value="' + escapeAttr(CFG.keyword || ctx.keyword || '') + '">',
            '</div>',
            '<div class="nme-bar">',
            '  <span class="nme-label">快捷</span>',
            '  <button class="nme-chip" type="button" data-chip="zh">简中</button>',
            '  <button class="nme-chip" type="button" data-chip="zht">繁中</button>',
            '  <button class="nme-chip" type="button" data-chip="tr">翻译</button>',
            '  <button class="nme-chip" type="button" data-chip="hot">热门（下载≥1000）</button>',
            '  <span class="nme-sep"></span>',
            '  <span class="nme-label">下载量≥</span><input id="nme-dl" class="nme-input nme-num" type="number" min="0" value="' + (CFG.minDownloads || 0) + '">',
            '  <span class="nme-label">点赞≥</span><input id="nme-ed" class="nme-input nme-num" type="number" min="0" value="' + (CFG.minEndorsements || 0) + '">',
            '  <span class="nme-label">大小≤MB</span><input id="nme-mb" class="nme-input nme-num" type="number" min="0" value="' + (CFG.maxSizeMB || 0) + '">',
            '  <button id="nme-reset" class="nme-btn" type="button">重置</button>',
            '  <button id="nme-view" class="nme-btn nme-btn-accent" type="button">切换到原生视图</button>',
            '</div>',
            '<div class="nme-bar nme-bar-cn">',
            '  <span class="nme-label">中文找游戏</span>',
            '  <input id="nme-cn" class="nme-input nme-cn-input" type="search" placeholder="输入中文名，如 剑星 / 上古卷轴5，回车查找" value="' + (CJK_RE.test(ctx.keyword || '') ? escapeAttr(ctx.keyword) : '') + '">',
            '  <button id="nme-cn-go" class="nme-btn nme-btn-accent" type="button">查找游戏</button>',
            '  <span id="nme-cn-msg" class="nme-cn-msg"></span>',
            '  <span class="nme-sep"></span>',
            '  <button id="nme-ai-digest" class="nme-btn" type="button">AI 解读本页</button>',
            '  <button id="nme-ai-cfg2" class="nme-btn" type="button">AI 配置</button>',
            '</div>',
            '<div id="nme-cn-results" class="nme-cn-results" hidden></div>',
            '<div id="nme-ai-digest-out" class="nme-ai-out" hidden></div>',
            '</div>',
            '<div id="nme-status" class="nme-status"><span id="nme-msg">准备中…</span> <span id="nme-counts">共 <b id="nme-total">—</b> 条结果 · 已加载 <b id="nme-loaded">0</b> 条</span></div>',
            '<div id="nme-grid" class="nme-grid"></div>',
            '<div id="nme-sentinel" class="nme-sentinel">滚动到底部自动加载更多</div>'
        ].join('');

        // 快捷筛选状态回显
        for (const k in state.chips) {
            if (state.chips[k]) {
                const b = panel.querySelector('.nme-chip[data-chip="' + k + '"]');
                if (b) b.classList.add('nme-chip-on');
            }
        }

        return panel;
    }

    function escapeAttr(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/"/g, '&quot;')
            .replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    /**
     * 工具条里与「列表筛选」无关的额外入口：中文找游戏、AI 配置、AI 解读，
     * 以及「关键词里出现中文就转去中文找游戏」的联动。
     * 从 bindPanel 里拆出来：这块自成功能，与每页/排序/筛选那套控件没有耦合。
     */
    function bindToolbarExtraControls(panel, on) {
        // —— 中文找游戏 ——
        const cn = panel.querySelector('#nme-cn');
        if (cn) {
            cn.addEventListener('keydown', function (e) {
                if (e.key === 'Enter') { e.preventDefault(); runCnGameSearch(); }
            });
        }
        on('#nme-cn-go', 'click', runCnGameSearch);
        on('#nme-ai-cfg2', 'click', openAiSettings);
        on('#nme-ai-digest', 'click', runPageDigest);

        // 关键词里出现中文时，顺手提示走「中文找游戏」
        const kwEl = panel.querySelector('#nme-kw');
        if (kwEl && cn) {
            kwEl.addEventListener('input', function () {
                if (CJK_RE.test(this.value)) {
                    cn.value = this.value;
                    setCnMsg('中文关键词在 N 网搜不到，改按「中文找游戏」解析', 'warn');
                } else {
                    setCnMsg('', '');
                }
            });
            kwEl.addEventListener('keydown', function (e) {
                if (e.key === 'Enter' && CJK_RE.test(this.value)) {
                    e.preventDefault();
                    cn.value = this.value;
                    runCnGameSearch();
                }
            });
        }
    }

    function bindPanel(panel) {
        const on = (sel, ev, fn) => {
            const el = panel.querySelector(sel);
            if (el) el.addEventListener(ev, fn);
        };

        on('#nme-size', 'change', function () {
            CFG.pageSize = parseInt(this.value, 10) || 20;
            saveCfg();
            refreshCapsule();
            loadPage(true);
        });

        on('#nme-sort', 'change', function () {
            CFG.sortBy = this.value;
            saveCfg();
            refreshCapsule();
            loadPage(true);
        });

        on('#nme-dir', 'click', function () {
            CFG.sortDir = CFG.sortDir === 'DESC' ? 'ASC' : 'DESC';
            this.textContent = CFG.sortDir === 'DESC' ? '降序' : '升序';
            saveCfg();
            refreshCapsule();
            loadPage(true);
        });

        const kw = panel.querySelector('#nme-kw');
        if (kw) {
            kw.addEventListener('search', function () {
                CFG.keyword = this.value;
                saveCfg();
                loadPage(true);
            });
            kw.addEventListener('keydown', function (e) {
                if (e.key === 'Enter') {
                    CFG.keyword = this.value;
                    saveCfg();
                    loadPage(true);
                }
            });
        }

        const numChange = debounce(function () {
            CFG.minDownloads = parseInt(panel.querySelector('#nme-dl').value, 10) || 0;
            CFG.minEndorsements = parseInt(panel.querySelector('#nme-ed').value, 10) || 0;
            CFG.maxSizeMB = parseInt(panel.querySelector('#nme-mb').value, 10) || 0;
            saveCfg();
            loadPage(true);
        }, 400);
        ['#nme-dl', '#nme-ed', '#nme-mb'].forEach(function (sel) {
            const el = panel.querySelector(sel);
            if (el) el.addEventListener('input', numChange);
        });

        panel.querySelectorAll('.nme-chip').forEach(function (btn) {
            btn.addEventListener('click', function () {
                const key = this.getAttribute('data-chip');
                state.chips[key] = !state.chips[key];
                this.classList.toggle('nme-chip-on', state.chips[key]);
                CFG.chips = normChips(state.chips);
                saveCfg();
                refreshCapsule();
                loadPage(true);
            });
        });

        on('#nme-reset', 'click', function () {
            CFG.keyword = '';
            CFG.minDownloads = 0;
            CFG.minEndorsements = 0;
            CFG.maxSizeMB = 0;
            state.chips = { zh: false, zht: false, tr: false, hot: false };
            CFG.chips = normChips(state.chips);
            panel.querySelectorAll('.nme-chip').forEach(function (b) { b.classList.remove('nme-chip-on'); });
            const k = panel.querySelector('#nme-kw'); if (k) k.value = '';
            const d = panel.querySelector('#nme-dl'); if (d) d.value = '0';
            const e2 = panel.querySelector('#nme-ed'); if (e2) e2.value = '0';
            const m = panel.querySelector('#nme-mb'); if (m) m.value = '0';
            saveCfg();
            refreshCapsule();
            loadPage(true);
        });

        on('#nme-view', 'click', function () {
            setView(CFG.view === 'enhanced' ? 'native' : 'enhanced');
        });

        bindToolbarExtraControls(panel, on);
    }

    let toastTimer = null;
    /** 右下角提示，用于视图切换与菜单操作的结果反馈 */
    function showToast(title, detail, kind) {
        if (!document.body) return;
        let t = $('#nme-toast');
        if (!t) {
            t = document.createElement('div');
            t.id = 'nme-toast';
            t.setAttribute('role', 'status');
            t.setAttribute('aria-live', 'polite');
            document.body.appendChild(t);
        }
        t.className = 'nme-toast nme-toast-' + (kind || 'enhanced') + ' nme-toast-on';
        t.innerHTML = '<b>' + escapeHtml(title) + '</b><span>' + escapeHtml(detail || '') + '</span>';
        if (toastTimer) clearTimeout(toastTimer);
        toastTimer = setTimeout(function () { t.classList.remove('nme-toast-on'); }, 3200);
    }

    /** 切换视图后给一次明确反馈，避免用户不知道刚才动了什么 */
    function showModeToast(view) {
        if (view === 'enhanced') {
            showToast('增强视图已开启', CFG.pageSize + ' 条/页 · 无限滚动 · 中文筛选 · 中文找游戏', 'enhanced');
        } else {
            showToast('已切回原生视图', '使用站点默认 20 条/页与自带筛选，增强工具条已隐藏', 'native');
        }
    }

    function setView(view) {
        const prev = CFG.view;
        CFG.view = view;
        saveCfg();
        const body = document.body;
        if (!body) return;
        body.classList.toggle('nme-view-enhanced', view === 'enhanced');
        body.classList.toggle('nme-view-native', view === 'native');

        const btn = $('#nme-view');
        if (btn) btn.textContent = (view === 'enhanced') ? '切换到原生视图' : '开启增强视图';

        // 同步右下角浮动胶囊的视图状态
        const capBtn = $('#nme-cap-btn');
        const capText = $('#nme-cap-text');
        const capDot = $('#nme-cap-dot');
        if (capBtn) {
            capBtn.classList.toggle('nme-cap-on', view === 'enhanced');
            capBtn.setAttribute('aria-pressed', view === 'enhanced' ? 'true' : 'false');
            capBtn.setAttribute('title', view === 'enhanced'
                ? '当前：增强视图（已开启）· 点击切换到原生视图'
                : '当前：原生视图（增强已关闭）· 点击切换到增强视图');
        }
        if (capText) capText.textContent = (view === 'enhanced') ? '增强视图' : '原生视图';
        if (capDot) capDot.classList.toggle('nme-cap-dot-native', view !== 'enhanced');

        if (view === 'enhanced' && state.loaded === 0 && state.ctx &&
            (state.ctx.mode === 'list' || state.ctx.mode === 'search')) {
            loadPage(true);
        }
        if (prev !== view) {
            if ($('#nme-panel')) showModeToast(view);
            else showToast('视图设置已保存', '回到列表或搜索页后生效', 'native');
        }
        refreshMenu();
    }

    // ==================== 右下角浮动胶囊 ====================

    /**
     * 常驻右下角的浮动胶囊：
     * - 收起态：一个胶囊按钮，显示当前视图状态（绿点=增强，琥珀点=原生）
     * - 展开态：一个快捷操作面板，根据当前页面类型提供不同入口
     *   列表/搜索页：视图切换、每页条数、快捷筛选、排序、AI 解读本页
     *   模组详情页：视图切换、AI 翻译、分析面板
     *   合集页：视图切换、批量下载
     *   其它页：视图切换、AI 配置
     * 始终挂在 body 上，不依赖增强视图面板是否存在。
     */
    function mountCapsule() {
        if ($('#nme-cap-btn')) return;
        const dock = ensureDock();
        const btn = el('button', { id: 'nme-cap-btn' });
        btn.type = 'button';
        btn.innerHTML =
            '<span id="nme-cap-dot" class="nme-cap-dot" aria-hidden="true"></span>' +
            '<span id="nme-cap-text">增强视图</span>';
        // 点击胶囊直接在「增强视图 / 原生视图」之间切换，不再弹快捷操作面板：
        // 面板里的每页/筛选/排序在列表页顶部工具条本来就有，AI 配置也已在脚本设置面板里，
        // 保留一个只做视图切换的按钮，比维持一份重复的操作区更简单。
        on(btn, 'click', function (e) {
            e.stopPropagation();
            setView(CFG.view === 'enhanced' ? 'native' : 'enhanced');
        });
        dock.appendChild(btn);
        refreshCapsule();
    }

    function refreshCapsule() {
        const cap = $('#nme-dock');
        if (!cap) return;

        // 视图按钮
        cap.querySelectorAll('.nme-cap-view').forEach(function (b) {
            b.classList.toggle('nme-cap-active', b.getAttribute('data-view') === CFG.view);
        });
        // 每页条数
        cap.querySelectorAll('.nme-cap-size').forEach(function (b) {
            b.classList.toggle('nme-cap-active', parseInt(b.getAttribute('data-size'), 10) === CFG.pageSize);
        });
        // 快捷筛选
        cap.querySelectorAll('.nme-cap-fchip').forEach(function (b) {
            b.classList.toggle('nme-cap-on', !!state.chips[b.getAttribute('data-chip')]);
        });
        // 排序下拉与方向
        const sortSel = cap.querySelector('.nme-cap-sort');
        if (sortSel) sortSel.value = CFG.sortBy;
        const dirBtn = cap.querySelector('.nme-cap-dir');
        if (dirBtn) dirBtn.textContent = CFG.sortDir === 'DESC' ? '降序' : '升序';

        // 胶囊按钮的视图点颜色
        const dot = $('#nme-cap-dot');
        if (dot) dot.classList.toggle('nme-cap-dot-native', CFG.view !== 'enhanced');
        const capBtn = $('#nme-cap-btn');
        if (capBtn) capBtn.classList.toggle('nme-cap-on', CFG.view === 'enhanced');
        const capText = $('#nme-cap-text');
        if (capText) capText.textContent = (CFG.view === 'enhanced') ? '增强视图' : '原生视图';
    }

    // ==================== 样式 ====================

    /**
     * 全站样式表（纯字符串，不含注入逻辑）。
     * 从 addStyle 里拆出来：样式 270 行、注入只有两行，
     * 混在一起时既难查阅也难校验，分开后各自职责清楚。
     */
    function buildStyleCss() {
        return [
            'body.nme-view-enhanced [data-nme-native="1"]{display:none !important;}',
            'body.nme-view-enhanced .mods-grid{display:none !important;}',
            'body.nme-view-native #nme-toolbar,body.nme-view-native #nme-grid,',
            'body.nme-view-native #nme-status,body.nme-view-native #nme-sentinel{display:none !important;}',
            'body.nme-view-native #nme-panel{margin:0;}',
            'body.nme-view-enhanced nav[aria-label*="Pagination" i]{display:none !important;}',
            '#nme-panel{margin:0 0 1.5rem;}',
            '#nme-panel .nme-bar{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem;margin-bottom:.5rem;}',
            '#nme-panel .nme-label{font-size:.8125rem;opacity:.7;white-space:nowrap;}',
            '#nme-panel .nme-sel, #nme-panel .nme-input{background:rgba(255,255,255,.06);color:inherit;border:1px solid rgba(255,255,255,.16);border-radius:.375rem;padding:.3rem .5rem;font-size:.8125rem;line-height:1.2;}',
            // 原生下拉列表在 macOS 上默认是白底，继承文字色后变成白底浅字；声明深色配色并显式设置 option 颜色
            '#nme-panel{color-scheme:dark;}',
            '#nme-panel .nme-sel{color-scheme:dark;}',
            '#nme-panel .nme-sel option{background:#1b1b1f;color:#f0f0f0;}',
            '#nme-panel .nme-sel option:checked{background:#3a3a42;color:#fff;}',
            '#nme-panel .nme-input{min-width:12rem;flex:1 1 12rem;}',
            '#nme-panel .nme-num{width:6rem;flex:0 0 6rem;}',
            '#nme-panel .nme-btn{background:rgba(255,255,255,.06);color:inherit;border:1px solid rgba(255,255,255,.16);border-radius:.375rem;padding:.3rem .6rem;font-size:.8125rem;cursor:pointer;}',
            '#nme-panel .nme-btn:hover{background:rgba(255,255,255,.12);}',
            '#nme-panel .nme-btn-accent{border-color:rgba(255,255,255,.32);}',
            '#nme-panel .nme-chip{background:transparent;color:inherit;border:1px solid rgba(255,255,255,.16);border-radius:999px;padding:.2rem .7rem;font-size:.8125rem;cursor:pointer;}',
            '#nme-panel .nme-chip-on{background:#d34a4a;border-color:#d34a4a;color:#fff;}',
            '#nme-panel .nme-sep{width:1px;height:1.25rem;background:rgba(255,255,255,.16);margin:0 .25rem;}',
            '#nme-panel .nme-status{font-size:.8125rem;opacity:.75;margin:.35rem 0 .75rem;}',
            '#nme-panel .nme-status-err{color:#ff8a8a;opacity:1;}',
            '#nme-panel .nme-grid{display:grid;gap:1rem;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));}',
            '#nme-panel .nme-sentinel{text-align:center;font-size:.8125rem;opacity:.55;padding:1.25rem 0;}',
            '#nme-panel .nme-badges{display:inline-flex;gap:.25rem;margin-left:.35rem;vertical-align:middle;}',
            '#nme-panel .nme-badge{font-size:.6875rem;line-height:1.2;padding:.1rem .35rem;border-radius:.25rem;border:1px solid currentColor;}',
            '#nme-panel .nme-badge-hans{color:#e05c5c;}',
            '#nme-panel .nme-badge-hant{color:#d68b3c;}',
            '#nme-panel .nme-badge-zh{color:#e05c5c;}',
            '#nme-panel .nme-badge-tr{color:#5ca0e0;}',
            '#nme-panel .nme-badge-direct{color:#3fa66a;}',
            // —— 右下角统一浮动坞（AI / 下载 / 配置 / 增强视图）——
            // 所有浮动入口共用一个容器：按钮在流内横竖排列，弹出面板绝对定位在坞的上方，
            // 两个面板互斥（开一个关另一个）。结构上杜绝「两个浮层互相遮挡」。
            // 坞本身 pointer-events:none，只有真正的按钮可点，
            // 不会再出现「透明大容器盖住按钮、点击被吃掉」的情况。
            '#nme-dock{position:fixed;right:16px;bottom:16px;z-index:10000;display:flex;flex-direction:column;',
            '  align-items:flex-end;gap:.45rem;pointer-events:none;}',
            '#nme-fab-btns{order:1;display:flex;flex-direction:row;align-items:center;justify-content:flex-end;',
            '  gap:.4rem;flex-wrap:wrap;pointer-events:auto;}',
            '#nme-cap-btn{order:2;pointer-events:auto;}',
            '.nme-fab-btn{display:inline-flex;align-items:center;height:34px;padding:0 .85rem;border-radius:999px;',
            '  border:1px solid rgba(255,255,255,.32);background:rgba(16,16,18,.96);color:#f0f0f2;',
            '  font-weight:600;font-size:.8125rem;cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,.6);',
            '  transition:transform .15s ease,background .15s ease;}',
            '.nme-fab-btn:hover{transform:translateY(-1px);background:rgba(36,36,42,.98);}',
            '.nme-fab-btn-ai{border-color:rgba(211,74,74,.6);color:#f6c9c9;}',
            '.nme-fab-btn-ai:hover{background:rgba(211,74,74,.28);}',
            '.nme-fab-btn-dl{border-color:rgba(63,166,106,.55);color:#c6e8d4;}',
            '.nme-fab-btn-dl:hover{background:rgba(63,166,106,.26);}',
            '.nme-fab-btn-cfg{border-color:rgba(255,255,255,.28);color:#dcdce2;}',
            '.nme-fab-btn-on{background:#d34a4a;border-color:#d34a4a;color:#fff;}',
            '.nme-fab-btn-on:hover{background:#e05656;}',
            '#nme-fab-card{position:absolute;right:0;bottom:calc(100% + .5rem);z-index:2;pointer-events:auto;',
            '  width:min(26rem,calc(100vw - 2rem));max-height:min(70vh,34rem);overflow-y:auto;',
            '  padding:.75rem .85rem;border-radius:.75rem;border:1px solid rgba(255,255,255,.2);',
            '  background:#17171a;color:#e9e9ec;box-shadow:0 14px 44px rgba(0,0,0,.68);',
            '  animation:nme-fab-in .16s ease;}',
            '@keyframes nme-fab-in{from{opacity:0;transform:translateY(8px);}to{opacity:1;transform:none;}}',
            '.nme-fab-head{display:flex;align-items:center;justify-content:space-between;gap:.5rem;',
            '  margin-bottom:.55rem;padding-bottom:.45rem;border-bottom:1px solid rgba(255,255,255,.12);}',
            '.nme-fab-title{font-weight:700;font-size:.85rem;color:#e9e9ec;}',
            '.nme-fab-close{background:none;border:none;color:rgba(255,255,255,.55);cursor:pointer;',
            '  font-size:1rem;line-height:1;padding:0 .2rem;}',
            '.nme-fab-close:hover{color:#fff;}',
            '.nme-fab-sec{display:none;}',
            '.nme-fab-sec.nme-fab-sec-on{display:block;}',
            // 浮层内的 AI / 下载条：改成紧凑版，不再是页面里的大块卡片
            '#nme-fab-card #nme-ai-bar,#nme-fab-card #nme-dl-bar{margin:0;padding:0;border:none;',
            '  border-radius:0;background:none;}',
            '#nme-fab-card #nme-ai-bar .nme-ai-head,#nme-fab-card #nme-dl-bar .nme-dl-head{display:none;}',
            '#nme-fab-card #nme-ai-bar .nme-ai-actions,#nme-fab-card #nme-dl-bar .nme-dl-actions{margin-top:0;}',
            '#nme-fab-card .nme-ai-btn,#nme-fab-card .nme-dl-btn{background:rgba(255,255,255,.09);color:#eee;',
            '  border:1px solid rgba(255,255,255,.22);}',
            '#nme-fab-card .nme-ai-btn:hover,#nme-fab-card .nme-dl-btn:hover{background:rgba(255,255,255,.17);}',
            '#nme-fab-card .nme-ai-btn-accent,#nme-fab-card .nme-dl-btn-accent{background:#d34a4a;border-color:#d34a4a;color:#fff;}',
            '#nme-fab-card .nme-dl-list{max-height:16rem;}',
            '#nme-fab-card .nme-dl-row{background:rgba(255,255,255,.05);border-color:rgba(255,255,255,.14);}',
            '#nme-fab-card .nme-dl-meta,#nme-fab-card .nme-dl-sub{opacity:.75;}',
            '#nme-fab-card .nme-dl-log{background:rgba(0,0,0,.35);}',

            // —— 增强视图胶囊（常驻快捷操作，挂在统一浮动坞里）——
            '#nme-cap-btn{display:inline-flex;align-items:center;gap:.5rem;height:38px;padding:0 .95rem;border-radius:999px;',
            '  border:1px solid rgba(255,255,255,.3);background:rgba(20,20,22,.94);color:#e8e8e8;',
            '  font-weight:600;font-size:.8125rem;cursor:pointer;box-shadow:0 4px 18px rgba(0,0,0,.55);backdrop-filter:blur(8px);',
            '  transition:transform .15s ease,box-shadow .15s ease;border-color:rgba(63,166,106,.5);}',
            '#nme-cap-btn:hover{transform:translateY(-1px);box-shadow:0 6px 22px rgba(0,0,0,.6);}',
            '#nme-cap-btn.nme-cap-on{border-color:rgba(63,166,106,.65);}',
            '#nme-cap-btn .nme-cap-dot{width:9px;height:9px;border-radius:50%;background:#3fa66a;box-shadow:0 0 0 3px rgba(63,166,106,.2);transition:background .2s;}',
            '#nme-cap-btn .nme-cap-dot.nme-cap-dot-native{background:#e0a33c;box-shadow:0 0 0 3px rgba(224,163,60,.22);}',
            // 提示条放左下角：右下角被统一浮动坞占用，避免盖住按钮
            '#nme-toast{position:fixed;left:16px;bottom:16px;z-index:10000;max-width:min(22rem,80vw);',
            '  padding:.6rem .8rem;border-radius:.55rem;border:1px solid rgba(255,255,255,.2);',
            '  background:rgba(20,20,22,.96);color:#eee;font-size:.8125rem;line-height:1.45;',
            '  box-shadow:0 6px 24px rgba(0,0,0,.5);opacity:0;transform:translateY(8px);',
            '  transition:opacity .18s ease,transform .18s ease;pointer-events:none;}',
            '#nme-toast.nme-toast-on{opacity:1;transform:translateY(0);}',
            '#nme-toast b{display:block;font-size:.875rem;margin-bottom:.15rem;color:#d34a4a;}',
            '#nme-toast.nme-toast-native b{color:#e0a33c;}',
            // 归档自测/下载反馈要用到这三种状态色，否则成功和失败长得一样
            '#nme-toast.nme-toast-ok b{color:#69c08a;}',
            '#nme-toast.nme-toast-err b{color:#ff8a8a;}',
            '#nme-toast.nme-toast-busy b{color:#8ab4ff;}',
            '#nme-toast span{opacity:.75;}',

            // —— 下载历史更新检查 ——
            // 用 !important 覆盖，避免其他脚本写入的内联背景色把高亮擦掉
            '#nme-hist-bar{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem;margin:.6rem 0;padding:.55rem .7rem;',
            '  border:1px solid rgba(217,143,64,.45);border-radius:.4rem;background:rgba(217,143,64,.08);',
            '  color:#e6c79a;font-size:.8125rem;}',
            '#nme-hist-bar b{color:#f0b267;font-size:.875rem;}',
            '#nme-hist-bar #nme-hist-count{opacity:.8;}',
            '#nme-hist-bar button{padding:.2rem .55rem;border:1px solid rgba(217,143,64,.5);border-radius:.3rem;',
            '  background:rgba(217,143,64,.14);color:#f0c37a;font-size:.75rem;cursor:pointer;}',
            '#nme-hist-bar button:hover{background:rgba(217,143,64,.26);}',
            '#nme-hist-bar .nme-hist-tip{flex-basis:100%;opacity:.6;font-size:.75rem;}',
            'tr.nme-hist-row > td{background-color:rgba(217,143,64,.15)!important;}',
            'tr.nme-hist-row > td:first-child{box-shadow:inset 3px 0 0 #d98f40;}',
            'tr.nme-hist-row.nme-hist-noedge > td:first-child{box-shadow:none;}',
            '.nme-hist-badge{display:inline-block;margin-left:.4rem;padding:0 .35rem;border-radius:.25rem;',
            '  background:#d98f40;color:#1b1206;font-size:.6875rem;font-weight:700;vertical-align:middle;}',
            'table.datatable.nme-hist-only tbody tr:not(.nme-hist-row){display:none!important;}',

            // —— 中文找游戏 ——
            '#nme-panel .nme-bar-cn{margin-top:.1rem;}',
            '#nme-panel .nme-cn-input{flex:1 1 18rem;}',
            '#nme-panel .nme-cn-msg{font-size:.8125rem;opacity:.7;}',
            '#nme-panel .nme-cn-msg-ok{color:#69c08a;opacity:1;}',
            '#nme-panel .nme-cn-msg-busy{color:#e0a33c;opacity:1;}',
            '#nme-panel .nme-cn-msg-warn{color:#e0a33c;opacity:1;}',
            '#nme-panel .nme-cn-msg-err{color:#ff8a8a;opacity:1;}',
            '#nme-panel .nme-cn-results{display:flex;flex-wrap:wrap;gap:.5rem;margin:.35rem 0 .85rem;}',
            '#nme-panel .nme-cn-item{display:flex;flex-direction:column;gap:.1rem;padding:.45rem .7rem;min-width:11rem;',
            '  border:1px solid rgba(255,255,255,.18);border-radius:.45rem;color:inherit;text-decoration:none;background:rgba(255,255,255,.03);}',
            '#nme-panel .nme-cn-item:hover{background:rgba(255,255,255,.09);border-color:rgba(255,255,255,.3);}',
            '#nme-panel .nme-cn-name{font-weight:600;font-size:.875rem;}',
            '#nme-panel .nme-cn-domain{font-size:.75rem;opacity:.6;}',
            '#nme-panel .nme-cn-count{font-size:.75rem;opacity:.75;}',
            '#nme-panel .nme-cn-src{font-size:.6875rem;opacity:.5;}',
            '#nme-panel .nme-cn-empty{font-size:.8125rem;opacity:.8;}',

            // —— AI 工具条（列表页 + 详情页）——
            '#nme-ai-bar{margin:1rem 0;padding:.8rem .95rem;border:1px solid rgba(255,255,255,.16);',
            '  border-radius:.6rem;background:rgba(255,255,255,.04);}',
            '#nme-ai-bar .nme-ai-head{display:flex;align-items:baseline;gap:.55rem;flex-wrap:wrap;}',
            '#nme-ai-bar .nme-ai-title{font-weight:700;color:#d34a4a;}',
            '#nme-ai-bar .nme-ai-sub{font-size:.75rem;opacity:.6;}',
            '#nme-ai-bar .nme-ai-actions{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem;margin-top:.6rem;}',
            '#nme-ai-bar .nme-ai-btn,#nme-panel .nme-ai-btn{background:rgba(255,255,255,.06);color:inherit;',
            '  border:1px solid rgba(255,255,255,.16);border-radius:.375rem;padding:.3rem .6rem;font-size:.8125rem;cursor:pointer;}',
            '#nme-ai-bar .nme-ai-btn:hover,#nme-panel .nme-ai-btn:hover{background:rgba(255,255,255,.12);}',
            '#nme-ai-bar .nme-ai-btn:disabled,#nme-panel .nme-ai-btn:disabled{opacity:.5;cursor:progress;}',
            '#nme-ai-bar .nme-ai-btn-accent,#nme-panel .nme-ai-btn-accent{background:#d34a4a;border-color:#d34a4a;color:#fff;}',
            '#nme-ai-status{font-size:.75rem;opacity:.7;}',
            '.nme-ai-status-ok{color:#69c08a !important;opacity:1;}',
            '.nme-ai-status-err,.nme-ai-status-err .nme-ai-status{color:#ff8a8a !important;opacity:1;}',
            '.nme-ai-status-busy{color:#e0a33c !important;opacity:1;}',
            '.nme-ai-status-warn{color:#e0a33c !important;opacity:1;}',
            '.nme-ai-out{margin:.35rem 0 .9rem;}',
            '#nme-ai-bar .nme-ai-out{margin-top:.75rem;}',
            '.nme-ai-card{border:1px solid rgba(255,255,255,.14);border-radius:.5rem;padding:.75rem .9rem;',
            '  background:rgba(255,255,255,.03);}',
            '.nme-ai-card-head{font-weight:600;margin-bottom:.5rem;display:flex;flex-wrap:wrap;gap:.3rem .75rem;align-items:baseline;}',
            '.nme-ai-tip{font-size:.75rem;font-weight:400;opacity:.6;}',
            '.nme-ai-text{font-size:.875rem;line-height:1.65;word-break:break-word;}',
            '.nme-ai-kv{display:flex;gap:.5rem;margin:.25rem 0;}',
            '.nme-ai-k{flex:0 0 5.5rem;opacity:.6;font-size:.8125rem;}',
            '.nme-ai-v{flex:1;font-size:.875rem;line-height:1.6;}',
            '.nme-ai-sec-title{font-weight:600;margin:.65rem 0 .25rem;}',
            '.nme-ai-list{margin:0;padding-left:1.1rem;}',
            '.nme-ai-list li{margin:.2rem 0;font-size:.875rem;line-height:1.55;}',
            '.nme-ai-list a{color:#7db4e6;text-decoration:none;}',
            '.nme-ai-list a:hover{text-decoration:underline;}',
            '.nme-ai-why{display:block;font-size:.75rem;opacity:.65;}',

            // —— AI 配置弹窗 ——
            '#nme-ai-cfg-modal{position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.62);}',
            '#nme-ai-cfg-modal .nme-ai-modal{box-sizing:border-box;width:min(560px,92vw);max-height:88vh;overflow-y:auto;overflow-x:hidden;background:#1b1b1f;color:#eee;',
            '  border:1px solid rgba(255,255,255,.18);border-radius:.7rem;padding:1rem 1.1rem;box-shadow:0 10px 40px rgba(0,0,0,.55);}',
            '#nme-ai-cfg-modal .nme-ai-modal-title{font-weight:700;font-size:1rem;margin-bottom:.35rem;}',
            '#nme-ai-cfg-modal .nme-ai-modal-help{font-size:.78rem;line-height:1.6;opacity:.7;margin-bottom:.8rem;}',
            '#nme-ai-cfg-modal code{background:rgba(255,255,255,.1);padding:.05rem .3rem;border-radius:.2rem;}',
            '#nme-ai-cfg-modal .nme-ai-field{display:flex;flex-direction:column;gap:.25rem;margin-bottom:.6rem;}',
            // 折叠分组：边框放分组容器上，标题行只做可点击的 summary
            '#nme-ai-cfg-modal .nme-cfg-group{border-top:1px solid rgba(255,255,255,.1);}',
            '#nme-ai-cfg-modal .nme-cfg-group:first-of-type{border-top:none;}',
            '#nme-ai-cfg-modal .nme-cfg-section{display:flex;align-items:center;justify-content:space-between;',
            '  cursor:pointer;list-style:none;font-weight:700;font-size:.82rem;padding:.62rem 0;user-select:none;}',
            '#nme-ai-cfg-modal .nme-cfg-section::-webkit-details-marker{display:none;}',
            // 纯 CSS 箭头：一段折角边框旋转 45°，展开时转回来
            '#nme-ai-cfg-modal .nme-cfg-section::after{content:"";width:.45rem;height:.45rem;',
            '  border-right:2px solid currentColor;border-bottom:2px solid currentColor;',
            '  transform:rotate(45deg);opacity:.55;transition:transform .18s;margin-right:.2rem;}',
            '#nme-ai-cfg-modal .nme-cfg-group[open] .nme-cfg-section::after{transform:rotate(-135deg);}',
            '#nme-ai-cfg-modal .nme-cfg-group[open]{padding-bottom:.55rem;}',
            '#nme-ai-cfg-modal .nme-cfg-row{display:flex;align-items:center;justify-content:space-between;gap:.6rem;margin-bottom:.5rem;}',
            '#nme-ai-cfg-modal .nme-cfg-row-end{justify-content:flex-end;margin-top:.15rem;}',
            '#nme-ai-cfg-modal .nme-cfg-label{font-size:.8rem;opacity:.8;}',
            '#nme-ai-cfg-modal .nme-cfg-num{width:7rem;padding:.35rem .5rem;border-radius:.4rem;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.06);color:inherit;font-size:.82rem;}',
            '#nme-ai-cfg-modal .nme-cfg-check{display:flex;align-items:center;gap:.45rem;font-size:.82rem;margin-bottom:.45rem;cursor:pointer;}',
            '#nme-ai-cfg-modal .nme-cfg-check input{width:1rem;height:1rem;accent-color:#d34a4a;cursor:pointer;margin:0;}',
            '#nme-ai-cfg-modal .nme-ai-field span{font-size:.78rem;opacity:.75;}',
            '#nme-ai-cfg-modal .nme-ai-field input{box-sizing:border-box;background:rgba(255,255,255,.08);color:#fff;border:1px solid rgba(255,255,255,.22);',
            '  border-radius:.35rem;padding:.42rem .55rem;font-size:.85rem;}',
            '#nme-ai-cfg-modal .nme-ai-modal-foot{position:sticky;bottom:0;display:flex;align-items:center;gap:.5rem;flex-wrap:wrap;margin-top:.85rem;padding-top:.7rem;background:#1b1b1f;border-top:1px solid rgba(255,255,255,.12);}',
            '#nme-ai-cfg-modal .nme-ai-modal-foot .nme-ai-status{flex:1;font-size:.78rem;}',
            '#nme-ai-cfg-modal .nme-ai-btn{background:rgba(255,255,255,.08);color:#fff;border:1px solid rgba(255,255,255,.22);',
            '  border-radius:.375rem;padding:.35rem .8rem;font-size:.8125rem;cursor:pointer;}',
            '#nme-ai-cfg-modal .nme-ai-btn:hover{background:rgba(255,255,255,.16);}',
            '#nme-ai-cfg-modal .nme-ai-btn-accent{background:#d34a4a;border-color:#d34a4a;}',

            // —— 下载增强 ——
            // 显式给文字颜色：面板是插在站点页面里的，之前全靠继承，
            // 一旦容器主题变化（或脱离站点上下文）就会变成黑字看不清
            '#nme-dl-bar{color:#e9e9ec;margin:1rem 0;padding:.8rem .95rem;border:1px solid rgba(255,255,255,.16);',
            '  border-radius:.6rem;background:rgba(255,255,255,.04);}',
            // 标题区的两块徽章：mod 名 + 当前登录用户名
            // 文件行右侧的两个入口：一键下载 + 发送到 aria2
            '#nme-dl-bar .nme-dl-row-btns{display:flex;gap:.35rem;flex-shrink:0;align-items:center;}',
            '#nme-dl-bar .nme-dl-aria2{white-space:nowrap;}',
            '.nme-dl-badge{display:inline-block;max-width:60%;overflow:hidden;text-overflow:ellipsis;',
            '  white-space:nowrap;font-size:.75rem;padding:.15rem .45rem;border-radius:.3rem;',
            '  border:1px solid rgba(255,255,255,.18);vertical-align:middle;}',
            '.nme-dl-badge-mod{font-weight:600;margin-right:.35rem;}',
            '.nme-dl-badge-user{opacity:.95;}',
            // 用户徽章按身份配色：普通会员中性灰白、Supporter 青绿、Premium 紫、作者蓝。
            // 身份文案取自用户菜单的 .user-profile-menu-role，未识别的一律走 member 档。
            '.nme-role-member{color:#d8d8dd;border-color:rgba(255,255,255,.28);background:rgba(255,255,255,.06);}',
            '.nme-role-supporter{color:#4db6ac;border-color:rgba(77,182,172,.5);background:rgba(77,182,172,.12);}',
            '.nme-role-premium{color:#a78bfa;border-color:rgba(167,139,250,.5);background:rgba(167,139,250,.14);}',
            '.nme-role-author{color:#60a5fa;border-color:rgba(96,165,250,.5);background:rgba(96,165,250,.12);}',
            '#nme-dl-bar .nme-dl-head{display:flex;align-items:baseline;gap:.55rem;flex-wrap:wrap;}',
            '#nme-dl-bar .nme-dl-title{font-weight:700;color:#d34a4a;}',
            '#nme-dl-bar .nme-dl-sub{font-size:.75rem;opacity:.6;}',
            '#nme-dl-bar .nme-ai-status{font-size:.75rem;opacity:.7;}',
            '#nme-dl-bar .nme-dl-actions{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem;margin-top:.6rem;}',
            '#nme-dl-bar .nme-dl-btn{background:rgba(255,255,255,.06);color:inherit;border:1px solid rgba(255,255,255,.16);',
            '  border-radius:.375rem;padding:.3rem .6rem;font-size:.8125rem;cursor:pointer;}',
            '#nme-dl-bar .nme-dl-btn:hover{background:rgba(255,255,255,.12);}',
            '#nme-dl-bar .nme-dl-btn:disabled{opacity:.5;cursor:not-allowed;}',
            '#nme-dl-bar .nme-dl-btn-accent{background:#d34a4a;border-color:#d34a4a;color:#fff;}',
            '#nme-dl-bar .nme-dl-gap{width:4.5rem;background:rgba(255,255,255,.06);color:inherit;',
            '  border:1px solid rgba(255,255,255,.16);border-radius:.375rem;padding:.25rem .4rem;font-size:.8125rem;}',
            '#nme-dl-bar .nme-dl-list{margin-top:.6rem;display:flex;flex-direction:column;gap:.35rem;max-height:22rem;overflow:auto;}',
            '#nme-dl-bar .nme-dl-row{display:flex;align-items:center;gap:.6rem;padding:.4rem .55rem;',
            '  border:1px solid rgba(255,255,255,.1);border-radius:.4rem;background:rgba(255,255,255,.02);}',
            '#nme-dl-bar .nme-dl-main{flex:1;min-width:0;}',
            '#nme-dl-bar .nme-dl-name{font-size:.875rem;font-weight:600;word-break:break-word;}',
            '#nme-dl-bar .nme-dl-meta{font-size:.75rem;opacity:.6;margin-top:.1rem;}',
            '#nme-dl-bar .nme-dl-opt{display:inline-flex;align-items:center;gap:.32rem;font-size:.75rem;opacity:.9;cursor:pointer;user-select:none;}',
            '#nme-dl-bar .nme-dl-opt input{width:.9rem;height:.9rem;accent-color:#d34a4a;cursor:pointer;margin:0;}',
            '#nme-dl-bar .nme-dl-opt input:disabled{cursor:not-allowed;opacity:.45;}',
            '#nme-dl-bar .nme-dl-tag{display:inline-block;font-size:.6875rem;border:1px solid currentColor;',
            '  border-radius:.2rem;padding:0 .25rem;margin-left:.35rem;opacity:.8;vertical-align:middle;}',
            // 「已下载」徽章：实心绿底，和描边的分类标签区分开，一眼能看出下没下过
            // 总进度条：汇总所有进行中的下载，避免多个下载抢状态行那一个位置
            // 总进度条独占一行：它和按钮同处 flex-wrap 容器，若不占满整行，
            // 文本一变长就会把后面的元素挤下去，导致布局在「一行」和「两行」之间反复跳
            '#nme-dl-bar .nme-dl-total{flex:0 0 100%;width:100%;box-sizing:border-box;margin:.55rem 0 .15rem;}',
            '#nme-dl-bar .nme-dl-total-track{height:.375rem;background:rgba(255,255,255,.1);',
            '  border-radius:.1875rem;overflow:hidden;}',
            '#nme-dl-bar .nme-dl-total-bar{height:100%;width:0;border-radius:.1875rem;',
            '  transition:width .25s ease,background .25s ease;}',
            // 进度文字单行显示：换行会让这行高度变化，进而带动整块面板上下抖
            '#nme-dl-bar .nme-dl-total-text{font-size:.6875rem;opacity:.72;margin-top:.22rem;',
            '  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
            // 行内进度条：每个文件行一条，并发下载各走各的不互相覆盖
            '#nme-dl-bar .nme-dl-prog-wrap{margin-top:.45rem;}',
            '#nme-dl-bar .nme-dl-prog{height:.25rem;background:rgba(255,255,255,.12);border-radius:.125rem;overflow:hidden;}',
            '#nme-dl-bar .nme-dl-prog-bar{height:100%;width:0;border-radius:.125rem;',
            '  background:linear-gradient(90deg,#e05252,#e0a33c);transition:width .25s ease,background .25s ease;}',
            '#nme-dl-bar .nme-dl-prog-text{font-size:.6875rem;opacity:.7;margin-top:.2rem;}',
            '#nme-dl-bar .nme-dl-done{display:inline-block;font-size:.6875rem;border-radius:.2rem;',
            '  padding:0 .3rem;margin-left:.35rem;vertical-align:middle;background:rgba(105,192,138,.18);',
            '  color:#69c08a;border:1px solid rgba(105,192,138,.45);}',
            '#nme-dl-bar .nme-dl-empty{font-size:.8125rem;opacity:.7;}',
            '#nme-dl-bar .nme-dl-err{color:#ff8a8a;opacity:1;}',
            '#nme-dl-bar .nme-dl-prog{height:6px;border-radius:3px;background:rgba(255,255,255,.12);',
            '  overflow:hidden;margin-top:.6rem;}',
            '#nme-dl-bar .nme-dl-prog-fill{height:100%;width:0;background:#d34a4a;transition:width .25s;}',
            '#nme-dl-bar .nme-dl-log{margin-top:.5rem;max-height:9rem;overflow:auto;font-size:.75rem;line-height:1.55;',
            '  background:rgba(0,0,0,.22);border-radius:.35rem;padding:.4rem .55rem;}',
            '#nme-dl-bar .nme-dl-log-err{color:#ff8a8a;}',
            '#nme-dl-bar .nme-dl-log-ok{color:#69c08a;}',
            '#nme-dl-bar .nme-dl-log-warn{color:#e0a33c;}'
        ].join('\n');
    }

    /** 把样式表注入页面（只做注入，样式内容见 buildStyleCss） */
    function addStyle() {
        GM_addStyle(buildStyleCss());
    }

    // ==================== 启动 ====================

    function nativeTileTemplate() {
        const t = nativeTiles()[0];
        return t || null;
    }

    /** 站点自己的卡片（排除增强视图里的） */
    function nativeTiles() {
        return $$('[data-e2eid="mod-tile"]').filter(function (t) {
            return !t.closest('#nme-grid');
        });
    }

    function countNative(root) {
        if (!root || !root.querySelectorAll) return 0;
        return Array.from(root.querySelectorAll('[data-e2eid="mod-tile"]')).filter(function (t) {
            return !t.closest('#nme-grid');
        }).length;
    }

    /**
     * 原生网格容器。
     * 列表页是 .mods-grid，搜索页是 div.grid.*，两者结构不同，
     * 所以从第一张原生卡片向上找「原生卡片数最多」的那一层，不写死类名。
     */
    function findNativeGrid() {
        const tiles = nativeTiles();
        if (!tiles.length) return null;
        let node = tiles[0].parentElement;
        let best = node;
        let bestCount = countNative(node);
        while (node && node !== document.body) {
            const c = countNative(node);
            if (c > bestCount) { bestCount = c; best = node; }
            node = node.parentElement;
        }
        return best;
    }

    /** 需要在增强视图下隐藏的原生结果根节点 */
    function nativeHideRoot(grid) {
        const p = grid && grid.parentElement;
        if (p && p.tagName === 'SECTION') return p;   // 搜索页：连同「模组 (N)」分组一起隐藏
        return grid;
    }

    /** React 重渲染会换掉原生网格节点，需要重新打上隐藏标记 */
    function ensureNativeHidden() {
        if (CFG.view !== 'enhanced') return;
        const grid = findNativeGrid();
        if (!grid) return;
        const root = nativeHideRoot(grid);
        if (root && root.getAttribute('data-nme-native') !== '1') {
            root.setAttribute('data-nme-native', '1');
        }
    }

    /**
     * 站点筛选面板里，分类/语言/标签这些行只有左边那个小方框可点，
     * 点文字没反应（HeadlessUI 的 role=checkbox 没有关联 label）。
     * 这里把文字点击转发给方框，属于「更高效的筛选」范畴。
     */
    function enhanceFilterClick() {
        const rows = $$('[class*="group/checkbox"]');
        for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            if (row.getAttribute('data-nme-click') === '1') continue;
            const cb = row.querySelector('[role=checkbox]');
            const label = row.querySelector('label');
            if (!cb || !label) continue;
            // 只有 label 指向真正的表单控件时，点击文字才会被浏览器转发；
            // Nexus 的 HeadlessUI 把 for 指向 <span role=checkbox>，浏览器不认，
            // 所以这里统一自己转发。
            const forId = label.getAttribute('for');
            const forEl = forId ? document.getElementById(forId) : null;
            const labelable = forEl && /^(INPUT|SELECT|TEXTAREA|BUTTON|METER|OUTPUT|PROGRESS)$/.test(forEl.tagName);
            if (labelable) continue;
            label.addEventListener('click', function (e) {
                e.preventDefault();
                e.stopPropagation();
                cb.click();
            });
            row.setAttribute('data-nme-click', '1');
        }
    }

    function mountEnhanced() {
        const ctx = state.ctx;
        if (!ctx) return;
        if ($('#nme-panel')) return;

        const tpl = nativeTileTemplate();
        if (!tpl) return; // 原生列表还没渲染出来，稍后重试
        state.tpl = tpl;

        const grid = findNativeGrid();
        if (!grid || !grid.parentElement) return;

        // 隐藏根节点：列表页 = 网格本身；搜索页 = 包含「模组 (N)」的 section
        const root = nativeHideRoot(grid);
        root.setAttribute('data-nme-native', '1');

        const panel = buildPanel(ctx);
        root.parentElement.insertBefore(panel, root);
        bindPanel(panel);

        setView(CFG.view);

        // 无限滚动
        const sentinel = $('#nme-sentinel');
        if (sentinel && window.IntersectionObserver) {
            state.io = new IntersectionObserver(function (entries) {
                for (let i = 0; i < entries.length; i++) {
                    if (entries[i].isIntersecting && !state.loading && !state.done) loadPage(false);
                }
            }, { rootMargin: '600px 0px' });
            state.io.observe(sentinel);
        }
    }

    function decorateNativeTiles(root) {
        if (!CFG.badges) return;
        const scope = root && root.querySelectorAll ? root : document;
        const tiles = scope.querySelectorAll('[data-e2eid="mod-tile"]');
        for (let i = 0; i < tiles.length; i++) {
            const tile = tiles[i];
            if (tile.closest('#nme-grid')) continue; // 增强视图的卡片自带徽章
            if (tile.getAttribute('data-nme-badged') === '1') continue;
            const title = tile.querySelector('[data-e2eid="mod-tile-title"]');
            if (!title) continue;
            const name = title.textContent || '';
            const badges = detectBadges({ name: name, tags: [] });
            if (!badges.length) { tile.setAttribute('data-nme-badged', '1'); continue; }
            const holder = document.createElement('span');
            holder.className = 'nme-badges';
            for (let j = 0; j < badges.length; j++) {
                const b = document.createElement('span');
                b.className = 'nme-badge ' + badges[j].cls;
                b.textContent = badges[j].text;
                holder.appendChild(b);
            }
            if (title.parentElement) title.parentElement.insertBefore(holder, title.nextSibling);
            tile.setAttribute('data-nme-badged', '1');
        }
    }

    /** 关闭徽章时清掉已插入的徽章，并重置标记，方便再次开启后重新装饰 */
    function clearBadges(root) {
        const scope = root && root.querySelectorAll ? root : document;
        $$('.nme-badges', scope).forEach(function (h) { h.remove(); });
        $$('[data-nme-badged]', scope).forEach(function (t) { t.removeAttribute('data-nme-badged'); });
    }

    // ==================== 下载历史更新检查 ====================
    // 站点「下载历史」页：模组更新时间晚于你的最后下载时间时，标橙并加「有更新」徽章。
    // 与同类脚本共存：不写内联样式（用 class + !important），不改表格结构，
    // 也不读写对方使用的「最后下载 / 更新时间」两列文本，徽章只插到首列末尾。

    const HIST_SEL = 'table.datatable';
    let histObs = null;
    let histTable = null;

    /** 表头是否同时具备「下载时间」与「更新时间」两列 */
    function histHasHeader(table) {
        const ths = $$('thead th', table);
        if (!ths.length) return false;
        let dl = false, up = false;
        for (let i = 0; i < ths.length; i++) {
            const t = (ths[i].textContent || '').trim();
            if (/(last\s*)?downloaded|下载时间|最后下载/i.test(t)) dl = true;
            if (/(last\s*)?updated|file\s*updated|更新时间|最近更新/i.test(t)) up = true;
        }
        return dl && up;
    }

    function isDownloadHistoryPage() {
        if (!/\/users\/myaccount/i.test(location.pathname)) return false;
        const table = $(HIST_SEL);
        if (!table) return false;
        const tab = new URLSearchParams(location.search).get('tab') || '';
        return /download/i.test(tab) || histHasHeader(table);
    }

    const HIST_MONTHS = {
        jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
        jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11
    };

    /** 兼容 "12 November 2024, 3:45PM" / "Nov 12 2024" / "2024-11-12" */
    function parseHistText(txt) {
        const s = String(txt || '').replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
        if (!s) return null;
        const quick = new Date(s);
        if (isFinite(quick.getTime())) return quick;
        const m = s.match(/(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})/);
        if (m) {
            const mon = HIST_MONTHS[m[2].slice(0, 3).toLowerCase()];
            if (mon !== undefined) {
                const time = s.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?/);
                let hh = time ? Number(time[1]) : 0;
                const mm = time ? Number(time[2]) : 0;
                if (time && time[4]) {
                    const pm = /p/i.test(time[4]);
                    if (pm && hh < 12) hh += 12;
                    if (!pm && hh === 12) hh = 0;
                }
                const d = new Date(Number(m[3]), mon, Number(m[1]), hh, mm);
                return isFinite(d.getTime()) ? d : null;
            }
        }
        return null;
    }

    /** 优先取 data-sort 时间戳，其次解析单元格文本 */
    function histDate(td) {
        if (!td) return null;
        const raw = (td.getAttribute('data-sort') || td.getAttribute('data-date') || '').trim();
        if (/^\d{10}$/.test(raw)) return new Date(Number(raw) * 1000);
        if (/^\d{13}$/.test(raw)) return new Date(Number(raw));
        if (raw) {
            const d = new Date(raw);
            if (isFinite(d.getTime())) return d;
        }
        return parseHistText(td.textContent);
    }

    /** 表头识别列；识别失败时退回旧站惯例（1=最后下载，4=更新时间） */
    function histColumns(table) {
        const ths = $$('thead th', table);
        if (!ths.length) return { dl: 1, up: 4 };
        const idxOf = function (re) {
            for (let i = 0; i < ths.length; i++) {
                if (re.test((ths[i].textContent || '').trim())) return i;
            }
            return -1;
        };
        const dl = idxOf(/(last\s*)?downloaded|下载时间|最后下载/i);
        const up = idxOf(/(last\s*)?updated|file\s*updated|更新时间|最近更新/i);
        return (dl >= 0 && up >= 0) ? { dl: dl, up: up } : { dl: 1, up: 4 };
    }

    function ensureHistBar(table) {
        let bar = $('#nme-hist-bar');
        if (bar) return bar;
        if (!table.parentElement) return null;
        bar = document.createElement('div');
        bar.id = 'nme-hist-bar';
        bar.innerHTML = '<div class="nme-hist-head"><b>下载历史更新检查</b><span id="nme-hist-count">检查中…</span></div>' +
            '<button id="nme-hist-only" type="button">只看有更新</button>' +
            '<button id="nme-hist-recheck" type="button">重新检查</button>' +
            '<div class="nme-hist-tip">橙色 = 模组更新时间晚于你的最后下载时间</div>';
        table.parentElement.insertBefore(bar, table);

        const only = $('#nme-hist-only', bar);
        const recheck = $('#nme-hist-recheck', bar);
        if (only) {
            only.addEventListener('click', function () {
                state.histOnly = !state.histOnly;
                only.textContent = state.histOnly ? '显示全部' : '只看有更新';
                const t = $(HIST_SEL);
                if (t) t.classList.toggle('nme-hist-only', state.histOnly);
            });
        }
        if (recheck) {
            recheck.addEventListener('click', function () {
                scanHistory();
                showToast('下载历史检查完成', $('#nme-hist-count') ? $('#nme-hist-count').textContent : '', 'enhanced');
            });
        }
        return bar;
    }

    function scanHistory() {
        const table = $(HIST_SEL);
        if (!table) return;
        const cols = histColumns(table);
        const rows = $$('tbody tr', table);
        const minCells = Math.max(cols.dl, cols.up) + 1;
        let updates = 0;

        rows.forEach(function (row) {
            const cells = row.children;
            if (!cells || cells.length < minCells) return;
            const dl = histDate(cells[cols.dl]);
            const up = histDate(cells[cols.up]);
            const isUpd = !!(dl && up && up.getTime() > dl.getTime());

            row.classList.toggle('nme-hist-row', isUpd);
            const first = cells[0];
            const badge = first ? first.querySelector('.nme-hist-badge') : null;
            if (isUpd) {
                updates++;
                row.setAttribute('data-nme-upd', '1');
                // 同类脚本可能已经给首列加了内联左边框，避免出现两条竖线
                if (first) row.classList.toggle('nme-hist-noedge', !!(first.style && first.style.borderLeftWidth));
                if (first && !badge) {
                    const b = document.createElement('span');
                    b.className = 'nme-hist-badge';
                    b.textContent = '有更新';
                    first.appendChild(b);
                }
            } else {
                row.removeAttribute('data-nme-upd');
                if (badge) badge.remove();
            }
        });

        const count = $('#nme-hist-count');
        if (count) {
            const now = new Date();
            const hh = ('0' + now.getHours()).slice(-2) + ':' + ('0' + now.getMinutes()).slice(-2);
            const text = '共 ' + rows.length + ' 条 · ' + updates + ' 个有更新 · ' + hh;
            // 内容没变就不写，避免自身触发的 MutationObserver 反复扫描
            if (count.textContent !== text) count.textContent = text;
        }
        return updates;
    }

    function mountHistoryCheck() {
        if (!isDownloadHistoryPage()) return false;
        const table = $(HIST_SEL);
        if (!table) return false;
        ensureHistBar(table);
        if (state.histOnly) table.classList.add('nme-hist-only');

        // 表被 React 重绘后需要重新挂钩
        if (histTable !== table) {
            if (histObs) histObs.disconnect();
            histTable = table;
            histObs = new MutationObserver(debounce(function () { scanHistory(); }, 300));
            histObs.observe(table, { childList: true, subtree: true });
        }
        scanHistory();
        return true;
    }


    // 菜单项要能反映当前状态，所以每次变更后反注册再注册。
    // 个别管理器不返回菜单 id，此时退化为只注册一次，避免菜单堆叠。
    const CAN_UNREG_MENU = typeof GM_unregisterMenuCommand === 'function';
    let menuIds = [];
    let menuRegistered = false;
    let menuRefreshable = CAN_UNREG_MENU;

    function refreshMenu() {
        if (!menuRefreshable) return;
        // 异步重建：避免在菜单回调里同步反注册正在执行的那一条
        setTimeout(function () { setupMenu(); }, 0);
    }

    function setupMenu() {
        if (typeof GM_registerMenuCommand !== 'function') return;
        if (menuRegistered && !menuRefreshable) return;
        try {
            if (CAN_UNREG_MENU) {
                for (let i = 0; i < menuIds.length; i++) {
                    try { GM_unregisterMenuCommand(menuIds[i]); } catch (e) { /* 忽略单个失败 */ }
                }
            }
            menuIds = [];
            const reg = function (label, fn) {
                const id = GM_registerMenuCommand(label, fn);
                if (id === undefined || id === null) menuRefreshable = false;
                else menuIds.push(id);
            };

            const enhanced = CFG.view === 'enhanced';
            reg(enhanced ? '视图：增强视图（点击切到原生）' : '视图：原生视图（点击切到增强）', function () {
                setView(CFG.view === 'enhanced' ? 'native' : 'enhanced');
            });

            [20, 40, 60, 80].forEach(function (n) {
                reg('每页条数：' + n + (CFG.pageSize === n ? ' ✓' : ''), function () {
                    CFG.pageSize = n;
                    saveCfg();
                    refreshCapsule();
                    refreshMenu();
                    const isList = state.ctx && (state.ctx.mode === 'list' || state.ctx.mode === 'search');
                    if (CFG.view !== 'enhanced') {
                        showToast('每页条数：' + n, '当前为原生视图，切回增强视图后生效', 'native');
                    } else if (isList) {
                        showToast('每页条数：' + n, '正在重新加载列表…', 'enhanced');
                        loadPage(true);
                    } else {
                        // 详情页/合集页没有列表上下文，避免直接调用 loadPage
                        showToast('每页条数：' + n, '回到列表或搜索页后生效', 'enhanced');
                    }
                });
            });

            reg('界面中文化：' + (CFG.zhUI ? '开 ✓' : '关'), function () {
                CFG.zhUI = !CFG.zhUI;
                saveCfg();
                refreshMenu();
                if (CFG.zhUI) {
                    translateTree(document.body);
                    showToast('界面中文化：已开启', '站点界面文本已替换为中文', 'enhanced');
                } else {
                    showToast('界面中文化：已关闭', '已翻译的文本需刷新页面才会恢复英文', 'native');
                }
            });

            reg('语言徽章：' + (CFG.badges ? '开 ✓' : '关'), function () {
                CFG.badges = !CFG.badges;
                saveCfg();
                refreshMenu();
                if (!CFG.badges) {
                    clearBadges(document.body);
                    showToast('语言徽章：已关闭', '已移除当前页面上的徽章', 'native');
                    return;
                }
                const isList = state.ctx && (state.ctx.mode === 'list' || state.ctx.mode === 'search');
                if (CFG.view === 'enhanced' && isList && $('#nme-grid')) {
                    // 增强视图的卡片徽章由 makeTile 生成，重新渲染才能补上
                    loadPage(true);
                    showToast('语言徽章：已开启', '正在重新渲染卡片…', 'enhanced');
                } else {
                    decorateNativeTiles(document.body);
                    showToast('语言徽章：已开启', '已为当前卡片添加徽章', 'enhanced');
                }
            });

            reg('下载等待页自动跳过：' + (CFG.skipWait ? '开 ✓' : '关'), function () {
                CFG.skipWait = !CFG.skipWait;
                saveCfg();
                refreshMenu();
                showToast('下载等待页自动跳过：' + (CFG.skipWait ? '开' : '关'),
                    CFG.skipWait ? '下次进入下载等待页时自动跳转' : '下次进入下载等待页时保持原样', 'enhanced');
            });

            reg('归档下载：自测能否自动建文件夹', runArchiveSelfTest);


            reg('下载历史：重新检查更新', function () {
                if (mountHistoryCheck()) {
                    showToast('下载历史：已重新检查', $('#nme-hist-count') ? $('#nme-hist-count').textContent : '', 'enhanced');
                } else {
                    showToast('下载历史：请先打开下载历史页', '路径为 /users/myaccount?tab=downloads', 'native');
                }
            });

            reg('脚本设置（下载 / 界面 / AI）', function () { openSettings('download'); });

            menuRegistered = true;
        } catch (e) { /* 忽略 */ }
    }

    function init() {
        sanitizeCfg();
        addStyle();
        setupMenu();

        // 下载等待页：尽早开始等待按钮
        setupDownloadSkip();

        // 页面切到后台时主动中止当前下载请求：
        // 等浏览器冻结页面再断，fetch 会以「网络错误」收场；主动断则断点齐整，回前台能接着下。
        // 切到后台时是否主动中止下载（仅代码常量，不对外暴露设置项）
        //   false（默认）：不干预。桌面浏览器切标签页时页面并不冻结，下载照常继续；
        //                  Android 切到别的 App 由浏览器冻结处理，回前台自动续传。
        //   true          ：切走立即掐断，界面会显示「已暂停」而不是「网络错误」，
        //                  代价是桌面切标签页也会中断。
        if (DL_ABORT_ON_HIDDEN) {
            document.addEventListener('visibilitychange', function () {
                if (document.hidden) dlAbortCurrentFetch();
            });
        }

        const ctx = getContext();
        state.ctx = ctx;
        state.routeKey = ctxKey(ctx);

        // 站内路由接管：必须在首屏挂载前开启，否则第一次客户端跳转会漏掉
        watchRoute();

        // React 站点（Next.js）服务端渲染英文文本后再水合。
        // 在水合提交前改写文本或插入节点，都会让 React 判定「服务端与客户端不一致」，
        // 抛出 #418 并把整棵树改成客户端重渲染 —— 我们的中文会被冲掉。
        // 所以 React 页面统一推迟到水合提交后再动手。
        state.reactApp = detectReactApp();

        if (state.reactApp) {
            waitHydration(function () { bootUi(ctx); });
        } else {
            bootUi(ctx);
        }

        console.log('%c' + LOG_PREFIX + ' v' + VERSION + ' 已启动', 'color:#d34a4a;font-weight:bold;font-size:13px');
    }

    /** 水合完成后（或非 React 站点立即）挂载界面 */
    /** 当前页面的身份键：详情页按 modId、合集页按 slug 区分，列表页按游戏区分 */
    function ctxKey(ctx) {
        if (!ctx) return 'none';
        if (ctx.mode === 'detail') return 'detail:' + (ctx.domain || '') + ':' + (ctx.modId || 0);
        if (ctx.mode === 'collection') return 'collection:' + (ctx.domain || '') + ':' + (ctx.collectionSlug || '');
        return ctx.mode + ':' + (ctx.domain || '');
    }

    // 每次挂载发一个令牌：路由再变时旧的重试循环必须自己停，
    // 否则 250ms × 40 次的补挂会把上一页的面板塞进新页面。
    let mountToken = 0;

    /** 按页面类型挂载入口（首次启动与路由变化都走这里） */
    function mountForContext(ctx) {
        const token = ++mountToken;
        const alive = function () { return token === mountToken; };

        if (ctx) {
            if (ctx.mode === 'detail') {
                // 模组详情页：浮动按钮坞（AI / 下载）
                mountFab(ctx);
                let tries = 0;
                const tryMountAi = function () {
                    if (!alive()) return;
                    tries++;
                    mountDetailAi(ctx);
                    mountDetailDownload(ctx);
                    if ((!$('#nme-ai-bar') || !$('#nme-dl-bar')) && tries < 40) setTimeout(tryMountAi, 250);
                };
                tryMountAi();
            } else if (ctx.mode === 'collection') {
                // 合集页：浮动按钮坞 + 批量下载面板
                mountFab(ctx);
                let tries = 0;
                const tryMountColl = function () {
                    if (!alive()) return;
                    tries++;
                    if ($('#nme-dl-bar')) return;
                    mountCollectionDownload(ctx);
                    if (!$('#nme-dl-bar') && tries < 40) setTimeout(tryMountColl, 250);
                };
                tryMountColl();
            } else {
                // 等原生列表渲染出第一张卡片再挂载增强视图（需要克隆原生卡片做样式模板）
                let tries = 0;
                const tryMount = function () {
                    if (!alive()) return;
                    tries++;
                    if ($('#nme-panel')) return;
                    mountEnhanced();
                    if (!$('#nme-panel') && tries < 40) setTimeout(tryMount, 250);
                };
                tryMount();
            }
            return;
        }

        // 下载历史页：表是异步渲染的，等它出现
        let triesHist = 0;
        const tryHist = function () {
            if (!alive()) return;
            triesHist++;
            if (mountHistoryCheck()) return;
            if (triesHist < 40 && /\/users\/myaccount/i.test(location.pathname)) setTimeout(tryHist, 250);
        };
        tryHist();
    }

    /** 清掉上一页挂载的按钮、浮层与增强面板（路由变化时先拆后建） */
    function unmountContextUi() {
        ['nme-fab-btns', 'nme-fab-card', 'nme-dl-bar', 'nme-ai-bar', 'nme-panel']
            .forEach(function (id) {
                const el = document.getElementById(id);
                if (el) el.remove();
            });
        const dock = document.getElementById('nme-dock');
        if (dock) dock.removeAttribute('data-fab-mode');
        if (state.io) {
            try { state.io.disconnect(); } catch (e) { /* 已断开则忽略 */ }
            state.io = null;
        }
    }

    /** 重置页面级状态；正在跑的批量下载会被要求停下，避免离开页面后继续空跑 */
    function resetPageState() {
        state.offset = 0;
        state.total = 0;
        state.loaded = 0;
        state.loading = false;
        state.done = false;
        state.error = '';
        state.retried = false;
        state.mods = [];
        state.modCache = null;
        state.modLoading = null;
        state.dlFiles = [];
        state.dlGameId = 0;
        state.dlQueue = [];
        state.dlTotal = 0;
        state.dlRootHandle = null;
        state.dlRootReason = '';
        state.dlViewerDownloaded = false;
    }

    let routeWatcherOn = false;
    let lastHref = '';

    /**
     * 接管站内路由（Next.js App Router）。
     * pushState 不触发 popstate，也没有跨版本可靠的事件，所以：
     * popstate + 800ms 字符串比对（只在 href 变化时才做后续工作）。
     *
     * 没有这段时，从 mod A 跳到 mod B 只是客户端换内容，脚本不知道，
     * 下载面板会一直显示上一个 mod 的文件列表。
     */
    function watchRoute() {
        if (routeWatcherOn) return;
        routeWatcherOn = true;
        lastHref = location.href;
        window.addEventListener('popstate', onRouteMaybeChanged);
        setInterval(onRouteMaybeChanged, 800);
    }

    function onRouteMaybeChanged() {
        if (location.href === lastHref) return;
        lastHref = location.href;
        // 水合还没完成：交给 bootUi 那一轮，别在服务端文本上动手
        if (state.reactApp && !state.hydrated) return;
        applyRouteChange();
    }

    function applyRouteChange() {
        const ctx = getContext();
        const key = ctxKey(ctx);
        if (key === state.routeKey) return;
        state.routeKey = key;

        // 离开合集页时停掉批量队列：否则会在新页面上继续空跑
        if (state.dlRunning) {
            state.dlStop = true;
            showToast('已离开合集页', '批量下载会在当前文件结束后停止，已完成的记入历史', 'warn');
        }
        state.ctx = ctx;
        unmountContextUi();
        resetPageState();
        mountCapsule();
        closeFab();
        mountForContext(ctx);
        if (CFG.zhUI) translateTree(document.body);
        if (CFG.badges) decorateNativeTiles(document.body);
        enhanceFilterClick();
    }

    function bootUi(ctx) {
        // 右下角浮动胶囊（所有页面常驻，不依赖增强视图面板）
        mountCapsule();

        if (CFG.zhUI) translateTree(document.body);
        enhanceFilterClick();

        // 按页面类型挂载（首次启动与站内路由变化都走同一入口）
        mountForContext(ctx);

        // 站点是 React 客户端渲染，后续内容需要持续处理（中文化 + 徽章 + 详情页 AI 条）
        const obs = new MutationObserver(debounce(function () {
            // 水合提交后再扫一遍：之前被跳过的文本这时才允许改写
            if (state.reactApp && !state.hydrated) {
                if (!reactHydrated()) return;
                state.hydrated = true;
            }
            if (CFG.zhUI) translateTree(document.body);
            if (CFG.badges) decorateNativeTiles(document.body);
            enhanceFilterClick();
            // 浮动坞与各面板都可能被 React 回退重渲染清掉，每轮确认一次，丢了就重建
            mountCapsule();
            if (state.ctx) mountFab(state.ctx);
            if (state.ctx && state.ctx.mode === 'detail') {
                mountDetailAi(state.ctx);
                mountDetailDownload(state.ctx);
            } else if (state.ctx && state.ctx.mode === 'collection') {
                mountCollectionDownload(state.ctx);
            } else {
                ensureNativeHidden();
                if (isDownloadHistoryPage()) mountHistoryCheck();
            }
        }, 250));
        try { obs.observe(document.body, { childList: true, subtree: true }); } catch (e) { /* 忽略 */ }
    }

    /**
     * 等待 React 水合提交。
     * 超时（站点并非 React 水合，或标记始终没出现）也放行，
     * 此时按「没有服务端文本需要比对」处理，直接执行。
     */
    function waitHydration(done) {
        let tries = 0;
        const iv = setInterval(function () {
            tries++;
            if (reactHydrated()) {
                clearInterval(iv);
                state.hydrated = true;
                done(true);
                return;
            }
            if (tries >= 60) {
                clearInterval(iv);
                // 没等到 React 标记：可能压根不是 React 站点，直接放行
                state.hydrated = true;
                done(false);
            }
        }, 150);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init, { once: true });
    } else {
        init();
    }
})();
