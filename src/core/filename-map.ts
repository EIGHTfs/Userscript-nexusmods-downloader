/**
 * 名字里的字符替换表：文件系统不允许的字符换成什么。
 *
 * 为什么外置成一张表：站点的 mod 标题里常出现 `Re: xxx`、`A: B` 这类写法，
 * 一律换成下划线会得到 `Re_ xxx` 这种难看的目录名，而换成全角冒号既可读、
 * 又不违反文件系统规则。哪些字符换成什么属于「口味」，将来想调只改这张表。
 *
 * 两条实现约束：
 *
 * 1. **长键优先**。`': '` 必须先于 `':'` 处理，否则冒号先被换成空格，
 *    `': '` 这条规则就永远匹配不上，全角冒号的效果会静默失效。
 * 2. **按字面替换**，不要拼成字符类正则 —— 表里全是 `\ / * ? " < > |` 这类
 *    正则元字符，拼错一处就会连正常字符一起吃掉。
 *
 * 表里没列到的非法字符（控制字符等）仍然统一替换成下划线，见 filename.ts / archive.ts。
 */

/** 原始表：键是待替换片段，值是替换成什么 */
const RAW_MAP: Array<[string, string]> = [
  // 站点/接口里偶尔出现的伪转义写法（本意应是全角冒号）
  ['#Uff1a', '：'],
  // 「冒号 + 空格」整体换成全角冒号：`Re: xxx` → `Re：xxx`，读起来比下划线顺
  [': ', '：'],
  // 其余一律换成空格，再交给上层折叠多余空白
  ['<', ' '],
  ['>', ' '],
  [':', ' '],
  ['"', ' '],
  ['/', ' '],
  ['\\', ' '],
  ['|', ' '],
  ['?', ' '],
  ['*', ' '],
];

/** 按「长的先替换」排好序；调用方直接用这个，不要自己再排 */
export const NAME_CHAR_MAP: ReadonlyArray<readonly [string, string]> = [...RAW_MAP].sort(
  (left, right) => right[0].length - left[0].length,
);

/** 依次套用替换表；空键会被跳过，避免死循环式替换 */
export function applyCharMap(
  input: string | null | undefined,
  map: ReadonlyArray<readonly [string, string]> = NAME_CHAR_MAP,
): string {
  let text = String(input ?? '');
  for (const [from, to] of map) {
    if (!from) continue;
    text = text.split(from).join(to);
  }
  return text;
}
