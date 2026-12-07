/**
 * aria2「刷新后认领」与「总进度标来源」测试。
 *
 * 这两块都属于「看着能用、坏起来没提示」的类型：
 *   - 认领：认错了 mod 会往别的文件行挂进度条；认领不成功用户只觉得「刷新后进度没了」，
 *     分不清是 aria2 没在跑还是脚本没接上。
 *   - 来源标注：括号里写错人数不会报错，只是信息错，而它恰恰是用来判断「该盯哪边」的。
 *
 * 所以这里不停留在源码契约，而是把真实函数放进 vm，用桩跑出可断言的行为：
 * 认领匹配哪几条、同一个 gid 会不会重复订阅、进度回调有没有偷偷写状态行、
 * 顶部摘要到底拼出什么字符串。
 *
 * 运行：node test/test-aria2-claim.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, '..', 'nexus-mods-plus.user.js'), 'utf8');

function extractFunction(name) {
    const asyncMarker = 'async function ' + name + '(';
    const asyncAt = source.indexOf(asyncMarker);
    const start = asyncAt >= 0 ? asyncAt : source.indexOf('function ' + name + '(');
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

/** 源码里那条订阅表声明；改名就立即失败，避免测试悄悄失守 */
function extractDeclaration(pattern, describe) {
    const matched = new RegExp(pattern, 'm').exec(source);
    if (!matched) throw new Error('源码里找不到' + describe + '（改动了命名？同步更新测试）');
    return matched[0].trim();
}

const results = [];
function record(name, ok, detail) {
    results.push({ name, ok });
    console.log((ok ? '✅ ' : '❌ ') + name + (detail ? ' — ' + detail : ''));
}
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
function check(name, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    record(name, ok);
    if (!ok) console.log('   实际: ' + JSON.stringify(actual) + '\n   期望: ' + JSON.stringify(expected));
}

/* ---------- 夹具：真实的解析函数 + 可观察的桩 ---------- */

const PARSE_NAMES = ['fileNameFromUrl', 'normalizeFileName', 'parseNexusCdnUrl', 'parseNexusFileNameVersion', 'pickFileIdByUrl'];
const WATCHED_DECL = extractDeclaration('^    const dlAria2Watched = new Map\\(\\);$', ' aria2 订阅表声明');
// 反查表：文件 → 正在跑的 gid。订阅函数往里登记，发送前的重复判断读它
const FILE_GIDS_DECL = extractDeclaration('^    const dlAria2FileGids = new Map\\(\\);$', ' 文件→gid 反查表声明');

const URL_REAL = {
    characterV1: 'https://files.nexus-cdn.com/5577/997/Character%20Anti%20Censorship%2099%20P-997-1-1778285942.zip?md5=x&expires=1&user_id=1',
    illustrationV2: 'https://files.nexus-cdn.com/5577/997/Illustration%20Anti%20Censorship-997-2-1778351423.zip?md5=y&expires=1&user_id=1',
    nita: 'https://files.nexus-cdn.com/5577/909/nita%20base-909-1-0-1765457006.7z?md5=z&expires=1&user_id=1',
    image: 'https://staticdelivery.nexusmods.com/images/5477/2039146-1765283692.png'
};

const MOD_997_FILES = [
    { fileId: 2091, name: 'Mods', version: '1', uri: 'Mods-997-1-1778282471.zip' },
    { fileId: 2092, name: 'Character Anti Censorship', version: '1', uri: 'Character Anti Censorship 99 P-997-1-1778285942.zip' },
    { fileId: 2101, name: 'Illustration Anti Censorship', version: '2', uri: 'Illustration Anti Censorship-997-2-1778351423.zip' }
];

/**
 * 跑 dlWatchAria2Task：进度回调里的每个动作都记下来，
 * 这样能断言「下载中不写状态行」这类只体现在行为上的要求。
 */
