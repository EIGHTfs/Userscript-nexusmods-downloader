/**
 * aria2-sender 组件测试。
 *
 * 组件是 Web Component，跑测试需要最小 DOM 垫片；不依赖真实浏览器，
 * 因为它只用 HTMLElement / customElements / CustomEvent / fetch 这几样。
 *
 * 用法：
 *   node test/test-aria2-sender.mjs                 # 只测离线逻辑（默认）
 *   ARIA2_RPC=<你的 aria2 RPC 地址> ARIA2_TOKEN=<可选> node test/test-aria2-sender.mjs
 *                                                    # 额外跑真实 RPC 联调
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const componentPath = path.join(here, '..', 'lib', 'aria2-sender.js');
const source = fs.readFileSync(componentPath, 'utf8');

/* ---------- 最小 DOM 垫片 ---------- */
let CapturedClass = null;
const definedNames = [];

class FakeElement {
    constructor() {
        this._attrs = {};
        this._events = [];
    }
    getAttribute(name) { return name in this._attrs ? this._attrs[name] : null; }
    setAttribute(name, value) { this._attrs[name] = String(value); }
    dispatchEvent(event) { this._events.push(event); return true; }
    addEventListener(type, fn) { this._listeners.push({ type, fn }); }
    get _listeners() { return this._events.filter((e) => e.fn); }
}

globalThis.HTMLElement = FakeElement;
globalThis.customElements = {
    get: (name) => (definedNames.indexOf(name) >= 0 ? CapturedClass : undefined),
    define: (name, cls) => { definedNames.push(name); CapturedClass = cls; }
};
globalThis.CustomEvent = class {
    constructor(type, init) {
        this.type = type;
        this.detail = init && init.detail;
        this.bubbles = !!(init && init.bubbles);
        this.composed = !!(init && init.composed);
    }
};

// 执行组件文件（它内部会调用 define，我们借此拿到 class）
new Function(source)();

const results = [];
function check(name, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    results.push({ name, ok });
    console.log((ok ? '✅ ' : '❌ ') + name);
    if (!ok) console.log('   实际: ' + JSON.stringify(actual) + '\n   期望: ' + JSON.stringify(expected));
}

/* ---------- 1. 注册 ---------- */
check('组件已注册为 aria2-sender', definedNames, ['aria2-sender']);
check('重复执行不会二次注册', (() => {
    const before = definedNames.length;
    new Function(source)();
    return definedNames.length === before;
})(), true);

const Sender = CapturedClass;

/* ---------- 2. 配置读写 ---------- */
{
    const s = new Sender();
    check('默认 split 为 8', s.split, 8);
    s.split = 16;
    check('split 可改', s.split, 16);
    s.split = 'abc';
    check('非法 split 回落默认值', s.split, 8);
    s.rpcUrl = 'http://x:1/jsonrpc';
    check('rpcUrl 可设', s.rpcUrl, 'http://x:1/jsonrpc');
    s.setAttribute('rpc-url', 'http://attr:2/jsonrpc');
    const s2 = new Sender();
    s2.setAttribute('rpc-url', 'http://attr:2/jsonrpc');
    check('支持从 HTML 属性读 rpcUrl', s2.rpcUrl, 'http://attr:2/jsonrpc');
}

/* ---------- 3. 未配置地址时报错而不是发请求 ---------- */
{
    const s = new Sender();
    let thrown = null;
    const p = s.rpc('aria2.getVersion', []);
    try { await p; } catch (e) { thrown = e.message; }
    check('未配置 rpcUrl 时抛错', thrown, '未配置 aria2 RPC 地址');
}

/* ---------- 4. 用假传输验证 RPC 组包 ---------- */
{
    const s = new Sender();
    s.rpcUrl = 'http://fake/jsonrpc';
    s.token = 'k';
    const seen = [];
    s.setTransport(async (url, body) => {
        seen.push(JSON.parse(body));
        return JSON.stringify({ jsonrpc: '2.0', id: '1', result: { version: '1.36.0' } });
    });
    const version = await s.ping();
    check('ping 返回版本号', version, '1.36.0');
    check('token 作为 params 第一项', seen[0].params[0], 'token:k');
    check('方法名正确', seen[0].method, 'aria2.getVersion');
}

/* ---------- 5. 多任务投递 ---------- */
{
    const s = new Sender();
    s.rpcUrl = 'http://fake/jsonrpc';
    s.split = 4;
    let capturedOptions = null;
    let index = 0;
    const events = [];
    s.setTransport(async (url, body) => {
        const req = JSON.parse(body);
        capturedOptions = req.params[req.params.length - 1];
        index++;
        return JSON.stringify({ jsonrpc: '2.0', id: req.id, result: 'gid' + index });
    });
    s.addEventListener = (type, fn) => { s._events.push({ type, fn }); };
    const gids = await s.send([
        { url: 'https://a/1.zip', filename: '1.zip' },
        { url: 'https://a/2.zip' }
    ]);
    check('批量投递返回两个 gid', gids, ['gid1', 'gid2']);
    check('选项带 split', capturedOptions.split, '4');
    check('选项带 max-connection-per-server', capturedOptions['max-connection-per-server'], '4');
    check('无 filename 时不传 out', capturedOptions && capturedOptions.out, undefined);
}

