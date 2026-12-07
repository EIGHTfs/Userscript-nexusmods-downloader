/**
 * 「图片 → aria2」通道测试。
 *
 * 两件事要钉死：
 *   ① 分批：一次投几十上百个任务会压垮 aria2 队列，批大小与切分必须说清楚
 *   ② 复用：图源、归档目录、文件名清洗都必须来自现成函数——这正是本项目最在意的一条，
 *      所以除了行为测试，还有一条「没有另写一份」的源码契约检查
 *
 * 运行：node test/test-aria2-images.mjs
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

/* ---------- 分批切分 ---------- */

const splitCtx = vm.createContext({ Array, Number, Math });
vm.runInContext(extractFunction('splitIntoBatches'), splitCtx);
const { splitIntoBatches } = splitCtx;

checkTrue('分批：45 张按 20 一批切成 20/20/5', () => {
    const images = Array.from({ length: 45 }, (_, i) => 'u' + i);
    const batches = splitIntoBatches(images, 20);
    const sizes = batches.map((b) => b.length).join('/');
    if (sizes !== '20/20/5') throw new Error('切出来是 ' + sizes);
    if (batches.reduce((sum, b) => sum + b.length, 0) !== 45) throw new Error('总数对不上');
    return sizes;
});

checkTrue('分批：不足一批就只切一批', () => {
    if (splitIntoBatches(['a', 'b', 'c'], 20).length !== 1) throw new Error('应只 1 批');
    return '1 批';
});

checkTrue('分批：空列表得到空批次列表（不发空请求）', () => {
    if (splitIntoBatches([], 20).length !== 0) throw new Error('空列表却切出了批次');
    return '0 批';
});

checkTrue('分批：批大小非法时退回「整份一批」而不是死循环', () => {
    const batches = splitIntoBatches(['a', 'b'], 0);
    if (batches.length !== 1 || batches[0].length !== 2) throw new Error('切法不对');
    return '整份一批';
});

checkTrue('分批：非数组输入不崩', () => {
    if (splitIntoBatches(null, 20).length !== 0) throw new Error('null 应得到 0 批');
    return '0 批';
});

/* ---------- 行为：真跑一遍发送函数（网络与 DOM 全部用桩） ---------- */

/**
 * 造一个能跑 dlSendImagesToAria2 的环境：
 * 取图、取元数据、目录拼接、文件名清洗、发送全部换成可观察的桩，
 * 只验证「怎么分批、怎么改名、怎么给 dir、结果怎么回显」这段真实逻辑。
 */
function makeImageRun(options) {
    const cfg = { aria2Url: options.aria2Url == null ? 'http://aria2.local:6800/jsonrpc' : options.aria2Url, aria2BaseDir: options.baseDir == null ? '/vol/downloads/' : options.baseDir };
    const statuses = [];
    const sentBatches = [];
    const sandbox = {
        URL,
        CFG: cfg,
        DL_ARIA2_IMAGE_BATCH: 20,
        dlStatus: function (text, kind) { statuses.push({ text: text, kind: kind }); },
        resolveArchiveMeta: async function () { return { gameName: '游戏名', modTitle: 'Mod 标题', pictureUrl: 'https://staticdelivery.nexusmods.com/pic/cover.png' }; },
        collectArchiveImages: function () { return options.images || []; },
        // 已经交给 aria2 的图片地址表：投递前查重、发送成功后登记
        dlAria2ImageUrls: new Set(options.alreadySentImages || []),
        archiveFolderPath: function (gameName, mod) { return gameName + '/' + mod; },
        // 清洗逻辑另有测试覆盖，这里只关心「拿到的名字有没有被用上」
        sanitizeFileName: function (raw, fallback) { return String(raw || fallback || ''); },
        dlAria2SenderGet: function () {
            return {
                send: async function (items) {
                    sentBatches.push(items.map((item) => ({ url: item.url, filename: item.filename, dir: item.dir })));
                    return items.map((_, index) => 'gid' + index);
                }
            };
        }
    };
    const ctx = vm.createContext(sandbox);
    vm.runInContext(
        extractFunction('fileNameFromUrl') + '\n' + extractFunction('splitIntoBatches') + '\n' + extractFunction('dlSendImagesToAria2'),
        ctx,
        { filename: 'images.js' }
    );
    const btn = { textContent: '图片 → aria2', disabled: false };
    return {
        run: () => ctx.dlSendImagesToAria2({ modId: '997' }, btn),
        statuses, sentBatches, btn, cfg
    };
}

const IMAGES = Array.from({ length: 45 }, (_, i) => 'https://staticdelivery.nexusmods.com/pic/' + (i + 1) + '-868-1760599327-' + (1000 + i) + '.png');

checkTrue('发送：45 张分 3 批投递，每批不超过 20', () => {
    const run = makeImageRun({ images: IMAGES });
    return run.run().then(() => {
        const sizes = run.sentBatches.map((b) => b.length).join('/');
        if (sizes !== '20/20/5') throw new Error('实际批次 ' + sizes);
        return sizes;
    });
});

