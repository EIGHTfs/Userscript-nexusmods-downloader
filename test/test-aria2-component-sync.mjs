/**
 * 组件一致性测试：主脚本里内联的 <aria2-sender> 必须与 lib/aria2-sender.js 逐字一致。
 *
 * 为什么要这条：组件为了能对外复用放在 lib/ 下，而油猴脚本必须单文件，
 * 所以同一份代码存在两处。两处一旦漂移，就会出现「改了一边另一边不生效」，
 * 而两边各自跑测试都是绿的——这种漂移只能靠比对来抓。
 *
 * 改成构建后，同步由 scripts/build.mjs 自动做（把 lib 全文注入 src/main.js 的占位处），
 * 这条测试的职责随之变成：守住「注入结果确实等于 lib 源」。一旦有人绕过构建直接手改产物、
 * 或构建的注入逻辑改坏，产物里的组件就会和 lib 分叉——分叉两侧各自跑测试都是绿的，
 * 只有比对才抓得到。
 *
 * 运行：node test/test-aria2-component-sync.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(here, '..');
const componentPath = path.join(repoRoot, 'lib', 'aria2-sender.js');
const scriptPath = path.join(repoRoot, 'nexus-mods-plus.user.js');

const componentSource = fs.readFileSync(componentPath, 'utf8');
const scriptSource = fs.readFileSync(scriptPath, 'utf8');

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

/** 从主脚本里切出内联的组件块（去分区注释，只留组件本身） */
function extractInlined() {
    const startMarker = '// ==================== aria2 远程下载 ====================';
    const endMarker = '// ==================== 下载增强 ====================';
    const start = scriptSource.indexOf(startMarker);
    if (start < 0) throw new Error('主脚本里找不到 aria2 分区标记');
    const end = scriptSource.indexOf(endMarker, start);
    if (end < 0) throw new Error('找不到分区结束标记');

    const block = scriptSource.slice(start + startMarker.length, end);
    // 去掉分区说明注释与首尾空行，只保留从 IIFE 开始的内容
    const iifeStart = block.indexOf('(function ()');
    if (iifeStart < 0) throw new Error('内联块里找不到组件 IIFE');
    return block.slice(iifeStart).trim();
}

check('主脚本内联块与 lib 源文件一致', () => {
    const inlined = extractInlined();
    // lib 源文件带头部文档注释，主脚本里只在分区注释中留了对应说明，
    // 所以从 IIFE 起比对——那才是可执行主体
    const original = componentSource.slice(componentSource.indexOf('(function ()')).trim();
    if (inlined === original) return '逐字一致';

    // 不一致时给出第一处差异，便于定位
    const limit = Math.min(inlined.length, original.length);
    let diffAt = -1;
    for (let i = 0; i < limit; i++) {
        if (inlined[i] !== original[i]) { diffAt = i; break; }
    }
    if (diffAt < 0) diffAt = limit;
    const ctx = (text) => JSON.stringify(text.slice(Math.max(0, diffAt - 40), diffAt + 40));
    throw new Error(
        '第 ' + diffAt + ' 字符起不同\n  内联: ' + ctx(inlined) + '\n  lib : ' + ctx(original)
    );
});

check('内联块能独立注册组件', () => {
    const inlined = extractInlined();
    let definedName = null;
    const sandbox = {
        HTMLElement: class { constructor() { this._attrs = {}; } getAttribute(n) { return this._attrs[n] ?? null; } setAttribute(n, v) { this._attrs[n] = String(v); } dispatchEvent() { return true; } },
        customElements: { get: () => undefined, define: (name) => { definedName = name; } },
        CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
        fetch: () => Promise.reject(new Error('no network in test')),
        AbortController: function () { this.abort = () => {}; this.signal = {}; },
        setTimeout,
        clearTimeout,
        JSON,
        Number,
        Array,
        String,
        Error
    };
    vm.runInNewContext(inlined, sandbox, { filename: 'inlined-aria2-sender.js' });
    if (definedName !== 'aria2-sender') throw new Error('注册名不对：' + definedName);
    return '注册为 aria2-sender';
});

check('主脚本只内联一份组件', () => {
    const occurrences = scriptSource.split("customElements.define('aria2-sender'").length - 1;
    if (occurrences !== 1) throw new Error('出现 ' + occurrences + ' 次注册，应只 1 次');
    return '1 处注册';
});

const failed = results.filter((r) => !r.ok);
console.log('\n结果：' + (results.length - failed.length) + '/' + results.length + ' 通过');
process.exit(failed.length ? 1 : 0);
