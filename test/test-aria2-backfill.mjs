/**
 * aria2 回填「已下载」测试。
 *
 * 只测纯函数部分（URL 拆解、文件名拆版本、fileId 匹配、跳过原因汇总），
 * 真实 URL 与文件列表都取自本机 aria2 历史 + N 网接口的实测数据。
 *
 * 为什么单独测这几处：
 * 回填整条链路依赖网络，跑不起单测；但「匹配错 fileId」这类错误的后果是
 * 「标错徽章」——比没标更糟，且完全由纯函数决定，所以必须用真实样本钉死。
 *
 * 运行：node test/test-aria2-backfill.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, '..', 'nexus-mods-plus.user.js'), 'utf8');

function extractFunction(name) {
    // 回填本体是 async，取源码时必须把 async 一起带上，否则切出来是语法错误
    const asyncMarker = 'async function ' + name + '(';
    const plainMarker = 'function ' + name + '(';
    const asyncAt = source.indexOf(asyncMarker);
    const marker = asyncAt >= 0 ? asyncMarker : plainMarker;
    const start = asyncAt >= 0 ? asyncAt : source.indexOf(plainMarker);
    if (start < 0) throw new Error('源码里找不到函数：' + name);
    const bodyStart = source.indexOf('{', start);
    let depth = 0;
    for (let i = bodyStart; i < source.length; i++) {
        const ch = source[i];
        if (ch === '{') depth++;
        else if (ch === '}') {
            depth--;
            if (depth === 0) return source.slice(start, i + 1);
        }
    }
    throw new Error('函数体没有闭合：' + name);
}

// 被复用的两个现成工具：fileNameFromUrl（去查询串 + 解码）与 normalizeFileName（比对归一）
const pureNames = ['fileNameFromUrl', 'normalizeFileName', 'parseNexusCdnUrl',
    'parseNexusFileNameVersion', 'pickFileIdByUrl', 'summarizeSkipReasons'];
const context = vm.createContext({ URL: URL });
vm.runInContext(pureNames.map(extractFunction).join('\n\n'), context);
const {
    parseNexusCdnUrl, parseNexusFileNameVersion, pickFileIdByUrl, summarizeSkipReasons
} = context;

const results = [];
function record(name, ok, detail) {
    results.push({ name, ok });
    console.log((ok ? '✅ ' : '❌ ') + name + (detail ? ' — ' + detail : ''));
}

function check(name, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    record(name, ok);
    if (!ok) console.log('   实际: ' + JSON.stringify(actual) + '\n   期望: ' + JSON.stringify(expected));
}

// 整轮回填的用例是异步的：同步用例直接断言，返回 Promise 的挂到 pending 里最后统一收尾
const pending = [];
function checkTrue(name, fn) {
    let value;
    try {
        value = fn();
    } catch (e) {
        record(name, false, e.message);
        return;
    }
    if (value && typeof value.then === 'function') {
        pending.push(Promise.resolve(value).then(
            (detail) => record(name, true, detail || ''),
            (e) => record(name, false, (e && e.message) || String(e))
        ));
        return;
    }
    record(name, true, value || '');
}

/* ---------- 真实数据：本机 aria2 已完成记录的 URL 与对应模组文件列表 ---------- */

// aria2 里实际存在的 5 条 complete 记录的 uris[0].uri（md5/expires 每次下载都会不同，这里保留原样）
const REAL_URLS = {
    haru: 'https://files.nexus-cdn.com/5577/908/Haru(Base)_Traditional%20undergarments-908-1-0-1765283692.zip?md5=JadpYuyS0mbkGTMbKOVWAQ&expires=1796685316&user_id=177624066',
    illustrationV2: 'https://files.nexus-cdn.com/5577/997/Illustration%20Anti%20Censorship-997-2-1778351423.zip?md5=ZaYHutK4uGRsp1gUEvbktQ&expires=1796685063&user_id=177624066',
    characterV1: 'https://files.nexus-cdn.com/5577/997/Character%20Anti%20Censorship%2099%20P-997-1-1778285942.zip?md5=x&expires=1796685316&user_id=177624066',
    illustrationV1: 'https://files.nexus-cdn.com/5577/997/Illustration%20Anti%20Censorship%2099%20P-997-1-1778286097.zip?md5=y&expires=1796685063&user_id=177624066',
    nita: 'https://files.nexus-cdn.com/5577/909/nita%20base-909-1-0-1765457006.7z?md5=z&expires=1796685000&user_id=177624066',
    // 图片直链：回填时必须认不出（它不是 mod 文件，不该标「已下载」）
    image: 'https://staticdelivery.nexusmods.com/images/5477/2039146-1765283692.png'
};

