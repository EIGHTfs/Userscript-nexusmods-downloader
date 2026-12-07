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
    // 典型的重复造轮子痕迹：自己判扩展名、自己给文件名补后缀
    const smells = ['hasExtension', '/\\.[A-Za-z0-9]'];
    const found = smells.filter((s) => body.indexOf(s) >= 0);
    if (found.length) throw new Error('仍有自造痕迹：' + found.join('、'));
    // file.name 出现本身不算问题——状态行提示里带上文件标题很正常；
    // 要防的是「把 file.name / file.version 直接当磁盘文件名」。磁盘名必须走
    // pickDownloadFileName 的兜底链（接口名 → 标题 → URL 末段 → mod+版本）
    if (/filename\s*[:=][^\n;]*(file\.name|file\.version)/.test(body)) {
        throw new Error('磁盘文件名直接取自 file.name / file.version，绕过了 pickDownloadFileName');
    }
    if (body.indexOf('pickDownloadFileName(') < 0) throw new Error('没走共享的文件名兜底');
    return '无自造痕迹，磁盘名走 pickDownloadFileName';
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


check('所有下载通道完成时都更新「已下载」的可见状态', () => {
    // 这条守的是一个具体缺陷：markDl 只写存储，界面要等重新渲染才变；
    // 某条通道只调 markDl 不做任何界面动作，用户就会看到
    // 「下载完成了但徽章没亮」，以为没记上。
    //
    // 判据曾经是三个函数名的白名单，结果合集批量下载这条通道从头到尾没被查过，
    // 「合集下完了界面什么都不说」就一直没被发现。改成扫源码里所有函数：
    // 凡是调 markDl 的，必须同时具备下面两种可见动作之一——
    //   markPanelRowDownloaded：详情页有逐文件的行，直接往那行挂徽章
    //   refreshCollectionSubText：合集页不逐文件列行，靠副标题的「已下载 N 个」体现
    // 新增通道时若两种都没有，这条会立刻红，逼着补上而不是等用户来报。
    const names = [];
    const declRe = /(?:^|\n)    (?:async )?function (\w+)\(/g;
    let matched;
    while ((matched = declRe.exec(source)) !== null) names.push(matched[1]);
    if (!names.length) throw new Error('一个函数都没扫到（源码结构变了？同步更新扫描方式）');

    const visibleActions = ['markPanelRowDownloaded(', 'refreshCollectionSubText('];
    const problems = [];
    let channels = 0;
    names.forEach((name) => {
        if (name === 'markDl') return;
        const body = functionBody(name);
        if (body.indexOf('markDl(') < 0) return;
        channels++;
        const hasAction = visibleActions.some((key) => body.indexOf(key) >= 0);
        if (!hasAction) problems.push(name + ' 调了 markDl 却没有任何让用户看到已下载的动作');
    });
    if (problems.length) throw new Error(problems.join('；'));
    return channels + ' 个函数标记已下载，界面都同步';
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

check('合集面板的「已下载 N 个」会在加载时与每完成一个后刷新', () => {
    // 合集页不逐文件列行，用户判断「这个合集我还差几个」全靠副标题那一行；
    // 只在加载时算一次是不够的——批量下到第 5 个时界面还写着 0，
    // 等于整个下载过程都在骗人。
    const loadBody = functionBody('loadCollection');
    if (loadBody.indexOf('refreshCollectionSubText(') < 0) throw new Error('加载合集后没刷新已下载统计');
    const loopBody = functionBody('startCollectionDownload');
    if (loopBody.indexOf('markDl(') < 0) throw new Error('合集下载没写已下载记录');
    if (loopBody.indexOf('refreshCollectionSubText(') < 0) throw new Error('合集每完成一个没刷新统计（下到第几个界面都不变）');
    return '加载时 + 每完成一个都刷新';
});

const failed = results.filter((r) => !r.ok);
console.log('\n结果：' + (results.length - failed.length) + '/' + results.length + ' 通过');
process.exit(failed.length ? 1 : 0);