function makeWatchRun() {
    const seen = { statuses: [], tracked: [], untracked: [], marked: [], badges: [], rowStart: 0, rowUpdates: [], rowFinish: 0 };
    const stops = [];
    const sandbox = {
        URL,
        rowProgressUi: function () {
            return {
                start: function () { seen.rowStart++; },
                update: function (p) { seen.rowUpdates.push(p); },
                finish: function () { seen.rowFinish++; }
            };
        },
        trackDownloadProgress: function (fileId, loaded, total, source) {
            seen.tracked.push({ fileId: fileId, loaded: loaded, total: total, source: source });
        },
        untrackDownloadProgress: function (fileId) { seen.untracked.push(fileId); },
        markDl: function (fileId) { seen.marked.push(fileId); },
        markPanelRowDownloaded: function (target) { seen.badges.push(target); },
        dlStatus: function (text, kind) { seen.statuses.push({ text: text, kind: kind }); },
        fmtSpeed: function () { return ''; },
        fmtSize: function (n) { return String(n) + 'B'; }
    };
    const ctx = vm.createContext(sandbox);
    vm.runInContext(FILE_GIDS_DECL + '\n' + WATCHED_DECL + '\n' + extractFunction('dlWatchAria2Task'), ctx, { filename: 'watch.js' });
    const sender = {
        watch: function (gid, onUpdate) {
            const stop = function () { stops.push(gid); };
            seen.lastOnUpdate = onUpdate;
            seen.watchCalls = (seen.watchCalls || 0) + 1;
            return stop;
        }
    };
    // const 声明在 vm 的全局词法作用域里，不挂到 context 对象上，
    // 只能再跑一句表达式读出来
    const watchedSize = () => vm.runInContext('dlAria2Watched.size', ctx);
    return { ctx, sender, seen, stops, watchedSize };
}

const MOD_997_URLS = MOD_997_FILES.map((f) => f.uri);

/**
 * 跑 dlClaimAria2ActiveTasks：tellActive 的返回换成给定任务，
 * 订阅动作只记不跑，这样能只验证「认领了谁」。
 */
function makeClaimRun(options) {
    const seen = { watched: [], marked: [], badges: [], statuses: [], rpcCalls: [] };
    const sandbox = {
        URL,
        CFG: { aria2Url: options.aria2Url == null ? 'http://aria2.local:6800/jsonrpc' : options.aria2Url },
        DL_ARIA2_ACTIVE_KEYS: ['gid', 'status', 'files'],
        dlAria2SenderGet: function () {
            return {
                rpc: async function (method, params) {
                    seen.rpcCalls.push(method);
                    if (options.rpcThrows) throw new Error('连不上');
                    return options.tasks || [];
                }
            };
        },
        dlWatchAria2Task: function (sender, gid, file, row, displayName) {
            seen.watched.push({ gid: gid, fileId: file && file.fileId, displayName: displayName, row: row });
        },
        dlPanelRowByIndex: function (index) { return { rowIndex: index }; },
        markDl: function (fileId) { seen.marked.push(fileId); },
        markPanelRowDownloaded: function (row) { seen.badges.push(row); },
        dlStatus: function (text, kind) { seen.statuses.push({ text: text, kind: kind }); }
    };
    const ctx = vm.createContext(sandbox);
    vm.runInContext(
        ['fileNameFromUrl', 'normalizeFileName', 'parseNexusCdnUrl', 'parseNexusFileNameVersion', 'pickFileIdByUrl']
            .map(extractFunction).join('\n\n') + '\n' + extractFunction('dlClaimAria2ActiveTasks'),
        ctx,
        { filename: 'claim.js' }
    );
    return {
        run: (ctxArg, files) => ctx.dlClaimAria2ActiveTasks(ctxArg == null ? { mode: 'detail', modId: '997' } : ctxArg, files == null ? MOD_997_FILES : files),
        seen
    };
}

/* ---------- 订阅：同一 gid 不叠加、进度不刷状态行、完工补徽章 ---------- */

checkTrue('订阅：第一次订阅会启动行内进度、登记总进度（来源 aria2）', () => {
    const run = makeWatchRun();
    run.ctx.dlWatchAria2Task(run.sender, 'gid-1', { fileId: 2092 }, { rowIndex: 1 }, 'abc.zip');
    const tracked = run.seen.tracked[0];
    if (run.seen.rowStart !== 1) throw new Error('行内进度没启动');
    if (!tracked || tracked.source !== 'aria2') throw new Error('总进度登记来源不是 aria2：' + JSON.stringify(tracked));
    return 'start + track(aria2)';
});