// 接口实测数据：modFiles(modId: 997, gameId: 5577) 共 7 个文件
const MOD_997_FILES = [
    { fileId: 2091, name: 'Mods', version: '1', uri: 'Mods-997-1-1778282471.zip' },
    { fileId: 2092, name: 'Character Anti Censorship', version: '1', uri: 'Character Anti Censorship 99 P-997-1-1778285942.zip' },
    { fileId: 2093, name: 'Illustration Anti Censorship', version: '1', uri: 'Illustration Anti Censorship 99 P-997-1-1778286097.zip' },
    { fileId: 2095, name: 'Character Anti Censorship', version: '2', uri: 'Character Anti Censorship-997-2-1778315475.zip' },
    { fileId: 2101, name: 'Illustration Anti Censorship', version: '2', uri: 'Illustration Anti Censorship-997-2-1778351423.zip' },
    { fileId: 2102, name: 'Character Anti Censorship', version: '3', uri: 'Character Anti Censorship-997-3-1778362543.zip' },
    { fileId: 2113, name: 'Character Anti Censorship', version: '4', uri: 'Character Anti Censorship-997-4-1778515040.zip' }
];

const MOD_908_FILES = [
    { fileId: 1939, name: 'Haru(Base)_Traditional undergarments', version: '1.0', uri: 'Haru(Base)_Traditional undergarments-908-1-0-1765283692.zip' }
];
const MOD_909_FILES = [
    { fileId: 1940, name: 'nita base', version: '1.0', uri: 'nita base-909-1-0-1765457006.7z' }
];

/* ---------- URL 拆解 ---------- */

check('URL：现代命名（gameId/modId/解码文件名）', parseNexusCdnUrl(REAL_URLS.haru), {
    gameId: '5577', modId: '908',
    fileName: 'Haru(Base)_Traditional undergarments-908-1-0-1765283692.zip'
});
check('URL：老命名带 `99 P` 尾巴', parseNexusCdnUrl(REAL_URLS.characterV1), {
    gameId: '5577', modId: '997',
    fileName: 'Character Anti Censorship 99 P-997-1-1778285942.zip'
});
check('URL：7z 扩展名', parseNexusCdnUrl(REAL_URLS.nita), {
    gameId: '5577', modId: '909',
    fileName: 'nita base-909-1-0-1765457006.7z'
});
check('URL：图片直链不认（不是 mod 文件）', parseNexusCdnUrl(REAL_URLS.image), null);
check('URL：空值不崩', parseNexusCdnUrl(null), null);
check('URL：普通网页不认', parseNexusCdnUrl('https://www.nexusmods.com/snowbreakcontainmentzone/mods/997'), null);

/* ---------- 文件名拆名字与版本 ---------- */

check('文件名：版本 1-0 归一成 1.0（带 modId 锚点）',
    parseNexusFileNameVersion('Haru(Base)_Traditional undergarments-908-1-0-1765283692.zip', '908'),
    { name: 'Haru(Base)_Traditional undergarments', version: '1.0' });
check('文件名：单段版本',
    parseNexusFileNameVersion('Character Anti Censorship 99 P-997-1-1778285942.zip', '997'),
    { name: 'Character Anti Censorship 99 P', version: '1' });
checkTrue('文件名：名字自身带数字与连字符时仍靠 modId 锚点切对', () => {
    const parsed = parseNexusFileNameVersion('Something 24-7-908-1-0-1765283692.zip', '908');
    if (JSON.stringify(parsed) !== JSON.stringify({ name: 'Something 24-7', version: '1.0' })) {
        throw new Error('得到 ' + JSON.stringify(parsed));
    }
    return '名字里的 24-7 没被吃掉';
});
check('文件名：没有 modId 时退回按最短名字切',
    parseNexusFileNameVersion('Haru(Base)_Traditional undergarments-908-1-0-1765283692.zip'),
    { name: 'Haru(Base)_Traditional undergarments', version: '1.0' });
