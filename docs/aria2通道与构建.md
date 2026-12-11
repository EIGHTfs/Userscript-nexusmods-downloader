# aria2 通道与构建

描述当前实现：aria2 通道怎么工作、构建怎么产出、哪些约束是实测出来的。

## aria2 通道

### 协议层（`src/channel/`）

| 文件 | 职责 |
|---|---|
| `aria2-rpc.ts` | JSON-RPC 请求体、响应解析、`GM_xmlhttpRequest` 传输 |
| `aria2-tasks.ts` | 任务字段归一、`addUri` / `tellStatus` / `tellActive` / `tellStopped` / `getGlobalStat` |
| `aria2-send.ts` | 发送器：发任务 + 轮询订阅 + 移除 |
| `aria2-claim.ts` | 任务匹配：认领活动任务、回填已完成记录 |

约束（实测，改动前先看）：

- **token 放在 `params[0]`**，形如 `"token:xxx"`，不是 HTTP 头；未配置时该项不传。
- **`dir` 必须是绝对路径**：它覆盖 aria2 自己的 `--dir`，相对路径会落到进程工作目录。
- **`out` 只在文件名带扩展名时才传**：把站点显示标题当文件名传过去，会下出无扩展名文件。
- **`tellStopped` 的 offset 从最早那条数起**：取最近一批要用负 offset；手动回填要先问
  `getGlobalStat().numStopped` 再倒推起点，直接取 `0..N` 拿到的是最老的一批。
- **轮询而不是 WebSocket**：事件推送要额外开端口、跨主机更容易被环境拦掉；
  1 秒一次的 `tellStatus` 够用，且随时能停。

### 发送与订阅

```
点击「→ aria2」
  ├─ 判重一：本地已有该 fileId 的下载记录 → 不发（aria2 会立刻判完成，只白刷状态行）
  ├─ 判重二：`fileId → gid` 表里已有 → 不发（多一条轮询会抢同一行进度）
  ├─ 解析直链 → 拼 `dir`（归档根 + 游戏名/Mod名）、`out`（CDN 真名）
  ├─ addUri → 拿 gid → 登记 `fileId → gid`
  └─ watch(gid)：1 秒轮询，进度写行内与总进度表（来源标 aria2）
```

**收尾只在一处**（`finishAria2`）：摘登记 → 停轮询 → 写已下载 → 点亮徽章 → 清总进度 → 写状态行。
这几个动作分散在发送与轮询两处各写一遍，必然漏掉一两个。

### 刷新后接回

- **认领活动任务**：`tellActive` → 按 CDN URL 取 modId → 匹配 fileId → 恢复订阅。
  已完成但页面还不知道的，直接补记。
- **回填已完成**：任务一结束就离开活动列表，所以「关页面期间下完」只能扫 `tellStopped`。
  - 自动：页面就绪时扫最近 100 条，只处理当前 mod；
  - 手动：设置面板的按钮，扫最近 1000 条，**跨 mod**，按 `gameId/modId` 分组各查一次文件列表
    （失败也缓存，免得同 mod 后续文件反复重试同一个坏请求），结果分「新增 / 已存在 / 跳过 / 失败」。

两个前置条件（文件列表就绪 + aria2 连通）都由异步决定，所以在两侧各推一次，都满足才动手。

### 文件匹配

CDN 文件名形如 `标题-<modId>-<fileId>-<版本>-<时间戳>.zip`。匹配从严到宽：

1. 用已知 modId 精确切出 fileId，直接对号；
2. 接口给的 uri 与文件名一致；
3. 「标题 + 版本」完全一致；
4. 接口名是解析名的前缀且版本一致 —— **且必须唯一**，同前缀多个文件宁可认不出，也不能认错。

不要从文件名里的数字硬解析 fileId：`Character Anti Censorship 99 P-...` 里的 `997` 是 modId，
真实 fileId 是另一个数，只能靠 `modFiles(modId, gameId)` 查回来。

### 图片投递

分批（批大小 = 图片批量上限），批间让出一拍；**发送成功才计数**，失败那张下次能重投。
落点由设置决定：默认 `<归档根>/<游戏名>/<Mod名>/images/`，关掉开关就与 mod 文件同目录。

## 构建

```
package.json.version        ← 版本唯一真相源（userscript 的 @version 由构建取它）
vite.config.ts              ← 元数据（name / namespace / description / match / grant）
src/core/brand.ts           ← 内部前缀唯一出处（标签名、存储键、事件名、属性名都由它生成）
dist/*.user.js              ← 单文件产物，IIFE 格式（油猴不支持单文件 ESM）
```

- **元数据只写一次**：`@version` 不手写，避免与 `package.json` 漂移。
- **前缀不许散落**：源码与注释里出现当前/历史前缀字面量会被门禁拦下，一律走生成器。
- **事件名集中**：自定义事件的监听与派发都从 `core/events` 取，裸字符串会被门禁拦。

### 门禁

```bash
npm run typecheck   # tsc --noEmit
npm test            # 单元测试（含前缀扫描、事件名扫描、源码契约）
npm run build       # 产物
```

CI 在 push / PR 时跑同一串命令，并通过 artifact 上传产物。

## 已实测事实

- N 网下载链接的鉴权在 URL 的 `md5` / `expires` / `user_id` 参数里，**不需要页面 cookie**；
  带凭据请求 CDN 反而会被跨域策略挡下（CDN 返回 `*` 时不允许带凭据）。
- 下载链接支持 Range（HTTP 206），分段续传有效。
- `tellStopped` 的记录里有 `files[].uris[].uri`，能拿到原始下载 URL。
- `gameId` 在 CDN URL 路径的第一段（`/<gameId>/<modId>/...`）。
- aria2 默认 `downloadMode`/`--max-download-result` 等参数会影响任务历史长度，回填上限按它取。
