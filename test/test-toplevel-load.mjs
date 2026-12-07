/**
 * 顶层执行测试：把整个脚本真跑一遍，验证模块级代码不抛错。
 *
 * 为什么必须有这一层：
 * `node --check` 只查语法，查不出「顶层立即执行 + 常量还没初始化」这类顺序错误。
 * 实例：`const dlTotalMeter = createSpeedMeter();` 写在 `DL_SPEED_WINDOW_MS` 声明之前，
 * createSpeedMeter 内部要读那个常量 → 抛 ReferenceError（TDZ）→
 * 整个 IIFE 挂掉 → 脚本在所有页面一行都不执行（表现为「脚本完全没加载」）。
 * 单函数测试和语法检查都发现不了，只有把脚本整体跑一遍才暴露。
 *
 * 运行：node test/test-toplevel-load.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.join(here, '..', 'nexus-mods-plus.user.js');
const source = fs.readFileSync(sourcePath, 'utf8');

const results = [];
function check(name, fn) {
    try {
        const detail = fn();
        results.push({ name, ok: true });
        console.log('✅ ' + name + (detail ? ' — ' + detail : ''));
    } catch (e) {
        results.push({ name, ok: false });
        console.log('❌ ' + name + ' — ' + e.constructor.name + ': ' + e.message);
    }
}

const noop = () => {};
const fakeEl = {
    addEventListener: noop, removeEventListener: noop, appendChild: noop, removeChild: noop,
    remove: noop, setAttribute: noop, removeAttribute: noop, getAttribute: () => null,
    hasAttribute: () => false, querySelector: () => null, querySelectorAll: () => [],
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    style: {}, dataset: {}, children: [], firstChild: null, parentNode: null,
    cloneNode: () => fakeEl, insertAdjacentHTML: noop, insertAdjacentElement: noop,
    getBoundingClientRect: () => ({ width: 0, height: 0, top: 0, left: 0 }),
    textContent: '', innerHTML: '', value: '', checked: false, hidden: false, disabled: false
};

/** 造一个能承受脚本启动阶段所有 DOM 访问的沙箱 */
function makeSandbox() {
    const documentStub = {
        readyState: 'loading',
        documentElement: fakeEl,
        body: fakeEl,
        head: fakeEl,
        title: 'Fixed mod for Dorm at Nexus',
        createElement: () => Object.assign({}, fakeEl),
        createTextNode: () => ({}),
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener: noop,
        removeEventListener: noop,
        location: { href: 'https://www.nexusmods.com/snowbreakcontainmentzone/mods/836', pathname: '/snowbreakcontainmentzone/mods/836' },
        cookie: '',
        hidden: false,
        visibilityState: 'visible'
    };
    const sandbox = {
        console,
        document: documentStub,
        location: documentStub.location,
        navigator: { userAgent: 'node-test', onLine: true },
        setTimeout: noop,
        setInterval: () => 0,
        clearTimeout: noop,
        clearInterval: noop,
        requestAnimationFrame: () => 0,
        MutationObserver: function () { this.observe = noop; this.disconnect = noop; this.takeRecords = () => []; },
        // Web Component 需要的三样：组件类继承 HTMLElement，注册走 customElements，事件用 CustomEvent
        HTMLElement: class { constructor() { this._attrs = {}; } getAttribute(n) { return this._attrs[n] ?? null; } setAttribute(n, v) { this._attrs[n] = String(v); } dispatchEvent() { return true; } },
        customElements: { get: () => undefined, define: noop },
        CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
        AbortController: function () { this.abort = noop; this.signal = {}; },
        URL: URL,
        URLSearchParams: URLSearchParams,
        Date, Math, JSON, Map, Set, WeakMap, Promise, Number, String, Boolean,
        Array, Object, Error, TypeError, RegExp, parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent,
        fetch: noop,
        GM_info: { scriptHandler: 'ScriptCat', script: { version: 'test' } },
        GM_getValue: () => undefined,
        GM_setValue: noop,
        GM_addStyle: () => fakeEl,
        GM_xmlhttpRequest: noop,
        GM_registerMenuCommand: noop,
        GM_notification: noop,
        unsafeWindow: null
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    return sandbox;
}

/** 剥掉 UserScript 头，只留可执行体 */
function stripHeader(src) {
    return src.replace(/^﻿?\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==/, '');
}

check('顶层执行不抛错（TDZ / 顶层异常）', () => {
    const sandbox = makeSandbox();
    vm.runInNewContext(stripHeader(source), sandbox, { filename: 'nexus-mods-plus.user.js' });
    return '整个脚本已完整跑过一遍';
});

check('头部元数据完整', () => {
    const required = ['@name', '@namespace', '@version', '@match', '@grant', '@license'];
    const header = source.split('// ==/UserScript==')[0] || '';
    const missing = required.filter((key) => header.indexOf('// ' + key) < 0);
    if (missing.length) throw new Error('缺少 ' + missing.join('、'));
    return required.length + ' 项齐全';
});

check('版本号在头部与常量里一致', () => {
    const headerVersion = (source.match(/\/\/ @version\s+([\w.-]+)/) || [])[1];
    const constVersion = (source.match(/const VERSION = '([\w.-]+)'/) || [])[1];
    if (!headerVersion || !constVersion) throw new Error('有一处没写版本号');
    if (headerVersion !== constVersion) throw new Error('头部 ' + headerVersion + ' ≠ 常量 ' + constVersion);
    return headerVersion;
});

const failed = results.filter((r) => !r.ok);
console.log('\n结果：' + (results.length - failed.length) + '/' + results.length + ' 通过');
process.exit(failed.length ? 1 : 0);
