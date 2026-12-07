// 补记「刷新前没下完、刷新后已经下完」的 aria2 任务：验证挑人、记账、徽章与 rpc 方向。
//
// 为什么要单独立一个：这类任务是**刚从活动列表里消失**的，tellActive 拉不到，
// 只有回看已结束任务才能补到。判据一旦退化成「只认活动任务」，用户就会看到
// 「文件明明下完了，面板上却什么都没有」——这种表现不会报错，只看代码也看不出来。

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

/** 取源码里的常量声明原文；改名或删掉会立刻失败，避免测试悄悄失守 */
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

/* ---------- 夹具：真实的解析函数 + 可观察的桩 ---------- */

const PARSE_NAMES = ['fileNameFromUrl', 'normalizeFileName', 'parseNexusCdnUrl', 'parseNexusFileNameVersion', 'pickFileIdByUrl'];
const STOPPED_KEYS_DECL = extractDeclaration('^    const DL_ARIA2_STOPPED_KEYS = \\[[^\\]]+\\];$', ' aria2 已结束任务字段清单');
const LOOKBACK_DECL = extractDeclaration('^    const DL_ARIA2_FINISHED_LOOKBACK = \\d+;$', ' aria2 回看条数');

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
 * 跑 dlClaimAria2FinishedTasks：rpc 只回放给定任务，记账动作只记录不执行，
 * 这样能只验证「认了谁、有没有补徽章、有没有朝正确方向问」。
 */
function makeFinishedRun(options) {
    const seen = { rpcCalls: [], marked: [], badges: [], statuses: [], rowsAsked: [] };
    const sandbox = {
        URL,
        CFG: { aria2Url: options.aria2Url == null ? 'http://aria2.local:6800/jsonrpc' : options.aria2Url },
        dlAria2SenderGet: function () {
            return {
                rpc: async function (method, params) {
                    seen.rpcCalls.push({ method: method, params: params });
                    if (options.rpcThrows) throw new Error('连不上');
                    return options.tasks || [];
                }
            };
        },
        dlLocalDoneLoad: function () { return options.done || {}; },
        dlPanelRowByIndex: function (index) {
            seen.rowsAsked.push(index);
            return { rowIndex: index };
        },
        markDl: function (fileId) { seen.marked.push(fileId); },
        markPanelRowDownloaded: function (row) { seen.badges.push(row); },
        dlStatus: function (text, kind) { seen.statuses.push({ text: text, kind: kind }); }
    };
    const ctx = vm.createContext(sandbox);
    vm.runInContext(
        [STOPPED_KEYS_DECL, LOOKBACK_DECL]
            .concat(PARSE_NAMES.map(extractFunction))
            .concat([extractFunction('dlClaimAria2FinishedTasks')])
            .join('\n\n'),
        ctx,
        { filename: 'finished.js' }
    );
    return {
        run: (ctxArg, files) => ctx.dlClaimAria2FinishedTasks(
            ctxArg == null ? { mode: 'detail', modId: '997' } : ctxArg,
            files == null ? MOD_997_FILES : files
        ),
        seen
    };
}

/* ---------- 补记 ---------- */

checkTrue('补记：已下完的任务记成已下载并补徽章', () => {
    const run = makeFinishedRun({
        tasks: [{ gid: 'gid-a', status: 'complete', files: [{ uris: [{ uri: URL_REAL.characterV1 }] }] }]
    });
    return run.run().then((result) => {
        if (JSON.stringify(result.marked) !== JSON.stringify([2092])) throw new Error('marked=' + JSON.stringify(result.marked));
        if (run.seen.marked.length !== 1) throw new Error('没调 markDl');
        if (run.seen.badges.length !== 1) throw new Error('没补徽章：' + JSON.stringify(run.seen.badges));
        if (run.seen.rowsAsked[0] !== 1) throw new Error('补徽章问错了行：' + JSON.stringify(run.seen.rowsAsked));
        return 'markDl + 徽章，行序号 1';
    });
});

