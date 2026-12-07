// 重复发送的拦截：同一个文件连点两次、刷新后再点、下完又点，都不该再往 aria2 发一份。
//
// 为什么要守：实测同一 URL 发两次会拿到两个 gid —— aria2 那侧结果不糟（写同一路径、
// 最终文件正确、不留副本），但脚本这侧会坏：两个定时器抢同一行进度条，进度跳变；
// 顶部总进度按 fileId 登记，先完成的那条会把还在跑的那条一起摘掉；并发时带宽还占双份。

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

/* ---------- 夹具：只关心「发不发」，其余依赖全部桩掉 ---------- */

const FILE_997 = { fileId: 2092, name: 'Character Anti Censorship', version: '1' };

function makeSendRun(options) {
    const seen = { send: [], statuses: [], watched: [] };
    const sandbox = {
        CFG: { aria2Url: 'http://aria2.local:6800/jsonrpc', aria2BaseDir: '' },
        state: { dlGameId: '5577' },
        DlError: class DlError extends Error {
            constructor(code, message) {
                super(message);
                this.code = code;
            }
        },
        dlLocalDoneLoad: function () { return options.done || {}; },
        dlAria2FileGids: new Map(options.fileGids || []),
        dlStatus: function (text, kind) { seen.statuses.push({ text: text, kind: kind }); },
        resolveWithRetry: async function () { return { url: 'https://files.nexus-cdn.com/5577/997/Character%20Anti%20Censorship%2099%20P-997-1-1778285942.zip', filename: 'Character Anti Censorship 99 P-997-1-1778285942.zip' }; },
        pickGameNameFromDom: function () { return 'Snowbreak'; },
        pickModTitleFromDom: function () { return 'Haru'; },
        archiveFolderPath: function (gameName, modTitle) { return [gameName, modTitle].filter(Boolean).join('/'); },
        pickDownloadFileName: function () { return 'Character Anti Censorship 99 P-997-1-1778285942.zip'; },
        sanitizeFileName: function (name) { return name; },
        dlAria2SenderGet: function () {
            return {
                send: async function (tasks) {
                    seen.send.push(tasks);
                    return ['gid-new'];
                }
            };
        },
        dlWatchAria2Task: function (sender, gid, file, row, displayName) {
            seen.watched.push({ gid: gid, fileId: file && file.fileId, displayName: displayName });
        }
    };
    const ctx = vm.createContext(sandbox);
    vm.runInContext(extractFunction('dlSendToAria2'), ctx, { filename: 'send.js' });
    return {
        run: () => ctx.dlSendToAria2({ modId: '997', domain: 'snowbreak' }, FILE_997, { textContent: '→ aria2', disabled: false }),
        seen
    };
}

/* ---------- 两道拦截 ---------- */

checkTrue('已下载过的文件：不再发给 aria2', () => {
    const run = makeSendRun({ done: { 2092: 1700000000000 } });
    return run.run().then(() => {
        if (run.seen.send.length) throw new Error('已下载过却还发送了');
        if (run.seen.watched.length) throw new Error('没发送却去订阅了');
        const text = run.seen.statuses.map((s) => s.text).join(' / ');
        if (text.indexOf('已下载过') < 0) throw new Error('没说明原因：' + text);
        if (text.indexOf('未重复发送') < 0) throw new Error('没点明「未重复发送」：' + text);
        return text;
    });
});

checkTrue('已在 aria2 下载中的文件：不再发第二份', () => {
    const run = makeSendRun({ fileGids: [['2092', 'gid-running']] });
    return run.run().then(() => {
        if (run.seen.send.length) throw new Error('已在下载中却还发送了');
        const text = run.seen.statuses.map((s) => s.text).join(' / ');
        if (text.indexOf('已在 aria2 下载中') < 0) throw new Error('没说明原因：' + text);
        if (text.indexOf('gid-running') < 0) throw new Error('没把在跑的 gid 说出来：' + text);
        return text;
    });
});

checkTrue('只有别的文件在跑时：这个文件照常发送', () => {
    const run = makeSendRun({ fileGids: [['2091', 'gid-other']] });
    return run.run().then(() => {
        if (run.seen.send.length !== 1) throw new Error('本该发一次，实际 ' + run.seen.send.length + ' 次');
        if (run.seen.watched.length !== 1) throw new Error('发了却没订阅进度');
        if (run.seen.watched[0].gid !== 'gid-new') throw new Error('订阅的不是刚拿到的 gid');
        return '发送 1 次 + 订阅 1 次';
    });
});

checkTrue('没下过也没在跑：正常放行（不误拦）', () => {
    const run = makeSendRun({});
    return run.run().then(() => {
        if (run.seen.send.length !== 1) throw new Error('误拦了正常发送');
        if (run.seen.statuses.some((s) => String(s.kind) === 'warn')) throw new Error('正常发送却写了警告');
        return '正常发送';
    });
});

/* ---------- 索引的登记与清理（源码契约） ---------- */

checkTrue('去重索引在共用订阅函数里登记（认领回来也算「在跑」）', () => {
    const body = extractFunction('dlWatchAria2Task');
    if (body.indexOf('dlAria2FileGids.set(') < 0) throw new Error('订阅时没登记「这个文件在跑」，刷新后认领会漏判');
    if (body.indexOf('String(file.fileId)') < 0) throw new Error('登记用的不是 fileId，和发送前的判断对不上');
    return '订阅即登记';
});

checkTrue('完成与中断都摘掉登记，且只摘自己这条', () => {
    const body = extractFunction('dlWatchAria2Task');
    const clears = body.split('dlAria2FileGids.delete(').length - 1;
    if (clears < 2) throw new Error('完成/中断两条收尾路径没都清（实际 ' + clears + ' 处）');
    if (body.indexOf('dlAria2FileGids.get(fileKey) === key') < 0) throw new Error('删除没比对 gid，会把别的任务的登记一起抹掉');
    return clears + ' 处清理，均比对 gid';
});

checkTrue('图片投递同样去重：投前过滤、成功后登记', () => {
    const body = extractFunction('dlSendImagesToAria2');
    if (body.indexOf('dlAria2ImageUrls.has(') < 0) throw new Error('投递前没查重');
    if (body.indexOf('dlAria2ImageUrls.add(') < 0) throw new Error('投出去后没登记');
    const addAt = body.indexOf('dlAria2ImageUrls.add(');
    const sendAt = body.indexOf('sender.send(');
    if (addAt < sendAt) throw new Error('登记写在发送之前：发送失败也会被记成已投递');
    return '先过滤、发送成功再登记';
});

await Promise.all(pending);

const failed = results.filter((r) => !r.ok);
console.log('\n结果：' + (results.length - failed.length) + '/' + results.length + ' 通过');
process.exit(failed.length ? 1 : 0);