check('文件名：不合命名规则返回 null', parseNexusFileNameVersion('random file.zip', '997'), null);
check('文件名：空值返回 null', parseNexusFileNameVersion(null, '997'), null);

/* ---------- fileId 匹配（三级） ---------- */

checkTrue('匹配①uri 完全相同 → 2101', () => {
    const fileId = pickFileIdByUrl(MOD_997_FILES, 'Illustration Anti Censorship-997-2-1778351423.zip', '997');
    if (fileId !== 2101) throw new Error('得到 ' + JSON.stringify(fileId));
    return 'fileId 2101';
});

checkTrue('匹配①老命名同样能中 → 2092（不是 modId 997，也不是相邻版本）', () => {
    const fileId = pickFileIdByUrl(MOD_997_FILES, 'Character Anti Censorship 99 P-997-1-1778285942.zip', '997');
    if (fileId !== 2092) throw new Error('得到 ' + JSON.stringify(fileId));
    return 'fileId 2092';
});

checkTrue('匹配①目录里同时有 v1/v2 时不会串到别的版本 → 2093', () => {
    const fileId = pickFileIdByUrl(MOD_997_FILES, 'Illustration Anti Censorship 99 P-997-1-1778286097.zip', '997');
    if (fileId !== 2093) throw new Error('得到 ' + JSON.stringify(fileId));
    return 'fileId 2093';
});

checkTrue('匹配①v4 → 2113', () => {
    const fileId = pickFileIdByUrl(MOD_997_FILES, 'Character Anti Censorship-997-4-1778515040.zip', '997');
    if (fileId !== 2113) throw new Error('得到 ' + JSON.stringify(fileId));
    return 'fileId 2113';
});

checkTrue('匹配①大小写与多空格也能命中', () => {
    const fileId = pickFileIdByUrl(MOD_997_FILES, 'illustration anti censorship-997-2-1778351423.ZIP', '997');
    if (fileId !== 2101) throw new Error('得到 ' + JSON.stringify(fileId));
    return '归一后命中';
});

// 接口不再返回 uri 时（字段变动/旧接口），下面两级兜底必须还在
const WITHOUT_URI = MOD_997_FILES.map((f) => ({ fileId: f.fileId, name: f.name, version: f.version }));

checkTrue('匹配②无 uri 时按「名字+版本」→ 2102', () => {
    const fileId = pickFileIdByUrl(WITHOUT_URI, 'Character Anti Censorship-997-3-1778362543.zip', '997');
    if (fileId !== 2102) throw new Error('得到 ' + JSON.stringify(fileId));
    return 'fileId 2102';
});

checkTrue('匹配③无 uri 且名字带 `99 P` → 前缀+版本 → 2092', () => {
    const fileId = pickFileIdByUrl(WITHOUT_URI, 'Character Anti Censorship 99 P-997-1-1778285942.zip', '997');
    if (fileId !== 2092) throw new Error('得到 ' + JSON.stringify(fileId));
    return 'fileId 2092';
});

checkTrue('匹配③前缀命中多个版本时只认版本相同的那一个', () => {
    const fileId = pickFileIdByUrl(WITHOUT_URI, 'Illustration Anti Censorship 99 P-997-4-1778515040.zip', '997');
    if (fileId !== '') throw new Error('得到 ' + JSON.stringify(fileId) + '（v4 只有 Character 有，Illustration 不该命中任何文件）');
    return '未命中（正确）';
});

checkTrue('匹配：其它 mod 的文件列表里找不到 → 空串（不硬猜）', () => {
    const fileId = pickFileIdByUrl(MOD_908_FILES, 'Character Anti Censorship-997-3-1778362543.zip', '908');
    if (fileId !== '') throw new Error('得到 ' + JSON.stringify(fileId));
    return '未命中（正确）';
});