/* ---------- 6. 参数校验 ---------- */
{
    const s = new Sender();
    s.rpcUrl = 'http://fake/jsonrpc';
    s.setTransport(async () => JSON.stringify({ result: 'g' }));
    let thrown = null;
    try { await s.send([{ url: 'https://a/ok.zip' }, {}]); } catch (e) { thrown = e.message; }
    check('缺 url 时抛错并指明第几项', thrown, '第 2 项缺少 url');
}

/* ---------- 7. aria2 业务错误要透传 ---------- */
{
    const s = new Sender();
    s.rpcUrl = 'http://fake/jsonrpc';
    s.setTransport(async () => JSON.stringify({ error: { code: 1, message: 'Unauthorized' } }));
    let thrown = null;
    try { await s.ping(); } catch (e) { thrown = e.message; }
    check('aria2 报错时给出可读信息', thrown, 'aria2 拒绝请求：Unauthorized（code 1）');
}

/* ---------- 8. 网络失败与解析失败要区分 ---------- */
{
    const s = new Sender();
    s.rpcUrl = 'http://fake/jsonrpc';
    s.setTransport(async () => { throw new Error('ECONNREFUSED'); });
    let thrown = null;
    try { await s.ping(); } catch (e) { thrown = e.message; }
    check('网络失败时提示无法连接', thrown.indexOf('无法连接 aria2') === 0, true);

    const s2 = new Sender();
    s2.rpcUrl = 'http://fake/jsonrpc';
    s2.setTransport(async () => '<html>not json</html>');
    let thrown2 = null;
    try { await s2.ping(); } catch (e) { thrown2 = e.message; }
    check('返回非 JSON 时提示解析失败', thrown2.indexOf('不是合法 JSON') > 0, true);
}

/* ---------- 9. 状态字段换算 ---------- */
{
    const s = new Sender();
    s.rpcUrl = 'http://fake/jsonrpc';
    s.setTransport(async () => JSON.stringify({
        result: { status: 'active', completedLength: '50', totalLength: '200', downloadSpeed: '1024', connections: '8' }
    }));
    const st = await s.status('g1');
    check('状态百分比正确', [st.percent, st.speed, st.connections], [25, 1024, 8]);
}

/* ---------- 10. 真实 RPC 联调（可选） ---------- */
const rpcUrl = process.env.ARIA2_RPC;
if (rpcUrl) {
    console.log('\n--- 真实 RPC 联调 ---');
    const s = new Sender();
    s.rpcUrl = rpcUrl;
    s.token = process.env.ARIA2_TOKEN || '';
    try {
        const version = await s.ping();
        check('真实 aria2 版本可读', !!version, true);
        console.log('   version = ' + version);
    } catch (e) {
        check('真实 RPC 连通', false, true);
        console.log('   ' + e.message);
    }
} else {
    console.log('\n（跳过真实 RPC 联调：设置 ARIA2_RPC 环境变量可测）');
}


/* ---------- 11. 进度订阅：轮询、终态自停、可手动停 ---------- */
{
    const s = new Sender();
    s.rpcUrl = 'http://fake/jsonrpc';
    let calls = 0;
    // 前两次 active，第三次 complete
    s.setTransport(async () => {
        calls++;
        const done = calls >= 3;
        return JSON.stringify({
            result: {
                status: done ? 'complete' : 'active',
                completedLength: String(done ? 100 : 40 * calls),
                totalLength: '100',
                downloadSpeed: '2048',
                connections: '8'
            }
        });
    });

    const seen = [];
    const stop = s.watch('g1', (info) => seen.push(info.percent), { intervalMs: 20 });
    await new Promise((r) => setTimeout(r, 200));

    check('订阅会立刻先拉一次', seen.length >= 1, true);
    check('订阅能拿到递增进度', seen[0] < 100, true);
    check('到 complete 会收到 100', seen.indexOf(100) >= 0, true);
    // 终态断言要真的等一下再比，不能把 Promise 直接丢给同步断言
    const atTerminal = calls;
    await new Promise((r) => setTimeout(r, 120));
    check('终态后自动停止轮询', calls, atTerminal);
    stop();
}

/* ---------- 12. 手动停止后不再轮询 ---------- */
{
    const s = new Sender();
    s.rpcUrl = 'http://fake/jsonrpc';
    let calls = 0;
    s.setTransport(async () => {
        calls++;
        return JSON.stringify({ result: { status: 'active', completedLength: '1', totalLength: '100' } });
    });
    const stop = s.watch('g2', () => {}, { intervalMs: 20 });
    await new Promise((r) => setTimeout(r, 60));
    stop();
    const afterStop = calls;
    await new Promise((r) => setTimeout(r, 100));
    check('手动 stop 后不再发请求', calls, afterStop);
}

/* ---------- 13. 组件移除时停掉所有订阅 ---------- */
{
    const s = new Sender();
    s.rpcUrl = 'http://fake/jsonrpc';
    let calls = 0;
    s.setTransport(async () => {
        calls++;
        return JSON.stringify({ result: { status: 'active', completedLength: '1', totalLength: '100' } });
    });
    s.watch('g3', () => {}, { intervalMs: 20 });
    s.watch('g4', () => {}, { intervalMs: 20 });
    await new Promise((r) => setTimeout(r, 60));
    s.disconnectedCallback();
    const afterRemove = calls;
    await new Promise((r) => setTimeout(r, 100));
    check('组件移除后定时器全部停掉', calls, afterRemove);
}

const failed = results.filter((r) => !r.ok);
console.log('\n结果：' + (results.length - failed.length) + '/' + results.length + ' 通过');
process.exit(failed.length ? 1 : 0);
