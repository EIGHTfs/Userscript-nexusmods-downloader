import { describe, expect, it } from 'vitest';
import { backfillFromFinished, claimTasks, pickFileIdByUrl, summarizeSkipReasons, type ClaimFile } from '../src/channel/aria2-claim';
import type { Aria2Task } from '../src/channel/aria2-tasks';

/**
 * 认领的匹配规则。
 *
 * 重点覆盖「旧实现会错配」的情况：CDN 名里的版本段是贪婪匹配，
 * 遇到多位数 fileId（如 2101）时会把 fileId 一起吃进版本。
 * 现在用已知 modId 当锚点把 fileId 单独切出来，这类名字也能对号。
 */

const MOD_ID = '856';

const FILES: ClaimFile[] = [
  { fileId: '2101', name: 'Chenxing Eternal Watch', version: '2.0' },
  { fileId: '2102', name: 'Chenxing Eternal Watch Extra', version: '2.0' },
  { fileId: '3001', name: 'Another File', version: '1.0' },
];

function taskOf(uri: string, status = 'active'): Aria2Task {
  return {
    gid: 'gid-1',
    status,
    completedLength: 1,
    totalLength: 2,
    downloadSpeed: 0,
    files: [{ path: '/x', uri }],
    errorMessage: '',
  };
}

const cdn = (leaf: string, modId = MOD_ID): string =>
  `https://files.nexus-cdn.com/5577/${modId}/${encodeURIComponent(leaf)}?md5=sig&expires=1`;

describe('fileId 匹配', () => {
  it('一级：多位数 fileId 也能精确对上（旧实现会错配的情况）', () => {
    expect(pickFileIdByUrl(FILES, `Chenxing Eternal Watch-${MOD_ID}-2101-2-0-1762702023.zip`, MOD_ID)).toBe('2101');
  });

  it('一级：同标题不同 fileId 靠 fileId 区分，不会撞车', () => {
    expect(pickFileIdByUrl(FILES, `Chenxing Eternal Watch-${MOD_ID}-2102-2-0-1762702023.zip`, MOD_ID)).toBe('2102');
  });

  it('二级：接口给了 uri 且与文件名一致时直接命中', () => {
    const files: ClaimFile[] = [{ fileId: '9001', name: 'x', version: '1.0', uri: 'some-file.zip' }];
    expect(pickFileIdByUrl(files, 'some-file.zip')).toBe('9001');
  });

  it('三级：没有已知 modId 时退回旧解析，按「标题 + 版本」匹配', () => {
    const files: ClaimFile[] = [{ fileId: '7001', name: 'Plain Name', version: '1.5' }];
    // 文件名仍是 标题-modId-fileId-版本-时间戳 的形态，但调用方没给 modId
    expect(pickFileIdByUrl(files, 'Plain Name-1-1-5-1762702023.zip')).toBe('7001');
  });

  it('前缀匹配必须唯一：同前缀的多个文件宁可认不出', () => {
    // 两个文件都以上面的标题开头且版本相同，无法确定是哪个
    const files: ClaimFile[] = [
      { fileId: '8001', name: 'Same', version: '1.0' },
      { fileId: '8002', name: 'Same', version: '1.0' },
    ];
    expect(pickFileIdByUrl(files, 'Same Extra-1-0-1762702023.zip')).toBe('');
  });

  it('名字完全对不上时返回空串，不硬猜', () => {
    expect(pickFileIdByUrl(FILES, 'Completely Different-856-9999-1-0-1762702023.zip', MOD_ID)).toBe('');
  });
});

describe('认领结果', () => {
  it('属于当前 mod 的任务被认领', () => {
    const result = claimTasks({
      tasks: [taskOf(cdn(`Chenxing Eternal Watch-${MOD_ID}-2101-2-0-1762702023.zip`))],
      files: FILES,
      modId: MOD_ID,
    });
    expect(result.claimed).toHaveLength(1);
    expect(result.claimed[0]).toMatchObject({ gid: 'gid-1', fileId: '2101', completed: false });
    expect(result.skipped).toHaveLength(0);
  });

  it('已完成的任务标记 completed，交给调用方补账', () => {
    const result = claimTasks({
      tasks: [taskOf(cdn(`Chenxing Eternal Watch-${MOD_ID}-2101-2-0-1762702023.zip`), 'complete')],
      files: FILES,
      modId: MOD_ID,
    });
    expect(result.claimed[0].completed).toBe(true);
  });

  it('非 CDN 直链、别的 mod、匹配不到、不在列表：逐条记原因', () => {
    const result = claimTasks({
      tasks: [
        taskOf('https://example.com/file.zip'),
        taskOf(cdn('Other Mod-999-1-1-0-1762702023.zip', '999')),
        taskOf(cdn('Unknown File-856-8888-1-0-1762702023.zip')),
        taskOf(cdn('Another File-856-3001-1-0-1762702023.zip')),
      ],
      // 第三个任务的文件不在列表里：列表只有三条，8888 匹配不到
      files: FILES,
      modId: MOD_ID,
    });

    const reasons = result.skipped.map((item) => item.reason);
    expect(reasons).toContain('不是 N 网 CDN 直链');
    expect(reasons).toContain('不属于当前 mod');
    expect(reasons).toContain('匹配不到 fileId');
    // 最后一条是能在列表里找到的，应该被认领
    expect(result.claimed.map((item) => item.fileId)).toContain('3001');
  });

  it('文件列表为空时什么都不认领（避免把进度画到空列表上）', () => {
    const result = claimTasks({
      tasks: [taskOf(cdn(`Chenxing Eternal Watch-${MOD_ID}-2101-2-0-1762702023.zip`))],
      files: [],
      modId: MOD_ID,
    });
    expect(result.claimed).toHaveLength(0);
  });
});