checkTrue('匹配：单文件 mod 的两条真实记录都能中（modId 取自直链）', () => {
    const haruParsed = parseNexusCdnUrl(REAL_URLS.haru);
    const nitaParsed = parseNexusCdnUrl(REAL_URLS.nita);
    const haru = pickFileIdByUrl(MOD_908_FILES, haruParsed.fileName, haruParsed.modId);
    const nita = pickFileIdByUrl(MOD_909_FILES, nitaParsed.fileName, nitaParsed.modId);
    if (haru !== 1939 || nita !== 1940) throw new Error('haru=' + haru + ' nita=' + nita);
    return '1939 / 1940';
});

check('匹配：空列表不崩', pickFileIdByUrl([], 'a-1-1-1765283692.zip'), '');
check('匹配：列表为 null 不崩', pickFileIdByUrl(null, 'a.zip'), '');
check('匹配：文件名为空不崩', pickFileIdByUrl(MOD_997_FILES, '', '997'), '');

/* ---------- 跳过原因汇总 ---------- */

check('汇总：同类原因合并计数', summarizeSkipReasons([
    { reason: '匹配不到 fileId' },
    { reason: '不是 N 网 CDN 直链' },
    { reason: '匹配不到 fileId' }
]), '匹配不到 fileId 2、不是 N 网 CDN 直链 1');
check('汇总：空数组得到空串', summarizeSkipReasons([]), '');
check('汇总：缺 reason 不崩', summarizeSkipReasons([{}]), '未知原因 1');

/* ---------- 复用契约：回填必须走现成函数，不许另写一份 ---------- */

checkTrue('回填复用 markDl / Q_MOD_FILES / gqlRequest / dlAria2SenderGet', () => {
    const body = extractFunction('dlBackfillFromAria2');
    const required = ['aria2.tellStopped', 'Q_MOD_FILES', 'gqlRequest(', 'markDl(', 'dlAria2SenderGet(', 'pickFileIdByUrl('];
    const missing = required.filter((key) => body.indexOf(key) < 0);
    if (missing.length) throw new Error('没用到：' + missing.join('、'));
    return required.length + ' 处复用';
});

checkTrue('回填自己不解码 URL（解码交给 fileNameFromUrl）', () => {
    const body = extractFunction('parseNexusCdnUrl');
    if (body.indexOf('fileNameFromUrl(') < 0) throw new Error('没有复用 fileNameFromUrl');
    if (body.indexOf('decodeURIComponent') >= 0) throw new Error('自己又写了一份解码，会和 fileNameFromUrl 分叉');
    return '走 fileNameFromUrl';
});

/* ---------- 回填整轮：取数、幂等、三数反馈 ---------- */

const pureSource = pureNames.map(extractFunction).join('\n\n');
const backfillSource = extractFunction('dlBackfillFromAria2');

/**
 * 造一个只跑「回填」这一轮的执行环境：
 * 纯函数用源码里真实的实现，网络与存储换成可观察的桩，这样能断言
 * 「标了哪些、跳了哪些、第二次点有没有重复写」。
 */
function makeBackfillRun(options) {
    const store = options.store || {};              // 模拟 GM 存储里的已下载表
    const calls = { mark: [], gql: [], stored: [], badges: [] };
    const messages = [];
    const sandbox = {
        DL_ARIA2_BACKFILL_LIMIT: 1000,
        Q_MOD_FILES: 'Q_MOD_FILES',
        // 回填现在会顺手点亮「当前详情页列表里正好命中的那几行」徽章，
        // 所以要给它一份当前面板的文件列表与徽章开关；默认空列表＝当前不在详情页
        state: { dlFiles: options.panelFiles || [] },
        markPanelRowDownloaded: function (row) { calls.badges.push(row); },
        dlPanelRowByIndex: function (index) { return { rowIndex: index }; },
        markDl: function (fileId) { calls.mark.push(fileId); store[String(fileId)] = 1; },
        dlLocalDoneLoad: function () { return Object.assign({}, store); },
        dlAria2SenderGet: function () {
            return {
                rpc: async function (method) {
                    calls.rpc = method;
                    // 回填会先问一次历史总条数，用来确定「最近那批」的起点
                    if (method === 'aria2.getGlobalStat') return { numStopped: (options.tasks || []).length };
                    return options.tasks || [];
                }
            };
        },
        gqlRequest: async function (query, variables) {
            calls.gql.push(variables.modId);
            if ((options.failModIds || []).indexOf(variables.modId) >= 0) throw new Error('接口挂了');
            return { modFiles: (options.filesByMod || {})[variables.modId] || [] };
        }
    };
    const ctx = vm.createContext(Object.assign({ URL: URL }, sandbox));
    vm.runInContext(pureSource + '\n\n' + backfillSource, ctx, { filename: 'backfill.js' });
    ctx.__say = function (text) { messages.push(text); };
    return {
        run: () => ctx.dlBackfillFromAria2(function (text) { messages.push(text); }),
        messages, calls, store
    };
}