checkTrue('订阅：同一个 gid 再订阅会先摘掉旧订阅（刷新多次不叠加定时器）', () => {
    const run = makeWatchRun();
    run.ctx.dlWatchAria2Task(run.sender, 'gid-9', { fileId: 2092 }, null, 'a.zip');
    run.ctx.dlWatchAria2Task(run.sender, 'gid-9', { fileId: 2092 }, null, 'a.zip');
    if (run.stops.length !== 1) throw new Error('旧订阅没被停掉，停了 ' + run.stops.length + ' 次');
    if (run.seen.watchCalls !== 2) throw new Error('watch 调用次数 ' + run.seen.watchCalls);
    if (run.watchedSize() !== 1) throw new Error('订阅表里有 ' + run.watchedSize() + ' 条，应只 1 条');
    return '旧订阅已停、表里 1 条';
});

checkTrue('订阅：下载中只喂行内进度与总进度，不往状态行刷百分比', () => {
    const run = makeWatchRun();
    run.ctx.dlWatchAria2Task(run.sender, 'gid-2', { fileId: 2092 }, null, 'a.zip');
    run.seen.lastOnUpdate({ status: 'active', completed: 100, total: 400, percent: 25, speed: 1000 });
    run.seen.lastOnUpdate({ status: 'active', completed: 200, total: 400, percent: 50, speed: 1000 });
    if (run.seen.statuses.length) {
        throw new Error('下载中写了状态行：' + JSON.stringify(run.seen.statuses));
    }
    if (run.seen.rowUpdates.length !== 2) throw new Error('行内进度没更新');
    const lastTrack = run.seen.tracked[run.seen.tracked.length - 1];
    if (lastTrack.loaded !== 200 || lastTrack.source !== 'aria2') throw new Error('总进度没跟着走：' + JSON.stringify(lastTrack));
    return '2 次进度、0 条状态行';
});

checkTrue('订阅：完工时补徽章、摘掉总进度、只留一句完成提示', () => {
    const run = makeWatchRun();
    run.ctx.dlWatchAria2Task(run.sender, 'gid-3', { fileId: 2101 }, null, 'done.zip');
    run.seen.lastOnUpdate({ status: 'complete', completed: 400, total: 400 });
    if (JSON.stringify(run.seen.marked) !== JSON.stringify([2101])) throw new Error('markDl 没调：' + JSON.stringify(run.seen.marked));
    if (run.seen.badges.length !== 1) throw new Error('徽章没补（markPanelRowDownloaded）');
    if (JSON.stringify(run.seen.untracked) !== JSON.stringify([2101])) throw new Error('总进度没摘掉');
    if (run.seen.statuses.length !== 1 || run.seen.statuses[0].text.indexOf('aria2 已完成') < 0) {
        throw new Error('完成提示不对：' + JSON.stringify(run.seen.statuses));
    }
    if (run.watchedSize() !== 0) throw new Error('完工后订阅表没清空');
    return 'markDl + 徽章 + untrack + 一句提示';
});

checkTrue('订阅：中断时留一句中断原因并摘掉总进度', () => {
    const run = makeWatchRun();
    run.ctx.dlWatchAria2Task(run.sender, 'gid-4', { fileId: 2092 }, null, 'b.zip');
    run.seen.lastOnUpdate({ status: 'error', errorMessage: '磁盘已满' });
    if (run.seen.statuses.length !== 1 || run.seen.statuses[0].text.indexOf('磁盘已满') < 0) {
        throw new Error('中断提示不对：' + JSON.stringify(run.seen.statuses));
    }
    if (run.seen.untracked.length !== 1) throw new Error('中断后总进度没摘掉');
    if (run.seen.marked.length) throw new Error('中断不该标已下载');
    return '中断提示 + untrack';
});

/* ---------- 认领 ---------- */

checkTrue('认领：当前 mod 的活动任务会订阅回来（复用解析与匹配）', () => {
    const run = makeClaimRun({
        tasks: [{ gid: 'gid-a', status: 'active', files: [{ uris: [{ uri: URL_REAL.characterV1 }] }] }]
    });
    return run.run().then((result) => {
        if (result.claimed.length !== 1) throw new Error('claimed=' + JSON.stringify(result));
        if (result.claimed[0].fileId !== 2092) throw new Error('认到的 fileId 不对：' + result.claimed[0].fileId);
        if (run.seen.watched.length !== 1 || run.seen.watched[0].gid !== 'gid-a') throw new Error('没订阅回来');
        return 'claimed 2092，watch 1 次';
    });
});

