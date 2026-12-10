import { describe, expect, it } from 'vitest';
import { NAME_CHAR_MAP, applyCharMap } from '../src/core/filename-map';
import { sanitizeFileName } from '../src/core/filename';
import { archiveFolderPath, sanitizeFolderName } from '../src/core/archive';

describe('字符映射表', () => {
  it('长键优先：冒号+空格整体换成全角冒号，而不是先被冒号规则吃掉', () => {
    expect(applyCharMap('Re: 某某')).toBe('Re：某某');
    // 表若没按长度排序，这里会退化成一堆空格——这正是长键优先要防的
    expect(applyCharMap('A: B: C')).toBe('A：B：C');
  });

  it('单独出现的冒号换成空格（没有紧邻空格时按短键处理）', () => {
    expect(applyCharMap('a:b')).toBe('a b');
  });

  it('伪转义写法还原成全角冒号', () => {
    expect(applyCharMap('标题#Uff1a副标题')).toBe('标题：副标题');
  });

  it('文件系统保留符号换成空格', () => {
    expect(applyCharMap('a<b>c"d/e\\f|g?h*i')).toBe('a b c d e f g h i');
  });

  it('映射表按长度降序排列（改表时这条会兜住排序错误）', () => {
    const lengths = NAME_CHAR_MAP.map(([from]) => from.length);
    const sorted = [...lengths].sort((left, right) => right - left);
    expect(lengths).toEqual(sorted);
  });

  it('自定义表可替换默认行为，空键被跳过', () => {
    expect(applyCharMap('a/b', [['/', '-']])).toBe('a-b');
    expect(applyCharMap('a/b', [['', 'x']])).toBe('a/b');
  });
});

describe('文件名走映射表', () => {
  it('表里列出的符号换成空格并折叠空白', () => {
    expect(sanitizeFileName('a/b:c*d?.zip')).toBe('a b c d .zip');
  });

  it('冒号+空格得到可读的全角冒号，不再出现下划线', () => {
    const name = sanitizeFileName('Re: 某个 Mod.zip');
    expect(name).toBe('Re：某个 Mod.zip');
    expect(name).not.toContain('_');
  });

  it('表里没覆盖到的控制字符仍然下划线兜底', () => {
    expect(sanitizeFileName('a\u0001b.zip')).toBe('a_b.zip');
  });

  it('长度截断仍保住扩展名', () => {
    const long = sanitizeFileName(`${'x'.repeat(200)}.7z`);
    expect(long.length).toBeLessThanOrEqual(120);
    expect(long.endsWith('.7z')).toBe(true);
  });
});

describe('目录名走同一张表', () => {
  it('游戏名里的冒号变全角，目录更可读', () => {
    expect(sanitizeFolderName('Snowbreak: Containment Zone')).toBe('Snowbreak：Containment Zone');
  });

  it('目录名里的斜杠仍需替换，否则会多建一层', () => {
    expect(sanitizeFolderName('Haru/Purelight')).toBe('Haru Purelight');
  });

  it('归档路径两级都套用同一张表', () => {
    expect(archiveFolderPath('Snowbreak: Containment Zone', 'Re: Haru')).toBe(
      'Snowbreak：Containment Zone/Re：Haru',
    );
  });

  it('游戏名缺失时只留 Mod 名一级', () => {
    expect(archiveFolderPath('', 'Re: Haru')).toBe('Re：Haru');
  });
});
