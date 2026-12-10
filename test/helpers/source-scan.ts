import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 源码扫描辅助：给「契约门禁」用。
 *
 * 门禁失败时如果只报文件名，排查还得手动 grep 一遍；
 * 这里统一返回「相对路径:行号  命中行内容」，失败信息本身就能定位。
 */

export const SOURCE_ROOT = fileURLToPath(new URL('../../src', import.meta.url));

export interface SourceFile {
  /** 相对 src/ 的路径，便于直接点开 */
  path: string;
  lines: string[];
}

export function listSourceFiles(dir = SOURCE_ROOT): SourceFile[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return listSourceFiles(full);
    if (!entry.endsWith('.ts')) return [];
    return [{ path: full.slice(SOURCE_ROOT.length), lines: readFileSync(full, 'utf8').split('\n') }];
  });
}

/** 逐行匹配，返回可直接贴进失败信息的定位串 */
export function findViolations(pattern: RegExp, options: { skip?: string[] } = {}): string[] {
  const skip = options.skip ?? [];
  const hits: string[] = [];
  for (const file of listSourceFiles()) {
    if (skip.some((name) => file.path.endsWith(name))) continue;
    file.lines.forEach((line, index) => {
      pattern.lastIndex = 0;
      if (!pattern.test(line)) return;
      const trimmed = line.trim();
      const shown = trimmed.length > 110 ? `${trimmed.slice(0, 110)}…` : trimmed;
      hits.push(`${file.path}:${index + 1}  ${shown}`);
    });
  }
  return hits;
}