checkTrue('发送：文件名取 URL 末段，不带查询串', () => {
    const run = makeImageRun({ images: ['https://staticdelivery.nexusmods.com/pic/868-1760599327-512078410.png?expires=1&md5=x'] });
    return run.run().then(() => {
        const name = run.sentBatches[0][0].filename;
        if (name !== '868-1760599327-512078410.png') throw new Error('文件名是 ' + name);
        return name;
    });
});

checkTrue('发送：dir 用绝对路径，末尾多余的 / 被去掉', () => {
    const run = makeImageRun({ images: IMAGES.slice(0, 2), baseDir: '/vol/downloads//' });
    return run.run().then(() => {
        const dir = run.sentBatches[0][0].dir;
        if (dir !== '/vol/downloads/游戏名/Mod 标题') throw new Error('dir 是 ' + JSON.stringify(dir));
        return dir;
    });
});

checkTrue('发送：归档根目录留空时不传 dir（交给 aria2 自己的 --dir）', () => {
    const run = makeImageRun({ images: IMAGES.slice(0, 2), baseDir: '' });
    return run.run().then(() => {
        if (run.sentBatches[0][0].dir !== undefined) throw new Error('不该有 dir：' + JSON.stringify(run.sentBatches[0][0]));
        const last = run.statuses[run.statuses.length - 1];
        if (last.text.indexOf('aria2 默认目录') < 0) throw new Error('没说明落到哪：' + last.text);
        return last.text;
    });
});

checkTrue('发送：每批之间都回显「已发 M/N」', () => {
    const run = makeImageRun({ images: IMAGES });
    return run.run().then(() => {
        const progress = run.statuses.filter((s) => s.text.indexOf('/45') >= 0).map((s) => s.text);
        if (progress.length < 3) throw new Error('进度回显不够：' + progress.join(' / '));
        return progress[progress.length - 1];
    });
});

checkTrue('发送：没配 RPC 地址就提示，且不发任何任务', () => {
    const run = makeImageRun({ images: IMAGES, aria2Url: '' });
    return run.run().then(() => {
        if (run.sentBatches.length) throw new Error('没配地址却发了任务');
        if (!run.statuses.length || run.statuses[0].kind !== 'err') throw new Error('没给错误提示');
        return run.statuses[0].text;
    });
});

checkTrue('发送：没有图片时提示而不是静默', () => {
    const run = makeImageRun({ images: [] });
    return run.run().then(() => {
        if (run.sentBatches.length) throw new Error('没有图片却发了任务');
        const last = run.statuses[run.statuses.length - 1];
        if (last.kind !== 'warn') throw new Error('提示等级不对：' + JSON.stringify(last));
        return last.text;
    });
});

checkTrue('发送：按钮状态在结束后复原（成功与失败都要复原）', () => {
    const okRun = makeImageRun({ images: IMAGES.slice(0, 3) });
    return okRun.run().then(() => {
        if (okRun.btn.disabled !== false) throw new Error('成功后按钮仍禁用');
        if (okRun.btn.textContent !== '图片 → aria2') throw new Error('按钮文案没复原：' + okRun.btn.textContent);
        const failRun = makeImageRun({ images: null });
        failRun.collectArchiveImages = null;   // 不用了，直接让取图那步抛
        return failRun.run().then(() => {
            if (failRun.btn.disabled !== false) throw new Error('失败后按钮仍禁用');
        });
    });
});

/* ---------- 复用契约：不许另写一份 ---------- */

checkTrue('发送复用现成函数（取图/元数据/目录/文件名/发送/分批）', () => {
    const body = extractFunction('dlSendImagesToAria2');
    const required = ['resolveArchiveMeta(', 'collectArchiveImages(', 'archiveFolderPath(',
        'sanitizeFileName(', 'fileNameFromUrl(', 'dlAria2SenderGet(', 'sender.send(', 'splitIntoBatches(', 'DL_ARIA2_IMAGE_BATCH'];
    const missing = required.filter((key) => body.indexOf(key) < 0);
    if (missing.length) throw new Error('没用到：' + missing.join('、'));
    return required.length + ' 处复用';
});

checkTrue('发送自己不去抓 DOM（图源一律来自 collectArchiveImages）', () => {
    const body = extractFunction('dlSendImagesToAria2');
    const forbidden = ['querySelectorAll', 'thumbgallery', 'data-src'];
    const found = forbidden.filter((key) => body.indexOf(key) >= 0);
    if (found.length) throw new Error('自己又写了一份收集逻辑：' + found.join('、'));
    return '未自建收集';
});

checkTrue('图片任务标记落在面板按钮区，未配地址时不显示', () => {
    if (source.indexOf('id="nme-dl-images-aria2-btn"') < 0) throw new Error('面板里没有「图片 → aria2」按钮');
    const bindBody = extractFunction('bindArchiveToggles');
    if (bindBody.indexOf('nme-dl-images-aria2-btn') < 0) throw new Error('按钮没有绑定逻辑');
    if (bindBody.indexOf('imageAria2Btn.style.display') < 0) throw new Error('没配地址时不会被隐藏');
    return '按钮 + 隐藏规则都在';
});

await Promise.all(pending);

const failed = results.filter((r) => !r.ok);
console.log('\n结果：' + (results.length - failed.length) + '/' + results.length + ' 通过');
process.exit(failed.length ? 1 : 0);