describe('跳过原因汇总', () => {
  it('按原因归类计数，不铺明细', () => {
    const text = summarizeSkipReasons([
      { gid: 'a', reason: '不属于当前 mod' },
      { gid: 'b', reason: '不属于当前 mod' },
      { gid: 'c', reason: '匹配不到 fileId' },
    ]);
    expect(text).toBe('不属于当前 mod 2、匹配不到 fileId 1');
  });

  it('空列表返回空串', () => {
    expect(summarizeSkipReasons([])).toBe('');
  });

  it('缺原因时归到「未知原因」，不会出现 undefined', () => {
    const text = summarizeSkipReasons([{ gid: 'a', reason: '' }]);
    expect(text).toContain('未知原因');
  });
});

describe('已完成任务回填', () => {
  const stoppedTask = (uri: string, status = 'complete', gid = 'g1'): Aria2Task => ({
    gid,
    status,
    completedLength: 100,
    totalLength: 100,
    downloadSpeed: 0,
    files: [{ path: '/x', uri }],
    errorMessage: '',
  });

  const cdnLeaf = (leaf: string, modId = MOD_ID): string =>
    `https://files.nexus-cdn.com/5577/${modId}/${encodeURIComponent(leaf)}?md5=sig`;

  it('完成的任务被补记，返回需要标记的 fileId', () => {
    const result = backfillFromFinished({
      tasks: [stoppedTask(cdnLeaf(`Chenxing Eternal Watch-${MOD_ID}-2101-2-0-1762702023.zip`))],
      files: FILES,
      modId: MOD_ID,
      isDownloaded: () => false,
    });
    expect(result.marked).toEqual(['2101']);
    expect(result.already).toEqual([]);
  });

  it('已有记录的文件进 already，不重复标记（幂等）', () => {
    const result = backfillFromFinished({
      tasks: [stoppedTask(cdnLeaf(`Chenxing Eternal Watch-${MOD_ID}-2101-2-0-1762702023.zip`))],
      files: FILES,
      modId: MOD_ID,
      isDownloaded: (fileId) => fileId === '2101',
    });
    expect(result.marked).toEqual([]);
    expect(result.already).toEqual(['2101']);
  });

  it('中断与删除的任务不标记（文件可能只写了一半）', () => {
    const result = backfillFromFinished({
      tasks: [
        stoppedTask(cdnLeaf(`Chenxing Eternal Watch-${MOD_ID}-2101-2-0-1762702023.zip`), 'error'),
        stoppedTask(cdnLeaf(`Chenxing Eternal Watch-${MOD_ID}-2102-2-0-1762702023.zip`), 'removed', 'g2'),
      ],
      files: FILES,
      modId: MOD_ID,
      isDownloaded: () => false,
    });
    expect(result.marked).toEqual([]);
  });

  it('别的 mod 的任务被跳过并记账', () => {
    const result = backfillFromFinished({
      tasks: [stoppedTask(cdnLeaf('Other Mod-999-1-1-0-1762702023.zip', '999'))],
      files: FILES,
      modId: MOD_ID,
      isDownloaded: () => false,
    });
    expect(result.marked).toEqual([]);
    expect(result.skipped.map((item) => item.reason)).toContain('不属于当前 mod');
  });

  it('同一个文件出现在多条记录里只处理一次', () => {
    const uri = cdnLeaf(`Chenxing Eternal Watch-${MOD_ID}-2101-2-0-1762702023.zip`);
    const result = backfillFromFinished({
      tasks: [stoppedTask(uri, 'complete', 'g1'), stoppedTask(uri, 'complete', 'g2')],
      files: FILES,
      modId: MOD_ID,
      isDownloaded: () => false,
    });
    expect(result.marked).toEqual(['2101']);
  });

  it('文件列表为空时什么都不做（避免把记录写到空列表上）', () => {
    const result = backfillFromFinished({
      tasks: [stoppedTask(cdnLeaf(`Chenxing Eternal Watch-${MOD_ID}-2101-2-0-1762702023.zip`))],
      files: [],
      modId: MOD_ID,
      isDownloaded: () => false,
    });
    expect(result).toEqual({ marked: [], already: [], skipped: [] });
  });
});

