/**
 * ctx 字段契约测试。
 *
 * getContext() 是"当前页面是什么"的唯一来源，它只返回有限的几个字段。
 * 如果某段代码写了 ctx 里不存在的字段（例如 ctx.gameId），运行时不报错、
 * 语法检查也不报错，只会拿到 undefined 然后一路传下去——
 * 表现成"接口没有返回下载地址"这种离根因很远的错误。
 *
 * 因此用源码契约做检查：所有 ctx.<字段> 引用都必须在 getContext 的返回里。
 *
 * 运行：node test/test-context-fields.mjs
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

/** 取 getContext 里 return { ... } 的字段名 */
function ctxFields() {
    const start = source.indexOf('function getContext()');
    if (start < 0) throw new Error('找不到 getContext');
    const end = source.indexOf('\n    }', start);
    const body = source.slice(start, end);

    // 只取 return { ... } 那一段
    const retAt = body.lastIndexOf('return {');
    if (retAt < 0) throw new Error('getContext 里找不到 return {');
    const block = body.slice(retAt, body.indexOf('};', retAt));

    const fields = new Set();
    const re = /^\s*([A-Za-z0-9_]+)\s*[:`,]/gm;
    let m;
    while ((m = re.exec(block)) !== null) fields.add(m[1]);
    // 简写形式 mode, 也要算
    const shortRe = /^\s*([A-Za-z0-9_]+)\s*,?\s*$/gm;
    while ((m = shortRe.exec(block)) !== null) fields.add(m[1]);
    return fields;
}

check('getContext 返回字段可解析', () => {
    const fields = ctxFields();
    if (fields.size < 3) throw new Error('字段太少，解析可能失败：' + [...fields].join('、'));
    return [...fields].sort().join('、');
});

check('所有 ctx.<字段> 引用都在 getContext 返回里', () => {
    const fields = ctxFields();
    const re = /\bctx\.([A-Za-z0-9_]+)/g;
    const used = new Map(); // 字段 -> 首次出现行
    let m;
    while ((m = re.exec(source)) !== null) {
        const name = m[1];
        if (!used.has(name)) {
            const line = source.slice(0, m.index).split('\n').length;
            used.set(name, line);
        }
    }
    if (!used.size) throw new Error('没扫到任何 ctx.xxx 引用，检查正则');

    const unknown = [...used.entries()].filter(([name]) => !fields.has(name));
    if (unknown.length) {
        throw new Error(
            '这些字段 ctx 里没有：' +
            unknown.map(([n, l]) => n + '(第' + l + '行)').join('、')
        );
    }
    return used.size + ' 个字段引用全部合法';
});

check('aria2 发送用的是 state.dlGameId 而不是 ctx.gameId', () => {
    const at = source.indexOf('async function dlSendToAria2');
    if (at < 0) throw new Error('找不到 dlSendToAria2');
    const block = source.slice(at, source.indexOf('\n    }', at));
    if (block.indexOf('ctx.gameId') >= 0) throw new Error('仍在用 ctx.gameId');
    if (block.indexOf('state.dlGameId') < 0) throw new Error('没看到 state.dlGameId');
    return '正确使用 state.dlGameId';
});

const failed = results.filter((r) => !r.ok);
console.log('\n结果：' + (results.length - failed.length) + '/' + results.length + ' 通过');
process.exit(failed.length ? 1 : 0);
