/**
 * 构建脚本测试。
 *
 * 构建是把「元数据 / 正文 / 组件」三份源拼成单文件产物的唯一通道，它出错的方式
 * 都很隐蔽：版本号不一致会产出「元数据 1.8.0、代码 1.8.1」的自相矛盾产物；
 * 占位标记被吃掉会让组件整段消失，而脚本语法照样合法——页面里只是 aria2 功能没了。
 * 所以这里逐条把出错分支钉死，最后再用仓库真实三源验证「产物确实由源生成」。
 *
 * 运行：node test/test-build.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildFromSources, readMetaVersion, rewriteVersion } from '../scripts/build.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(here, '..');

const results = [];
function record(name, ok, detail) {
    results.push({ name, ok });
    console.log((ok ? '✅ ' : '❌ ') + name + (detail ? ' — ' + detail : ''));
}
function checkTrue(name, fn) {
    try {
        record(name, true, fn() || '');
    } catch (e) {
        record(name, false, e.message);
    }
}
function expectError(name, sources, expectInError) {
    checkTrue(name, () => {
        const built = buildFromSources(sources);
        if (built.ok) throw new Error('本该报错却构建成功了');
        const keywords = Array.isArray(expectInError) ? expectInError : [expectInError];
        const missing = keywords.filter((key) => built.error.indexOf(key) < 0);
        if (missing.length) throw new Error('报错文案缺 ' + missing.join('、') + '：' + built.error);
        return built.error;
    });
}

/* ---------- 夹具 ---------- */

const FIXTURE_META = [
    '// ==UserScript==',
    '// @name         测试脚本',
    '// @version      1.8.0',
    '// @match        https://www.nexusmods.com/*',
    '// ==/UserScript=='
].join('\n');

const FIXTURE_MAIN = [
    '(function () {',
    "    const VERSION = '1.8.0';",
    '',
    '    // ==================== aria2 远程下载 ====================',
    '    // __INJECT_ARIA2_SENDER__',
    '',
    '})();'
].join('\n');

const FIXTURE_COMPONENT = [
    '/** 组件说明 */',
    '(function () {',
    "    if (!customElements.get('aria2-sender')) customElements.define('aria2-sender', class {});",
    '})();'
].join('\n');

const okSources = { meta: FIXTURE_META, main: FIXTURE_MAIN, component: FIXTURE_COMPONENT };

/* ---------- 正常构建 ---------- */

checkTrue('构建：元数据在头、正文随后、组件替换占位', () => {
    const built = buildFromSources(okSources);
    if (!built.ok) throw new Error(built.error);
    const output = built.output;
    if (output.indexOf('// ==UserScript==') !== 0) throw new Error('产物没有以元数据开头');
    if (output.indexOf('// @version      1.8.0') < 0) throw new Error('元数据丢了 @version');
    if (output.indexOf('// __INJECT_ARIA2_SENDER__') >= 0) throw new Error('占位标记还留在产物里');
    if (output.indexOf('customElements.define') < 0) throw new Error('组件没注入');
    if (output.indexOf('const VERSION') < 0) throw new Error('正文没进来');
    // 元数据与正文之间恰好一个空行，避免产物头部变成两行空白
    if (output.indexOf('// ==/UserScript==\n\n(function () {') < 0) throw new Error('元数据与正文的间隔不对');
    if (!/\n$/.test(output)) throw new Error('产物结尾没有换行');
    return '版本 ' + built.version;
});

checkTrue('构建：组件全文按原样进入产物，缩进没被占位行的空格带偏', () => {
    const built = buildFromSources(okSources);
    if (built.output.indexOf('\n/** 组件说明 */\n(function () {') < 0) {
        throw new Error('组件首行没有从行首开始');
    }
    // 占位行本身带 4 空格缩进，注入后不能残留成「    /** 组件说明 */」
    if (built.output.indexOf('    /** 组件说明 */') >= 0) throw new Error('组件首行被带上了占位行的缩进');
    return '行首对齐';
});

checkTrue('构建：只注入一份组件', () => {
    const built = buildFromSources(okSources);
    const times = built.output.split('customElements.define').length - 1;
    if (times !== 1) throw new Error('出现了 ' + times + ' 次');
    return '1 份';
});

/* ---------- 各类出错分支 ---------- */

const mainV181 = FIXTURE_MAIN.replace("const VERSION = '1.8.0'", "const VERSION = '1.8.1'");
expectError('不一致时报错：meta @version 1.8.0 vs 代码 1.8.1，报错里两个版本都要出现',
    { meta: FIXTURE_META, main: mainV181, component: FIXTURE_COMPONENT },
    ['1.8.0', '1.8.1', '不一致']);

expectError('缺 @version 时报错',
    { meta: FIXTURE_META.replace('// @version      1.8.0\n', ''), main: FIXTURE_MAIN, component: FIXTURE_COMPONENT },
    '@version');

