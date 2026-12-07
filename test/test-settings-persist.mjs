/**
 * 设置持久化顺序测试。
 *
 * 抓的是一类特定缺陷：`applySettingsFromForm` 里先把值赋给 CFG，
 * 再调 saveCfg() 把 CFG 写进存储。如果把某几项赋值写在 saveCfg() 之后，
 * 它们就只改了内存——界面上一切正常，刷新页面才发现配置丢了。
 *
 * 这种 bug 语法检查抓不到、功能测试也不一定覆盖（只有真的刷新才暴露），
 * 所以用源码顺序做契约检查。
 *
 * 运行：node test/test-settings-persist.mjs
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

/** 取出某个函数的函数体（按花括号配平） */
function extractFunction(name) {
    const marker = 'function ' + name + '(';
    const start = source.indexOf(marker);
    if (start < 0) throw new Error('找不到函数 ' + name);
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
    throw new Error('函数体没闭合：' + name);
}

check('applySettingsFromForm 里所有 CFG 赋值都在 saveCfg 之前', () => {
    const body = extractFunction('applySettingsFromForm');
    const saveIndex = body.indexOf('saveCfg()');
    if (saveIndex < 0) throw new Error('函数里找不到 saveCfg()');

    // 找出 saveCfg 之后还对 CFG 直接赋值的语句
    const after = body.slice(saveIndex + 'saveCfg()'.length);
    const lateAssignments = after.match(/CFG\.[A-Za-z0-9_]+\s*=/g) || [];
    if (lateAssignments.length) {
        throw new Error(
            '这些赋值在 saveCfg() 之后，不会被持久化：' + lateAssignments.join('、')
        );
    }
    const before = body.slice(0, saveIndex).match(/CFG\.[A-Za-z0-9_]+\s*=/g) || [];
    return before.length + ' 项赋值位置正确';
});

check('saveCfg 会把整个 CFG 写进存储', () => {
    const body = extractFunction('saveCfg');
    if (body.indexOf('GM_setValue') < 0 && body.indexOf('setValue') < 0) {
        throw new Error('saveCfg 里没看到写入存储的调用');
    }
    return '写入存储';
});

check('ARIA2 三项都在 saveCfg 之前被赋值', () => {
    const body = extractFunction('applySettingsFromForm');
    const saveIndex = body.indexOf('saveCfg()');
    const required = ['CFG.aria2Url', 'CFG.aria2Token', 'CFG.aria2Split'];
    const missing = required.filter((key) => {
        const at = body.indexOf(key + ' =');
        return at < 0 || at > saveIndex;
    });
    if (missing.length) throw new Error('位置不对或缺失：' + missing.join('、'));
    return required.length + ' 项齐全';
});

check('回填函数会读回 ARIA2 三项', () => {
    const body = extractFunction('fillSettingsForm');
    const required = ['refs.aria2Url.value', 'refs.aria2Token.value', 'refs.aria2Split.value'];
    const missing = required.filter((key) => body.indexOf(key) < 0);
    if (missing.length) throw new Error('没有回填：' + missing.join('、'));
    return '三项都会回填';
});

const failed = results.filter((r) => !r.ok);
console.log('\n结果：' + (results.length - failed.length) + '/' + results.length + ' 通过');
process.exit(failed.length ? 1 : 0);