// 只取 908 / 997 / 909 三个真实 mod 的文件列表，按 modId 分组成查表用的桩数据
const FILES_BY_MOD = { '997': MOD_997_FILES, '908': MOD_908_FILES, '909': MOD_909_FILES };

// 模拟 aria2.tellStopped 的真实返回：两条 complete（其中一条同 URL 重复多份、一条是图片），
// 外加一条 error 任务——按 status 过滤后 error 那条不该被碰
const FAKE_TASKS = [
    { status: 'complete', files: [{ uris: [{ uri: REAL_URLS.characterV1 }, { uri: REAL_URLS.characterV1 }, { uri: REAL_URLS.characterV1 }] }] },
    { status: 'complete', files: [{ uris: [{ uri: REAL_URLS.image }] }] },
    { status: 'error', files: [{ uris: [{ uri: REAL_URLS.haru }] }] }
];

checkTrue('整轮：aria2 里没有已完成任务时给提示、不报错', () => {
    const run = makeBackfillRun({ tasks: [] });
    return run.run().then((result) => {
        if (result.marked.length || result.skipped.length) throw new Error('空记录却动了标记');
        if (run.messages.indexOf('aria2 里没有已完成任务') < 0) throw new Error('没给提示：' + run.messages.join(' / '));
    });
});

checkTrue('整轮：只认 complete、同一 URL 重复多份只标一次、图片算跳过', () => {
    const run = makeBackfillRun({ tasks: FAKE_TASKS, filesByMod: FILES_BY_MOD });
    return run.run().then((result) => {
        if (JSON.stringify(result.marked) !== JSON.stringify([2092])) throw new Error('marked=' + JSON.stringify(result.marked));
        if (result.skipped.length !== 1 || result.skipped[0].reason !== '不是 N 网 CDN 直链') {
            throw new Error('skipped=' + JSON.stringify(result.skipped));
        }
        if (run.calls.mark.length !== 1) throw new Error('markDl 被调 ' + run.calls.mark.length + ' 次');
        // error 状态那条不该触发文件列表查询（haru 属于 908）
        if (run.calls.gql.indexOf('908') >= 0) throw new Error('error 任务也被处理了');
        return 'marked 2092，跳过 图片 1';
    });
});

checkTrue('整轮：同一 mod 只查一次文件列表（缓存生效）', () => {
    const tasks = [
        { status: 'complete', files: [{ uris: [{ uri: REAL_URLS.characterV1 }] }] },
        { status: 'complete', files: [{ uris: [{ uri: REAL_URLS.illustrationV1 }] }] },
        { status: 'complete', files: [{ uris: [{ uri: REAL_URLS.illustrationV2 }] }] }
    ];
    const run = makeBackfillRun({ tasks: tasks, filesByMod: FILES_BY_MOD });
    return run.run().then(() => {
        if (run.calls.gql.length !== 1) throw new Error('查了 ' + run.calls.gql.length + ' 次 modFiles，应只 1 次');
        return '1 次查询';
    });
});