/**
 * 站点现在会发内容哈希直链，URL 里没有任何 mod/file 信息。
 *
 * 下面这条是实测从 aria2 里取的原始数据（合集「Just Body Physics r1」里正在下载的一项）：
 *   uri  : https://files.nexus-cdn.com/17/cd/25/17cd25d9-…?md5=…&expires=…&user_id=…
 *   path : …/Just Body Physics r1/BodySlide and Outfit Studio/BodySlide and Outfit Studio.zip
 * 这种任务靠 URL 永远认不出，只能靠落盘路径（父目录名 / 末段去扩展名）。
 */
describe('内容哈希直链靠落盘路径认领', () => {
  const HASH_URI =
    'https://files.nexus-cdn.com/17/cd/25/17cd25d9-e46b-49dc-b5f0-d74cb502bde1?md5=mCooue8kCUFIeeXbwOa7rQ&expires=1797059523&user_id=177624066';

  const collectionFiles: ClaimFile[] = [
    { fileId: '600100', name: 'BodySlide and Outfit Studio', version: '5.6.3' },
    { fileId: '852863', name: 'CBPC - Physics with Collisions for SSE and VR', version: '1.5.1' },
  ];

  function taskWithPath(path: string, status = 'active'): Aria2Task {
    return {
      gid: 'gid-hash',
      status,
      completedLength: 512,
      totalLength: 1024,
      downloadSpeed: 0,
      files: [{ path, uri: HASH_URI }],
      errorMessage: '',
    };
  }

  it('父目录名等于 mod 名时能认出来', () => {
    const task = taskWithPath(
      '/downloads/Skyrim Special Edition/Just Body Physics r1/BodySlide and Outfit Studio/BodySlide and Outfit Studio.zip',
    );
    const { claimed, skipped } = claimTasks({ tasks: [task], files: collectionFiles });
    expect(skipped).toEqual([]);
    expect(claimed).toHaveLength(1);
    expect(claimed[0].fileId).toBe('600100');
    expect(claimed[0].status).toBe('active');
  });

  it('末段去扩展名等于 mod 名时也能认出来', () => {
    const task = taskWithPath('/downloads/Skyrim Special Edition/Just Body Physics r1/BodySlide and Outfit Studio.zip');
    const { claimed } = claimTasks({ tasks: [task], files: collectionFiles });
    expect(claimed[0]?.fileId).toBe('600100');
  });

  it('路径也对不上时仍然跳过，不瞎认', () => {
    const task = taskWithPath('/downloads/未知目录/未知文件.zip');
    const { claimed, skipped } = claimTasks({ tasks: [task], files: collectionFiles });
    expect(claimed).toEqual([]);
    expect(skipped[0]?.reason).toBe('不是 N 网 CDN 直链');
  });
});

/**
 * 标准文件名但 fileId 与合集清单不一致。
 *
 * 实测例子：`XP32 Maximum Skeleton Special Extended-1988-5-06-1707663131.7z`
 * —— 名字里 fileId 是 5，而合集 revision 锁定的那个文件是另一个 fileId。
 * 用户下的常常是该 mod 的另一个文件，所以按 fileId 永远认不出来。
 * 合集里一个 mod 只有一个文件，modId 才是唯一键。
 */
describe('按 modId 兜底认领', () => {
  const xp32 = 'XP32 Maximum Skeleton Special Extended-1988-5-06-1707663131.7z';

  it('fileId 与清单不一致时，按 modId 认回来', () => {
    const files: ClaimFile[] = [
      { fileId: '469854', name: 'XP32 Maximum Skeleton Special Extended', version: '5.06', modId: 1988 },
    ];
    const { claimed, skipped } = claimTasks({ tasks: [taskOf(cdn(xp32, '1988'))], files });
    expect(skipped).toEqual([]);
    expect(claimed[0]?.fileId).toBe('469854');
  });

  it('同一个 mod 有多个文件时不按 modId 乱认（详情页就是这种情况）', () => {
    const files: ClaimFile[] = [
      { fileId: '1', name: 'A', version: '1.0', modId: 1988 },
      { fileId: '2', name: 'B', version: '1.0', modId: 1988 },
    ];
    const { claimed, skipped } = claimTasks({ tasks: [taskOf(cdn(xp32, '1988'))], files });
    expect(claimed).toEqual([]);
    expect(skipped[0]?.reason).toBe('匹配不到 fileId');
  });

  it('modId 对不上时不认（防止把别的 mod 的任务画到这一行）', () => {
    const files: ClaimFile[] = [
      { fileId: '469854', name: 'XP32 Maximum Skeleton Special Extended', version: '5.06', modId: 9999 },
    ];
    const { claimed } = claimTasks({ tasks: [taskOf(cdn(xp32, '1988'))], files });
    expect(claimed).toEqual([]);
  });
});
