/**
 * 通道复用契约测试。
 *
 * 这个文件守的是一类重复出现的错：新增一条下载通道时，把「文件名怎么定、
 * 目录怎么建」自己重写一遍，而不是复用已有实现。结果是同一条链路上
 * 浏览器下载是对的、新通道是错的（文件名没扩展名、不建归档目录、
 * 非法字符没清洗、超长没截断），而且每修一个漏一个。
 *
 * 契约：任何下载通道在落盘前都必须走同一套
 *   pickGameNameFromDom / pickModTitleFromDom / archiveFolderPath
 *   pickDownloadFileName / sanitizeFileName
 *
 * 运行：node test/test-channel-reuse.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, '..', 'nexus-mods-plus.user.js'), 'utf8');

const results = [];
function check(name, fn) {
    try {
        const detail = fn();
        results.push({ name, ok: true });
        console.log('✅ ' + name + (detail ? ' — ' + detail : ''));
    } catch (e) {
        results.push({ name, ok: false });
        console.log('❌ ' + name + ' — ' + e.message);
    }
}

/** 粗切函数体：从函数名到下一个同级函数声明 */
function functionBody(name) {
    const marker = 'function ' + name + '(';
    const start = source.indexOf(marker);
    if (start < 0) throw new Error('找不到函数 ' + name);
    const nextMatch = /\n    (?:async )?function [A-Za-z0-9_]+\(/g;
    nextMatch.lastIndex = start + marker.length;
    const m = nextMatch.exec(source);
    const end = m ? m.index : source.length;
    return source.slice(start, end);
}

const REUSE = {
    '取游戏名': 'pickGameNameFromDom',
    '取 mod 标题': 'pickModTitleFromDom',
    '生成归档目录': 'archiveFolderPath',
    '文件名兜底': 'pickDownloadFileName',
    '文件名清洗': 'sanitizeFileName'
};

check('aria2 通道复用了归档与命名逻辑', () => {
    const body = functionBody('dlSendToAria2');
    const missing = Object.entries(REUSE)
        .filter(([, fn]) => body.indexOf(fn) < 0)
        .map(([label]) => label);
    if (missing.length) throw new Error('缺少复用：' + missing.join('、'));
    return Object.keys(REUSE).length + ' 处全部复用';
});

check('aria2 通道不再自己拼文件名', () => {
    const body = functionBody('dlSendToAria2');
    // 典型的重复造轮子痕迹：自己判扩展名、自己拿 file.name 当磁盘名
    const smells = ['hasExtension', '/\\.[A-Za-z0-9]', 'file.name ||'];
    const found = smells.filter((s) => body.indexOf(s) >= 0);
    if (found.length) throw new Error('仍有自造痕迹：' + found.join('、'));
    return '无自造痕迹';
});

check('archiveFolderPath 生成的目录带游戏名层', () => {
    const body = functionBody('archiveFolderPath');
    if (body.indexOf('gameName') < 0) throw new Error('没有游戏名参与的痕迹');
    if (body.indexOf("'/'") < 0) throw new Error('没有拼接分隔符');
    return '含 <游戏名>/<Mod名> 两层';
});

check('aria2 通道的 dir 只在配了根目录时才设置', () => {
    const body = functionBody('dlSendToAria2');
    if (body.indexOf('CFG.aria2BaseDir') < 0) throw new Error('没读到归档根目录配置');
    if (body.indexOf('task.dir') < 0) throw new Error('没有设置 dir');
    return 'dir 受 CFG.aria2BaseDir 控制';
});

check('两个通道用的是同一份文件名兜底', () => {
    const aria = functionBody('dlSendToAria2');
    const arch = functionBody('archiveDownload');
    if (arch.indexOf('pickDownloadFileName') < 0) throw new Error('归档通道没用 pickDownloadFileName（契约基准变了，请复核）');
    if (aria.indexOf('pickDownloadFileName') < 0) throw new Error('aria2 通道没用同一个函数');
    return '都走 pickDownloadFileName';
});


check('所有下载通道完成时都更新「已下载」徽章', () => {
    // 这条守的是一个具体缺陷：markDl 只写存储，徽章要等重新渲染才出现；
    // 某条通道只调 markDl 不调 markPanelRowDownloaded，用户就会看到
    // 「下载完成了但徽章没亮」，以为没记上。
    // 判据：每个出现 markDl( 完成标记的地方，同一函数体里都必须跟着 markPanelRowDownloaded。
    // v1.8.1 起 aria2 的完工收尾移进了共用订阅函数 dlWatchAria2Task，所以它也要一起查——
    // 只查通道本身会漏掉「通道委托出去之后共用函数忘了补徽章」这种新形态。
    const fnNames = ['runSingleDownload', 'dlSendToAria2', 'dlWatchAria2Task'];
    const problems = [];
    fnNames.forEach((name) => {
        const body = functionBody(name);
        const markCalls = (body.match(/markDl\(/g) || []).length;
        const badgeCalls = (body.match(/markPanelRowDownloaded\(/g) || []).length;
        if (markCalls > 0 && badgeCalls === 0) {
            problems.push(name + ' 调了 markDl 却没调 markPanelRowDownloaded');
        }
    });
    if (problems.length) throw new Error(problems.join('；'));
    return fnNames.length + ' 条通道都会补徽章';
});

check('markPanelRowDownloaded 是幂等的（已有徽章不再加）', () => {
    const body = functionBody('markPanelRowDownloaded');
    if (body.indexOf("querySelector('.nme-dl-done')") < 0) {
        throw new Error('没有「已存在就跳过」的判断，重复调用会叠出多个徽章');
    }
    return '有存在性判断';
});


check('所有下载通道都登记到「总进度」汇总里', () => {
    // 守的缺陷：某条通道只更新自己那行的进度条，没进 dlActiveDownloads，
    // 顶部就不会出「总进度 X 个文件」，用户看不到整体还剩多少。
    // 判据（v1.8.1 起）：通道要么自己 track + untrack，要么把订阅委托给
    // dlWatchAria2Task（发送与刷新认领共用的那一处）——委托了却没在共用函数里
    // track/untrack，等于这条通道没进汇总。
    const channels = ['runSingleDownload', 'dlSendToAria2'];
    const problems = [];
    channels.forEach((name) => {
        const body = functionBody(name);
        const tracksDirectly = body.indexOf('trackDownloadProgress(') >= 0;
        const delegates = body.indexOf('dlWatchAria2Task(') >= 0;
        if (!tracksDirectly && !delegates) problems.push(name + ' 既没 track 也没委托共用订阅');
        if (tracksDirectly && body.indexOf('untrackDownloadProgress(') < 0) {
            problems.push(name + ' 调了 track 却没 untrack（总进度不会消失）');
        }
    });
    const shared = functionBody('dlWatchAria2Task');
    if (shared.indexOf('trackDownloadProgress(') < 0) problems.push('dlWatchAria2Task 没登记总进度');
    if (shared.indexOf('untrackDownloadProgress(') < 0) problems.push('dlWatchAria2Task 完工没摘除总进度');
    if (problems.length) throw new Error(problems.join('；'));
    return channels.length + ' 条通道 + 共用订阅都登记且会摘除';
});

check('面板挂载路径里有「从 aria2 认领在跑任务」的逻辑', () => {
    // 守的缺陷：进度订阅是页面内存里的定时器，一刷新就没了，而 aria2 的下载还在跑。
    // 挂载面板时必须问一次 tellActive 把任务接回来，否则刷新后永远看不到进度。
    const loader = functionBody('loadDetailFiles');
    if (loader.indexOf('dlClaimAria2ActiveTasks(') < 0) {
        throw new Error('loadDetailFiles 没有触发认领');
    }
    const claim = functionBody('dlClaimAria2ActiveTasks');
    if (claim.indexOf('aria2.tellActive') < 0) throw new Error('认领没有调用 aria2.tellActive');
    // 复用判据：不许另写一套直链解析 / fileId 匹配 / 进度订阅
    const reuse = ['parseNexusCdnUrl(', 'pickFileIdByUrl(', 'dlWatchAria2Task('];
    const missing = reuse.filter((fn) => claim.indexOf(fn) < 0);
    if (missing.length) throw new Error('认领没复用：' + missing.join('、'));
    return 'tellActive → 复用解析与匹配 → 共用订阅';
});

check('发送与认领共用同一份订阅实现（不许把回调抄回去）', () => {
    // 这条守的是本轮反复踩的根因：新入口把老入口的收尾动作抄漏。
    // 只要 dlSendToAria2 里还留着内联 sender.watch，就随时会再次和认领分叉。
    const send = functionBody('dlSendToAria2');
    if (send.indexOf('sender.watch(') >= 0) {
        throw new Error('dlSendToAria2 又内联了 watch，会和认领分叉');
    }
    if (send.indexOf('dlWatchAria2Task(') < 0) throw new Error('dlSendToAria2 没走共用订阅');
    return '共用 dlWatchAria2Task';
});

const failed = results.filter((r) => !r.ok);
console.log('\n结果：' + (results.length - failed.length) + '/' + results.length + ' 通过');
process.exit(failed.length ? 1 : 0);