checkTrue('认领：已完成的任务走 markDl + 补徽章，不订阅', () => {
    const run = makeClaimRun({
        tasks: [{ gid: 'gid-b', status: 'complete', files: [{ uris: [{ uri: URL_REAL.illustrationV2 }] }] }]
    });
    return run.run().then((result) => {
        if (JSON.stringify(run.seen.marked) !== JSON.stringify([2101])) throw new Error('markDl=' + JSON.stringify(run.seen.marked));
        if (run.seen.badges.length !== 1) throw new Error('徽章没补');
        if (run.seen.watched.length !== 0) throw new Error('已完成的任务不该再订阅');
        if (result.claimed[0].status !== 'complete') throw new Error('状态没记下来');
        return 'markDl + 徽章，不订阅';
    });
});

checkTrue('认领：别的 mod 的任务不认领（跳过原因可查）', () => {
    const run = makeClaimRun({
        tasks: [{ gid: 'gid-c', status: 'active', files: [{ uris: [{ uri: URL_REAL.nita }] }] }]
    });
    return run.run().then((result) => {
        if (result.claimed.length !== 0) throw new Error('认领了别的 mod 的任务');
        if (result.skipped[0].reason !== '不属于当前 mod') throw new Error('跳过原因：' + JSON.stringify(result.skipped));
        if (run.seen.watched.length) throw new Error('不该订阅');
        return '跳过：' + result.skipped[0].reason;
    });
});

checkTrue('认领：图片直链这类认不出文件的任务跳过', () => {
    const run = makeClaimRun({
        tasks: [{ gid: 'gid-d', status: 'active', files: [{ uris: [{ uri: URL_REAL.image }] }] }]
    });
    return run.run().then((result) => {
        if (result.claimed.length !== 0) throw new Error('认领了图片任务');
        if (result.skipped[0].reason !== '不是 N 网 CDN 直链') throw new Error('跳过原因：' + JSON.stringify(result.skipped));
        return '跳过：' + result.skipped[0].reason;
    });
});

checkTrue('认领：对不上文件列表的任务跳过（不硬猜行）', () => {
    const run = makeClaimRun({
        tasks: [{ gid: 'gid-e', status: 'active', files: [{ uris: [{ uri: URL_REAL.characterV1 }] }] }]
    });
    return run.run({ mode: 'detail', modId: '997' }, [{ fileId: 9999, name: '别的文件', version: '1', uri: 'other.zip' }]).then((result) => {
        if (result.claimed.length !== 0) throw new Error('认领了列表里没有的文件');
        if (!result.skipped.length) throw new Error('没记跳过原因');
        return '跳过：' + result.skipped[0].reason;
    });
});

checkTrue('认领：aria2 连不上时静默返回，不抛错也不写状态行', () => {
    const run = makeClaimRun({ rpcThrows: true });
    return run.run().then((result) => {
        if (result.claimed.length || result.skipped.length) throw new Error('连不上却动了状态');
        if (run.seen.statuses.length) throw new Error('连不上还往状态行写东西：' + JSON.stringify(run.seen.statuses));
        return '静默跳过';
    });
});

checkTrue('认领：没配 aria2 地址时直接返回（连 rpc 都不发）', () => {
    const run = makeClaimRun({ aria2Url: '', tasks: [{ gid: 'gid-f', status: 'active', files: [{ uris: [{ uri: URL_REAL.characterV1 }] }] }] });
    return run.run().then(() => {
        if (run.seen.rpcCalls.length) throw new Error('没配地址却发了 rpc');
        return '0 次 rpc';
    });
});

checkTrue('认领：只在认到了任务时写一句汇总，避免刷状态行', () => {
    const empty = makeClaimRun({ tasks: [] });
    const one = makeClaimRun({ tasks: [{ gid: 'gid-g', status: 'active', files: [{ uris: [{ uri: URL_REAL.characterV1 }] }] }] });
    return empty.run().then(() => {
        if (empty.seen.statuses.length) throw new Error('没事可认领也写了状态行：' + JSON.stringify(empty.seen.statuses));
        return one.run().then(() => {
            if (one.seen.statuses.length !== 1 || one.seen.statuses[0].text.indexOf('已恢复 1 个') < 0) {
                throw new Error('汇总不对：' + JSON.stringify(one.seen.statuses));
            }
            return one.seen.statuses[0].text;
        });
    });
});

