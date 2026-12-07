#!/usr/bin/env node
/**
 * 构建脚本：把三个源拼成根目录那个单文件油猴脚本。
 *
 *   src/meta.txt         UserScript 元数据（含 @version）
 *   src/main.js          主脚本正文（不含元数据，组件处留占位标记）
 *   lib/aria2-sender.js  组件源（独立维护，可对外复用）
 *        ↓
 *   nexus-mods-plus.user.js   产物（唯一发布物，油猴/脚本猫装的就是它）
 *
 * 为什么要构建而不是继续手工内联：
 * 油猴脚本必须是单文件，但组件要在 lib/ 里独立维护。以前靠"手抄 + 一致性测试"
 * 守两份副本，等于每次改组件都要手工同步一遍。改成构建后只有一份真相（lib），
 * 产物由机器生成，人不再参与搬运。
 *
 * 版本号只有一处真相：src/meta.txt 的 @version。src/main.js 里的 const VERSION
 * 必须跟它一致——不一致就报错退出，不静默产出「元数据 1.8.0 / 代码 1.8.1」这种
 * 自相矛盾的产物（脚本管理器和脚本内提示会显示成两个版本）。
 *
 * 用法：
 *   node scripts/build.mjs                  构建并写产物
 *   node scripts/build.mjs --check          只校验产物是否与源同步（陈旧则退出码 1）
 *   node scripts/build.mjs --sync-version   把 src/main.js 的 VERSION 改成 meta 的值再构建
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const META_PATH = path.join(repoRoot, 'src', 'meta.txt');
const MAIN_PATH = path.join(repoRoot, 'src', 'main.js');
const COMPONENT_PATH = path.join(repoRoot, 'lib', 'aria2-sender.js');
const OUTPUT_PATH = path.join(repoRoot, 'nexus-mods-plus.user.js');

// 占位标记：src/main.js 里的这一行会被组件全文替换掉。
// 整行匹配而不是子串替换——占位行带缩进，子串替换会把组件第一行顶偏。
const INJECT_MARKER = '// __INJECT_ARIA2_SENDER__';
const VERSION_PATTERN = /^(\s*const VERSION = ')([\w.-]+)(';)/m;
const META_VERSION_PATTERN = /^\/\/\s*@version\s+([\w.-]+)\s*$/m;

/** 从元数据里取 @version */
export function readMetaVersion(meta) {
    const matched = META_VERSION_PATTERN.exec(String(meta || ''));
    return matched ? matched[1] : '';
}

/**
 * 把三个源拼成产物。纯函数：不读盘、不写盘，便于单测覆盖各种出错分支。
 * 返回 { ok, error?, output?, version? }。
 */
export function buildFromSources(sources) {
    const meta = String((sources && sources.meta) || '');
    const main = String((sources && sources.main) || '');
    const component = String((sources && sources.component) || '');

    const version = readMetaVersion(meta);
    if (!version) return { ok: false, error: 'src/meta.txt 里没有 @version' };
    if (meta.indexOf('// ==/UserScript==') < 0) return { ok: false, error: 'src/meta.txt 不完整：缺少 ==/UserScript==' };

    const versionLine = VERSION_PATTERN.exec(main);
    if (!versionLine) return { ok: false, error: 'src/main.js 里找不到 `const VERSION = ...`' };
    const codeVersion = versionLine[2];
    if (codeVersion !== version) {
        return {
            ok: false,
            error: '版本号不一致：src/meta.txt 的 @version 是 ' + version +
                '，src/main.js 的 const VERSION 是 ' + codeVersion +
                '（改完再构建，或用 --sync-version 让代码跟随元数据）',
            version: version,
            codeVersion: codeVersion
        };
    }

    if (!component.trim()) return { ok: false, error: 'lib/aria2-sender.js 是空的' };
    if (component.indexOf('customElements.define') < 0) {
        return { ok: false, error: 'lib/aria2-sender.js 不像组件源：没有 customElements.define' };
    }

    const mainLines = main.replace(/\s+$/, '').split('\n');
    const markerCount = mainLines.filter((line) => line.trim() === INJECT_MARKER).length;
    if (markerCount !== 1) {
        return {
            ok: false,
            error: 'src/main.js 里应恰好有 1 个注入标记 ' + INJECT_MARKER + '，实际 ' + markerCount + ' 个'
        };
    }

    const componentBody = component.replace(/\s+$/, '');
    const injectedLines = [];
    mainLines.forEach((line) => {
        if (line.trim() === INJECT_MARKER) injectedLines.push(componentBody);
        else injectedLines.push(line);
    });

    // 元数据与正文之间留一个空行，与手工维护时的排版一致
    const output = meta.replace(/\s+$/, '') + '\n\n' + injectedLines.join('\n') + '\n';

    if (output.indexOf(INJECT_MARKER) >= 0) {
        return { ok: false, error: '注入后产物里仍残留占位标记，构建逻辑有问题' };
    }

    // 产物必须能通过语法编译（只编译不执行）：把语法错误挡在产物落盘之前，
    // 免得写出一个装了就让脚本管理器报错的版本
    try {
        new vm.Script(output, { filename: OUTPUT_PATH });
    } catch (error) {
        return { ok: false, error: '产物语法不通过：' + ((error && error.message) || error) };
    }

    return { ok: true, output: output, version: version };
}