expectError('元数据不完整时报错',
    { meta: '// ==UserScript==\n// @version 1.8.0\n', main: FIXTURE_MAIN, component: FIXTURE_COMPONENT },
    '==/UserScript==');

expectError('正文没有 const VERSION 时报错',
    { meta: FIXTURE_META, main: FIXTURE_MAIN.replace("    const VERSION = '1.8.0';\n", ''), component: FIXTURE_COMPONENT },
    'const VERSION');

expectError('占位标记缺失时报错（否则组件会整段消失却毫无提示）',
    { meta: FIXTURE_META, main: FIXTURE_MAIN.replace('    // __INJECT_ARIA2_SENDER__\n', ''), component: FIXTURE_COMPONENT },
    ['1 个', '实际 0 个']);

expectError('占位标记重复时报错（否则组件被注入两份）',
    { meta: FIXTURE_META, main: FIXTURE_MAIN.replace('    // __INJECT_ARIA2_SENDER__', '    // __INJECT_ARIA2_SENDER__\n    // __INJECT_ARIA2_SENDER__'), component: FIXTURE_COMPONENT },
    '实际 2 个');

expectError('组件源为空时报错',
    { meta: FIXTURE_META, main: FIXTURE_MAIN, component: '   \n' },
    '空');

expectError('组件源不像组件时报错（防止注入错文件）',
    { meta: FIXTURE_META, main: FIXTURE_MAIN, component: 'console.log(1);' },
    'customElements.define');

expectError('产物语法不通过时报错，不把坏产物写出去',
    { meta: FIXTURE_META, main: FIXTURE_MAIN.replace('})();', 'function ( {'), component: FIXTURE_COMPONENT },
    '语法');

/* ---------- 版本同步辅助 ---------- */

check('readMetaVersion 取到 1.8.0', readMetaVersion(FIXTURE_META), '1.8.0');
check('readMetaVersion 对无版本元数据返回空串', readMetaVersion('// ==UserScript==\n// ==/UserScript=='), '');
check('rewriteVersion 只改版本号、不动别的行',
    rewriteVersion(FIXTURE_MAIN, '9.9.9'),
    FIXTURE_MAIN.replace("const VERSION = '1.8.0'", "const VERSION = '9.9.9'"));
checkTrue('rewriteVersion 改完再构建能通过版本校验', () => {
    const synced = rewriteVersion(mainV181, '1.8.0');
    const built = buildFromSources({ meta: FIXTURE_META, main: synced, component: FIXTURE_COMPONENT });
    if (!built.ok) throw new Error(built.error);
    return '1.8.0';
});

function check(name, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    record(name, ok);
    if (!ok) console.log('   实际: ' + JSON.stringify(actual) + '\n   期望: ' + JSON.stringify(expected));
}

/* ---------- 集成：仓库真实三源构建出的产物 == 磁盘上的产物 ---------- */

checkTrue('仓库产物 = 由 src/meta.txt + src/main.js + lib/aria2-sender.js 构建的结果', () => {
    const built = buildFromSources({
        meta: fs.readFileSync(path.join(repoRoot, 'src', 'meta.txt'), 'utf8'),
        main: fs.readFileSync(path.join(repoRoot, 'src', 'main.js'), 'utf8'),
        component: fs.readFileSync(path.join(repoRoot, 'lib', 'aria2-sender.js'), 'utf8')
    });
    if (!built.ok) throw new Error(built.error);
    const onDisk = fs.readFileSync(path.join(repoRoot, 'nexus-mods-plus.user.js'), 'utf8');
    if (built.output !== onDisk) {
        // 给出第一处差异，便于定位是「忘了构建」还是「手改了产物」
        const limit = Math.min(built.output.length, onDisk.length);
        let diffAt = -1;
        for (let i = 0; i < limit; i++) {
            if (built.output[i] !== onDisk[i]) { diffAt = i; break; }
        }
        if (diffAt < 0) diffAt = limit;
        const context = (text) => JSON.stringify(text.slice(Math.max(0, diffAt - 50), diffAt + 50));
        throw new Error('第 ' + diffAt + ' 字符起不同（改了源没重新构建？）\n  构建产物: ' +
            context(built.output) + '\n  磁盘文件: ' + context(onDisk));
    }
    return '逐字节一致';
});

checkTrue('CLI --check 在同步状态下退出码为 0', () => {
    try {
        execFileSync(process.execPath, [path.join(repoRoot, 'scripts', 'build.mjs'), '--check'], { stdio: 'pipe' });
    } catch (e) {
        throw new Error('--check 失败：' + (e.stderr ? String(e.stderr).trim() : e.message));
    }
    return '同步';
});

const failed = results.filter((r) => !r.ok);
console.log('\n结果：' + (results.length - failed.length) + '/' + results.length + ' 通过');
process.exit(failed.length ? 1 : 0);