/* ---------- 总进度：来源分组的文案 ---------- */

/**
 * 跑 trackDownloadProgress / refreshTotalProgress：
 * document 换成只认两个节点的桩，断言最终拼出来的那行摘要。
 */
function makeTotalProgressRun() {
    const wrap = { hidden: false, querySelector: function () { return { style: {} }; } };
    const textEl = { textContent: '' };
    const sandbox = {
        dlActiveDownloads: new Map(),
        dlLastTotalLoaded: -1,
        dlTotalMeter: { push: function () { return 0; } },
        document: {
            getElementById: function (id) {
                if (id === 'nme-dl-total') return wrap;
                if (id === 'nme-dl-total-text') return textEl;
                return null;
            }
        },
        fmtSize: function (n) { return String(n) + 'B'; },
        fmtSpeed: function () { return ''; },
        paintProgressBar: function () {},
        progressHue: function () { return 'hsl(0,0%,0%)'; }
    };
    const ctx = vm.createContext(sandbox);
    vm.runInContext(
        extractFunction('refreshTotalProgress') + '\n' +
        extractFunction('trackDownloadProgress') + '\n' +
        extractFunction('untrackDownloadProgress'),
        ctx,
        { filename: 'total.js' }
    );
    return { ctx, wrap, text: () => textEl.textContent };
}

checkTrue('总进度：两种来源都有时拆开写', () => {
    const run = makeTotalProgressRun();
    run.ctx.trackDownloadProgress(1, 10, 20);
    run.ctx.trackDownloadProgress(2, 10, 20, 'aria2');
    run.ctx.trackDownloadProgress(3, 5, 20);
    const text = run.text();
    if (text.indexOf('总进度 3 个文件（2 浏览器 · 1 aria2）') < 0) throw new Error(text);
    return text;
});

checkTrue('总进度：只有浏览器时不写「0 aria2」', () => {
    const run = makeTotalProgressRun();
    run.ctx.trackDownloadProgress(1, 10, 20);
    run.ctx.trackDownloadProgress(2, 10, 20);
    const text = run.text();
    if (text.indexOf('总进度 2 个文件（浏览器）') < 0) throw new Error(text);
    return text;
});

checkTrue('总进度：只有 aria2 时只写 aria2', () => {
    const run = makeTotalProgressRun();
    run.ctx.trackDownloadProgress(1, 10, 20, 'aria2');
    const text = run.text();
    if (text.indexOf('总进度 1 个文件（aria2）') < 0) throw new Error(text);
    return text;
});

checkTrue('总进度：第 4 参可空，旧调用点按浏览器算', () => {
    const run = makeTotalProgressRun();
    run.ctx.trackDownloadProgress(1, 10, 20);
    const item = run.ctx.dlActiveDownloads.get('1');
    if (item.source !== 'browser') throw new Error('来源默认值不对：' + JSON.stringify(item));
    return '默认 browser';
});

checkTrue('总进度：没有下载在跑时收起整条', () => {
    const run = makeTotalProgressRun();
    run.ctx.trackDownloadProgress(1, 10, 20);
    run.ctx.untrackDownloadProgress(1);
    if (run.wrap.hidden !== true) throw new Error('没有进行中的下载却没收起');
    return '已收起';
});

/* ---------- 复用契约 ---------- */

checkTrue('认领不复用自制解析（源码里必须出现两个现成函数）', () => {
    const body = extractFunction('dlClaimAria2ActiveTasks');
    const required = ['parseNexusCdnUrl(', 'pickFileIdByUrl(', 'dlWatchAria2Task('];
    const missing = required.filter((key) => body.indexOf(key) < 0);
    if (missing.length) throw new Error('没用到：' + missing.join('、'));
    return required.length + ' 处复用';
});

checkTrue('认领与发送共用同一订阅表（同一个 gid 全脚本只有一处订阅）', () => {
    if (!WATCHED_DECL) throw new Error('订阅表缺失');
    const sendBody = extractFunction('dlSendToAria2');
    if (sendBody.indexOf('sender.watch(') >= 0) throw new Error('发送里还留着内联 watch');
    return '共用 dlAria2Watched';
});

await Promise.all(pending);

const failed = results.filter((r) => !r.ok);
console.log('\n结果：' + (results.length - failed.length) + '/' + results.length + ' 通过');
process.exit(failed.length ? 1 : 0);