checkTrue('补记：中断的任务不标（文件可能只写了一半）', () => {
    const run = makeFinishedRun({
        tasks: [
            { gid: 'gid-b', status: 'error', files: [{ uris: [{ uri: URL_REAL.characterV1 }] }] },
            { gid: 'gid-c', status: 'removed', files: [{ uris: [{ uri: URL_REAL.illustrationV2 }] }] }
        ]
    });
    return run.run().then((result) => {
        if (result.marked.length) throw new Error('把中断/删除的标成已下载了');
        if (run.seen.marked.length) throw new Error('不该调 markDl');
        if (run.seen.statuses.length) throw new Error('不该写状态行');
        return '中断与删除都跳过';
    });
});

checkTrue('补记：别的 mod 的任务跳过', () => {
    const run = makeFinishedRun({
        tasks: [{ gid: 'gid-d', status: 'complete', files: [{ uris: [{ uri: URL_REAL.nita }] }] }]
    });
    return run.run().then((result) => {
        if (result.marked.length) throw new Error('认了别的 mod 的任务');
        if (result.skipped[0].reason !== '不属于当前 mod') throw new Error('跳过原因：' + JSON.stringify(result.skipped));
        return '跳过：' + result.skipped[0].reason;
    });
});

checkTrue('补记：图片直链这类认不出文件的任务跳过', () => {
    const run = makeFinishedRun({
        tasks: [{ gid: 'gid-e', status: 'complete', files: [{ uris: [{ uri: URL_REAL.image }] }] }]
    });
    return run.run().then((result) => {
        if (result.marked.length) throw new Error('认了图片任务');
        if (result.skipped[0].reason !== '不是 N 网 CDN 直链') throw new Error('跳过原因：' + JSON.stringify(result.skipped));
        return '跳过：' + result.skipped[0].reason;
    });
});

checkTrue('补记：已经在本地记录里的不重复记（只报 already）', () => {
    const run = makeFinishedRun({
        done: { 2092: 1700000000000 },
        tasks: [{ gid: 'gid-f', status: 'complete', files: [{ uris: [{ uri: URL_REAL.characterV1 }] }] }]
    });
    return run.run().then((result) => {
        if (result.marked.length) throw new Error('重复记了已下载的文件');
        if (JSON.stringify(result.already) !== JSON.stringify([2092])) throw new Error('already=' + JSON.stringify(result.already));
        if (run.seen.badges.length) throw new Error('已记账的还补徽章');
        return '跳过并计入 already';
    });
});

checkTrue('补记：同一个文件出现两条记录只记一次', () => {
    const run = makeFinishedRun({
        tasks: [
            { gid: 'gid-g', status: 'complete', files: [{ uris: [{ uri: URL_REAL.characterV1 }] }] },
            { gid: 'gid-h', status: 'complete', files: [{ uris: [{ uri: URL_REAL.characterV1 }] }] }
        ]
    });
    return run.run().then((result) => {
        if (result.marked.length !== 1) throw new Error('同一个文件被记了多次：' + JSON.stringify(result.marked));
        return '只记 1 次';
    });
});

checkTrue('补记：连不上 aria2 时静默返回', () => {
    const run = makeFinishedRun({ rpcThrows: true });
    return run.run().then((result) => {
        if (result.marked.length || result.skipped.length) throw new Error('连不上却动了状态');
        if (run.seen.statuses.length) throw new Error('连不上还往状态行写东西');
        return '静默跳过';
    });
});

checkTrue('补记：没配 aria2 地址时连 rpc 都不发', () => {
    const run = makeFinishedRun({ aria2Url: '', tasks: [{ gid: 'gid-i', status: 'complete', files: [{ uris: [{ uri: URL_REAL.characterV1 }] }] }] });
    return run.run().then(() => {
        if (run.seen.rpcCalls.length) throw new Error('没配地址却发了 rpc');
        return '0 次 rpc';
    });
});

checkTrue('补记：不在详情页（没有文件列表）时不动', () => {
    const run = makeFinishedRun({ tasks: [{ gid: 'gid-j', status: 'complete', files: [{ uris: [{ uri: URL_REAL.characterV1 }] }] }] });
    return run.run({ mode: 'list' }).then(() => {
        if (run.seen.rpcCalls.length) throw new Error('列表页也发了 rpc');
        return '0 次 rpc';
    });
});

/* ---------- rpc 方向与字段（契约） ---------- */