checkTrue('整轮：幂等 —— 第二次点不重复写、计数报「已存在」', () => {
    const store = {};
    const first = makeBackfillRun({ store: store, tasks: FAKE_TASKS, filesByMod: FILES_BY_MOD });
    return first.run().then((result) => {
        if (result.marked.length !== 1 || result.already.length !== 0) {
            throw new Error('首次 marked=' + JSON.stringify(result.marked) + ' already=' + JSON.stringify(result.already));
        }
        const second = makeBackfillRun({ store: store, tasks: FAKE_TASKS, filesByMod: FILES_BY_MOD });
        return second.run().then((again) => {
            if (again.marked.length !== 0) throw new Error('第二次又写了 ' + JSON.stringify(again.marked));
            if (JSON.stringify(again.already) !== JSON.stringify([2092])) throw new Error('already=' + JSON.stringify(again.already));
            if (second.calls.mark.length !== 0) throw new Error('第二次仍调用了 markDl');
            const summary = second.messages[second.messages.length - 1];
            if (summary.indexOf('新增 0') < 0 || summary.indexOf('已存在 1') < 0) throw new Error('汇总数字不对：' + summary);
            return '第二次：' + summary;
        });
    });
});

checkTrue('整轮：接口报错计入「失败」而不是「跳过」，且不影响其它文件', () => {
    const tasks = [
        { status: 'complete', files: [{ uris: [{ uri: REAL_URLS.nita }] }] },
        { status: 'complete', files: [{ uris: [{ uri: REAL_URLS.characterV1 }] }] }
    ];
    const run = makeBackfillRun({ tasks: tasks, filesByMod: FILES_BY_MOD, failModIds: ['909'] });
    return run.run().then((result) => {
        if (result.failed.length !== 1) throw new Error('failed=' + JSON.stringify(result.failed));
        if (result.skipped.length !== 0) throw new Error('报错被算成跳过了：' + JSON.stringify(result.skipped));
        if (JSON.stringify(result.marked) !== JSON.stringify([2092])) throw new Error('另一条没继续处理');
        const summary = run.messages[run.messages.length - 1];
        if (summary.indexOf('失败 1') < 0) throw new Error('汇总没报失败数：' + summary);
        return summary;
    });
});

checkTrue('整轮：反馈里同时给出新增/已存在/跳过/失败四个数', () => {
    const run = makeBackfillRun({ tasks: FAKE_TASKS, filesByMod: FILES_BY_MOD });
    return run.run().then(() => {
        const summary = run.messages[run.messages.length - 1];
        const required = ['新增 1', '已存在 0', '跳过 1', '失败 0'];
        const missing = required.filter((key) => summary.indexOf(key) < 0);
        if (missing.length) throw new Error('缺 ' + missing.join('、') + '：' + summary);
        return summary;
    });
});

checkTrue('整轮：补到的文件正好在当前列表里时，当场点亮徽章', () => {
    const run = makeBackfillRun({
        tasks: [{ status: 'complete', files: [{ uris: [{ uri: REAL_URLS.characterV1 }] }] }],
        filesByMod: FILES_BY_MOD,
        panelFiles: MOD_997_FILES   // 当前详情页正好开在 mod 997
    });
    return run.run().then((result) => {
        if (result.marked.length !== 1) throw new Error('没补记：' + JSON.stringify(result.marked));
        if (run.calls.badges.length !== 1) throw new Error('补到了却没点亮徽章：' + JSON.stringify(run.calls.badges));
        if (run.messages.join(' ').indexOf('已点亮徽章') < 0) throw new Error('提示没说已点亮：' + run.messages.join(' / '));
        return '1 个徽章当场点亮';
    });
});

checkTrue('整轮：补到的文件不在当前列表时不硬点（面板开在别的 mod）', () => {
    const run = makeBackfillRun({
        tasks: [{ status: 'complete', files: [{ uris: [{ uri: REAL_URLS.characterV1 }] }] }],
        filesByMod: FILES_BY_MOD,
        panelFiles: MOD_908_FILES   // 当前面板是另一个 mod
    });
    return run.run().then((result) => {
        if (result.marked.length !== 1) throw new Error('没补记');
        if (run.calls.badges.length) throw new Error('当前列表里没有这个文件，却去点徽章了');
        if (run.messages.join(' ').indexOf('重新打开文件列表') < 0) throw new Error('提示不对：' + run.messages.join(' / '));
        return '补记但不点徽章';
    });
});

await Promise.all(pending);

const failed = results.filter((r) => !r.ok);
console.log('\n结果：' + (results.length - failed.length) + '/' + results.length + ' 通过');
process.exit(failed.length ? 1 : 0);
