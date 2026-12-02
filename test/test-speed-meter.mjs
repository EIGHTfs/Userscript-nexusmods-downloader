/**
 * 下载速度估算测试。
 *
 * 速度用滑动窗口算（最近 5 秒的字节增量 ÷ 时间差），
 * 而不是「本块 ÷ 本块耗时」——后者在慢速网络下抖动极大，
 * 会出现「一会儿 800KB/s 一会儿 2KB/s」的假象。
 *
 * 运行：node test/test-speed-meter.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, '..', 'nexus-mods-plus.user.js'), 'utf8');

function extractFunction(name) {
    const marker = 'function ' + name + '(';
    const start = source.indexOf(marker);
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

const code = 'const DL_SPEED_WINDOW_MS = 5000;\n'
    + 'const DL_STALL_MS = 15 * 1000;\n'
    + extractFunction('createSpeedMeter') + '\n'
    + extractFunction('fmtSpeed') + '\n'
    + extractFunction('isStalled');
const context = vm.createContext({ Date });
vm.runInContext(code, context);
const { createSpeedMeter, fmtSpeed, isStalled } = context;

const results = [];
function check(name, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    results.push({ name, ok });
    console.log((ok ? '✅ ' : '❌ ') + name);
    if (!ok) console.log('   实际: ' + JSON.stringify(actual) + '\n   期望: ' + JSON.stringify(expected));
}

/* ---------- 基本计算 ---------- */
{
    const m = createSpeedMeter(5000);
    check('样本不足：只有一次采样时速度为 0', m.push(0, 1000), 0);
    // 1 秒内下了 1024 字节 → 1024 B/s
    check('两样本：1 秒 1024 字节 → 1024 B/s', m.push(1024, 2000), 1024);
    // 再过 1 秒又下 1024（累计 2048，跨 2 秒）→ 1024 B/s
    check('匀速：速度保持稳定', m.push(2048, 3000), 1024);
}

/* ---------- 字节没有推进（停滞）---------- */
{
    const m = createSpeedMeter(5000);
    m.push(1000, 1000);
    check('停滞：字节没变时速度为 0', m.push(1000, 2000), 0);
    check('停滞：继续没变仍为 0', m.push(1000, 5000), 0);
    check('恢复：又推进后速度恢复', m.push(5000, 6000) > 0, true);
}

/* ---------- 窗口滚动：旧样本被丢弃 ---------- */
{
    const m = createSpeedMeter(5000);
    m.push(0, 0);          // t=0
    m.push(10000, 1000);   // t=1s，已下 10KB
    // 到 t=8s，早期样本应被清出窗口，只剩近期样本
    const speed = m.push(20000, 8000);
    // 窗口内（>3s 的样本被清）后应是 8s 附近的增量速率，而不是 0→8s 的平均
    check('窗口滚动：速度按窗口内增量算，不被远古样本拉平', speed > 0, true);
    check('窗口滚动：速度不会超过窗口起点外的平均', speed < 20000 / 8 * 3, true);
}

/* ---------- 异常输入 ---------- */
{
    const m = createSpeedMeter(5000);
    m.push(500, 1000);
    check('时间倒退：dt<=0 时返回 0', m.push(900, 900), 0);
    check('字节回退（重置）：返回 0', (() => {
        const m2 = createSpeedMeter(5000);
        m2.push(10000, 1000);
        return m2.push(0, 2000);
    })(), 0);
}

/* ---------- 格式化 ---------- */
check('格式化：0 返回空串', fmtSpeed(0), '');
check('格式化：负数返回空串', fmtSpeed(-1), '');
check('格式化：小于 1KB/s 显示 <1 KB/s', fmtSpeed(500), '<1 KB/s');
check('格式化：1KB/s 级别保留一位小数', fmtSpeed(1024 * 2.5), '2.5 KB/s');
check('格式化：大速度取整', fmtSpeed(1024 * 512), '512 KB/s');
check('格式化：非法值不崩', fmtSpeed(null), '');

/* ---------- 停滞判据（只看有没有推进，不看速度） ---------- */
const T0 = 1700000000000;
check('停滞：14.9 秒未推进 → 不算卡死', isStalled(T0, T0 + 14900), false);
check('停滞：刚好 15 秒 → 判卡死', isStalled(T0, T0 + 15000), true);
check('停滞：30 秒未推进 → 判卡死', isStalled(T0, T0 + 30000), true);
check('停滞：刚推进过 → 不算卡死', isStalled(T0 + 29000, T0 + 30000), false);
check('停滞：尚未开始下载（时间戳 0）不误判', isStalled(0, T0), false);

const failed = results.filter((r) => !r.ok);
console.log('\n结果：' + (results.length - failed.length) + '/' + results.length + ' 通过');
process.exit(failed.length ? 1 : 0);