checkTrue('补记：向「最近」这批问，offset 必须是负数', () => {
    const run = makeFinishedRun({ tasks: [] });
    return run.run().then(() => {
        const call = run.seen.rpcCalls.filter((c) => c.method === 'aria2.tellStopped')[0];
        if (!call) throw new Error('没发 tellStopped');
        const offset = call.params[0];
        if (!(offset < 0)) throw new Error('offset 不是负数（写成 0 会拿到最老的记录）：' + offset);
        return 'offset=' + offset;
    });
});

checkTrue('补记：只要状态与文件，不要字节数与速度', () => {
    const body = extractFunction('dlClaimAria2FinishedTasks');
    if (body.indexOf('DL_ARIA2_STOPPED_KEYS') < 0) throw new Error('没用共享的字段清单，可能又写了一份');
    const keys = /const DL_ARIA2_STOPPED_KEYS = \[([^\]]+)\]/.exec(source)[1];
    ['gid', 'status', 'files'].forEach((key) => {
        if (keys.indexOf("'" + key + "'") < 0) throw new Error('字段清单缺 ' + key);
    });
    return '复用 DL_ARIA2_STOPPED_KEYS';
});

checkTrue('补记不复用自制解析（源码里必须出现两个现成函数）', () => {
    const body = extractFunction('dlClaimAria2FinishedTasks');
    const required = ['parseNexusCdnUrl(', 'pickFileIdByUrl(', 'dlLocalDoneLoad(', 'markDl(', 'markPanelRowDownloaded('];
    const missing = required.filter((key) => body.indexOf(key) < 0);
    if (missing.length) throw new Error('没用到：' + missing.join('、'));
    return required.length + ' 处复用';
});

/* ---------- 手动回填的 offset 方向 ---------- */

checkTrue('回填：从「总数 - 上限」开始取，不会漏掉最新那批', () => {
    const body = extractFunction('dlBackfillFromAria2');
    if (body.indexOf('tellStopped') < 0) throw new Error('回填没调 tellStopped');
    if (body.indexOf('numStopped') < 0) throw new Error('没问历史总条数，无法定位最近的一批');
    if (/tellStopped', \[\s*0\s*,/.test(body)) throw new Error("tellStopped 的 offset 又写回 0 了（0 是最早那条）");
    if (body.indexOf('backfillStart') < 0) throw new Error('没有回填起点变量');
    return '起点按 numStopped 计算';
});

checkTrue('回填：拿不到总条数时退回从头取，不抛错', () => {
    const body = extractFunction('dlBackfillFromAria2');
    if (!/catch\s*\(/.test(body)) throw new Error('getGlobalStat 失败没有兜底');
    if (body.indexOf('Math.max(0,') < 0) throw new Error('起点没有夹到 0 以上');
    return '有兜底且起点非负';
});

/* ---------- 合集面板的「已下载 N 个」 ---------- */

checkTrue('合集副标题：算进已下载个数，一个都没下过时不写多余的话', () => {
    // 合集页没有逐文件的行，用户只能靠这行判断「这个合集还差几个」，
    // 所以文案本身要真跑一遍看输出，不能只断言源码里调了这个函数
    function makeSubText(queue, doneMap) {
        const el = { textContent: '' };
        const ctx = vm.createContext({
            $: function () { return el; },
            state: { dlQueue: queue },
            dlLocalDoneLoad: function () { return doneMap; }
        });
        vm.runInContext(extractFunction('refreshCollectionSubText'), ctx);
        ctx.refreshCollectionSubText();
        return el.textContent;
    }
    const queue = [
        { fileId: 2091, optional: false },
        { fileId: 2092, optional: false },
        { fileId: 2101, optional: true }
    ];
    const none = makeSubText(queue, {});
    if (none !== '3 个文件（必装 2 / 可选 1）') throw new Error('没下过时文案不对：' + none);
    const some = makeSubText(queue, { 2092: 1700000000000, 2101: 1700000000001 });
    if (some !== '3 个文件（必装 2 / 可选 1），已下载 2 个') throw new Error('已下载文案不对：' + some);
    return none + '  →  ' + some;
});

await Promise.all(pending);

const failed = results.filter((r) => !r.ok);
console.log('\n结果：' + (results.length - failed.length) + '/' + results.length + ' 通过');
process.exit(failed.length ? 1 : 0);
