import { type Aria2Config, type HttpPost } from './aria2-rpc';
import { type Aria2Task, addUri, pauseTask, removeTask, tellStatus, unpauseTask } from './aria2-tasks';

/**
 * aria2 发送器：发任务 + 轮询进度，收尾动作只在这里实现一次。
 *
 * 为什么强调「只一处」：任务完成时要同时做四件事——摘进度登记、写已下载记录、
 * 点亮那一行徽章、更新状态行。发送路径与刷新认领路径各写一遍，必然漏掉一两个，
 * 表现就是「下载完了徽章不亮」或「总进度条不消失」。
 *
 * 为什么用轮询而不是 WebSocket：aria2 的事件推送要额外开端口、跨主机连接也更容易
 * 被环境拦掉；1 秒一次的 tellStatus 足够，而且随时能停。
 */

export interface SendRequest {
  url: string;
  /** 归档目录；必须是绝对路径，相对路径会落到 aria2 进程的工作目录 */
  dir?: string;
  /** 期望落盘名；不带扩展名时不要传 */
  out?: string;
}

export interface WatchHandle {
  stop: () => void;
}

export interface Aria2SenderLike {
  send: (request: SendRequest) => Promise<string>;
  watch: (gid: string, onUpdate: (task: Aria2Task) => void) => WatchHandle;
  /** 终止任务：已下字节不保留在队列里 */
  remove: (gid: string) => Promise<void>;
  /** 暂停：保留已下字节与队列位置，恢复后接着下 */
  pause: (gid: string) => Promise<void>;
  /** 继续一个被暂停的任务 */
  unpause: (gid: string) => Promise<void>;
}

export interface SenderOptions {
  /** 单任务连接数 */
  connections?: number;
  /** 轮询间隔 */
  intervalMs?: number;
}

export function createSender(post: HttpPost, config: Aria2Config, options: SenderOptions = {}): Aria2SenderLike {
  const connections = options.connections;
  const intervalMs = Math.max(200, options.intervalMs ?? 1000);

  return {
    async send(request) {
      return addUri(post, config, {
        url: request.url,
        dir: request.dir,
        out: request.out,
        connections,
      });
    },

    watch(gid, onUpdate) {
      let stopped = false;
      // Node 的定时器返回对象、浏览器返回数字，统一用 ReturnType 免得两边都对不上
      let timer: ReturnType<typeof setInterval> | null = null;

      const stop = (): void => {
        if (stopped) return;
        stopped = true;
        if (timer !== null) clearInterval(timer);
        timer = null;
      };

      const tick = async (): Promise<void> => {
        if (stopped) return;

        let task: Aria2Task | null;
        try {
          task = await tellStatus(post, config, gid);
        } catch {
          // 一次查失败不是终态：网络抖动、标签页切到后台被浏览器挂起都会走到这里。
          // 这时任务在服务端往往照旧在下，停掉轮询或报错都会把还在跑的任务标成「中断」
          return;
        }
        if (stopped) return;

        // gid 真的查不到了（完成出队、被删、或 aria2 重启清空历史）。
        // 不能只停轮询就完事：上层还挂着这个任务的进度登记，不收尾会让总进度永远卡住。
        // 网络失败/超时走的是上面的 catch，不会被当成「任务消失」，两者已经分开。
        if (!task) {
          stop();
          onUpdate({
            gid,
            status: 'removed',
            completedLength: 0,
            totalLength: 0,
            downloadSpeed: 0,
            files: [],
            errorMessage: 'aria2 里已经没有这个任务了',
          });
          return;
        }

        onUpdate(task);
        if (task.status === 'complete' || task.status === 'error' || task.status === 'removed') stop();
      };

      timer = setInterval(() => void tick(), intervalMs);
      // 立刻来一次，别让调用方白等一个间隔
      void tick();

      return { stop };
    },

    async remove(gid) {
      await removeTask(post, config, gid);
    },

    async pause(gid) {
      await pauseTask(post, config, gid);
    },

    async unpause(gid) {
      await unpauseTask(post, config, gid);
    },
  };
}
