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

const failed = results.filter((r) => !r.ok);
console.log('\n结果：' + (results.length - failed.length) + '/' + results.length + ' 通过');
process.exit(failed.length ? 1 : 0);