/** 把 src/main.js 的 const VERSION 改成给定版本，返回改后的全文 */
export function rewriteVersion(main, version) {
    return String(main).replace(VERSION_PATTERN, (whole, before, current, after) => before + version + after);
}

/* ---------- CLI ---------- */

function readSources() {
    return {
        meta: fs.readFileSync(META_PATH, 'utf8'),
        main: fs.readFileSync(MAIN_PATH, 'utf8'),
        component: fs.readFileSync(COMPONENT_PATH, 'utf8')
    };
}

function main_cli(argv) {
    const flags = argv.slice(2);
    if (flags.indexOf('--help') >= 0 || flags.indexOf('-h') >= 0) {
        console.log('用法：node scripts/build.mjs [--check] [--sync-version]');
        return 0;
    }

    let sources = readSources();

    if (flags.indexOf('--sync-version') >= 0) {
        const metaVersion = readMetaVersion(sources.meta);
        const current = VERSION_PATTERN.exec(sources.main);
        if (!metaVersion) {
            console.error('✗ src/meta.txt 里没有 @version，无从同步');
            return 1;
        }
        if (!current) {
            console.error('✗ src/main.js 里找不到 const VERSION，无从同步');
            return 1;
        }
        if (current[2] !== metaVersion) {
            const updated = rewriteVersion(sources.main, metaVersion);
            fs.writeFileSync(MAIN_PATH, updated, 'utf8');
            console.log('↻ src/main.js 的 VERSION：' + current[2] + ' → ' + metaVersion);
            sources = readSources();
        }
    }

    const built = buildFromSources(sources);
    if (!built.ok) {
        console.error('✗ 构建失败：' + built.error);
        return 1;
    }

    if (flags.indexOf('--check') >= 0) {
        const existing = fs.existsSync(OUTPUT_PATH) ? fs.readFileSync(OUTPUT_PATH, 'utf8') : '';
        if (existing !== built.output) {
            console.error('✗ 产物与源不同步：改了 src/ 或 lib/ 之后没重新构建（跑 node scripts/build.mjs）');
            return 1;
        }
        console.log('✓ 产物与源同步（版本 ' + built.version + '）');
        return 0;
    }

    fs.writeFileSync(OUTPUT_PATH, built.output, 'utf8');
    const lineCount = built.output.split('\n').length - 1;
    console.log('✓ 已生成 nexus-mods-plus.user.js（版本 ' + built.version + '，' +
        lineCount + ' 行，' + Buffer.byteLength(built.output, 'utf8') + ' 字节）');
    return 0;
}

// 只在直接执行时跑 CLI：被测试 import 时不能产生副作用
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    process.exit(main_cli(process.argv));
}
