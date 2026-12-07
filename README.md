# Nexus Mods 增强（下载增强版）

给 Nexus Mods 加中文界面、筛选排序、AI 翻译，以及**按 mod 归档下载**的油猴脚本。

![下载面板](https://raw.githubusercontent.com/EIGHTfs/nexus-mods-plus-userscript/main/docs/images/download-panel.png)

## 功能

### 下载

| 功能 | 做什么 | 入口 |
|---|---|---|
| 按 mod 归档 | 自动建游戏名/Mod名目录 | 下载面板 |
| 断点续传 | 中断/切后台/刷新后从断点继续 | 自动 |
| 卡死自动重试 | 30 秒无进展自动重发，最多 3 次 | 自动 |
| 手动重试 | 失败后变「重试」，点击再下一次 | 文件行按钮 |
| 下载速度 | 单文件与总进度都显示实时速度 | 进度条 |
| 已下载标记 | 标出下载过的文件 | 文件行徽章 |
| 图片独立下载 | 单独下当前 mod 的预览图原图 | 「下载图片」 |
| 合集批量下载 | 每个 mod 各自一个文件夹，可暂停 | 合集页面板 |
| 下载历史提醒 | 标出有新版本的已下载模组 | 下载面板 |
| 跳过等待页 | 自动跳过下载倒计时 | 自动 |
| **发送到 aria2** | 把链接交给 aria2 多线程下载，不占浏览器带宽 | 文件行「→ aria2」 |
| **图片 → aria2** | 当前 mod 的图片整批交给 aria2，不占浏览器带宽 | 下载面板「图片 → aria2」 |
| **从 aria2 回填已下载** | 把 aria2 里已完成的任务补记成本机「已下载」徽章 | 设置 → aria2 分组 |
| **刷新接回 aria2 进度** | 刷新网页后自动把 aria2 上还在跑的任务认领回面板继续显示进度 | 自动（打开/刷新面板即可） |

### 界面

| 功能 | 做什么 | 入口 |
|---|---|---|
| 界面中文化 | 列表与详情页中文文案、语言徽章 | 自动 |
| 筛选 | 语言、下载量、点赞数、文件体积 | 列表页工具条 |
| 排序 | 发布/更新/下载/点赞/名称/体积/评论/随机 | 列表页工具条 |
| 每页条数 | 20/40/60/80 条，滚到底自动加载 | 列表页工具条 |
| 中文游戏名直达 | 输入中文游戏名跳到对应游戏页 | 浮坞 |
| 身份徽章 | 按 Member/Supporter/Premium 着色 | 下载面板标题 |
| 视图切换 | 点胶囊切换增强/原生视图 | 右下角胶囊 |

### AI 与设置

| 功能 | 做什么 | 入口 |
|---|---|---|
| AI 翻译 | 详情页一键翻译 mod 说明 | 详情页 AI 区 |
| AI 结构化分析 | 安装步骤、依赖、冲突、风险等级 | 详情页 AI 区 |
| 脚本设置面板 | 下载 / 界面 / AI / 调试 四个分组 | 浮坞「⚙ 配置」 |

## 环境要求

| 浏览器 | 脚本管理器 | 归档通道 |
|---|---|---|
| Chrome / Edge | ScriptCat、Tampermonkey | 文件系统通道（可自选目录） |
| Chrome / Edge | Violentmonkey | 文件系统通道（不使用其 GM_download） |
| Firefox | Tampermonkey | 浏览器下载目录 |

## 用法

### 安装

```
https://scriptcat.org/zh-CN/script-show-page/9302
```

装之前先卸掉原版「Nexus Mods 增强 1.3.3」，两个同时装会重复注入。

### 第一次使用

1. 打开任意 mod 详情页，右下角浮坞点「⬇ 下载」
2. 点「选择保存目录」，选一个根目录（支持网络盘）
3. 之后下载自动在该目录下建 `<游戏名>/<Mod名>/`

目录授权只需一次；浏览器重启后若提示过期，再点一次即可。

### 下载面板

```
按 mod 建文件夹      下载时自动建 <游戏名>/<Mod名>/ 目录
下载图片             只下当前 mod 的预览图，不碰压缩包
图片 → aria2         把预览图整批交给 aria2（配好 RPC 地址才出现）
选择保存目录         选根目录；不选则落浏览器默认目录
一键下载 / 重试      下载中显示进度与速度，失败后变「重试」
```

进度条颜色随百分比变化：红 → 橙 → 黄 → 绿。

### 设置面板

```
下载   保存目录、按 mod 建文件夹、图片数上限、合集间隔、跳过等待页
aria2  RPC 地址、Token、归档根目录、并发连接数、测试连接、从 aria2 回填已下载
界面   每页条数、界面中文化、模组语言徽章
AI     API 地址、API Key、模型、测试连通性
调试   角色徽章预览（只看显示效果，不改真实身份）
```

五个分组默认折叠，点标题展开。

### 脚本菜单

```
归档下载：自测能否自动建文件夹      往 NME自测/ 写一张测试图
下载历史：重新检查更新              重新比对已下载模组的版本
下载等待页自动跳过：开 / 关          切换跳过下载倒计时
```

### 产物结构

```
<保存目录>/
└── <游戏名>/
    └── <Mod 标题>/
        ├── <原始文件名>.zip
        ├── 868-1760599327-512078410.png
        └── 868-1760599338-1231626948.png
```

### 关于目录授权

选目录只需一次。浏览器重启后权限会退回待确认，此时面板按钮显示「重新授权：xxx」，点一下即可，**不用重选目录**。

### 已下载标记的取值范围

文件页（`tab=files`）以站点标记为准，最准；其他页面只能靠本机记录（本脚本下载过的），或在面板顶部给一句 mod 级提示。

## 已知边界

| 情况 | 行为 |
|---|---|
| 合集批量下载 | 图片只下封面 1 张 |
| mod 标题含 `\ / : * ? " < > \|` | 替换成 `_`，否则建目录失败 |
| mod 标题超长 | 截断到 80 字符，去掉首尾的点与空格 |
| 文件名没有扩展名 | 三级兜底：声明名 → 直链末段 → `<Mod名>-<版本>.zip` |
| 同名文件已存在 | 改名为 `xxx (1).zip`，不覆盖已有文件 |
| 单张图片下载失败 | 跳过，不影响压缩包 |
| 关掉「按 mod 建文件夹」 | 文件直接落浏览器下载目录 |
| 浏览器不支持 File System Access | 自动退回浏览器下载通道 |
| 白天时段 | 下载被限速到几十 KB/s；晚上恢复 1-2 MB/s。换 CDN 节点 IP 无效 |
| 没填 aria2 RPC 地址 | 文件行不出现「→ aria2」，下载面板不出现「图片 → aria2」 |
| 「图片 → aria2」的张数 | 与「下载图片」共用「图片数上限」设置；每批 20 个任务投递 |
| 「从 aria2 回填已下载」重复点 | 只按本次新增计数，已标过的算「已存在」，不会重复写 |
| 回填时任务匹配不到 fileId | 计入跳过并在状态行说明原因，不中断整轮回填 |
| aria2 任务不属于当前 mod | 不认领，避免把别的 mod 的进度挂到当前文件行 |
| aria2 连不上时 | 认领静默跳过，面板照常显示文件列表 |

## CDN 节点优选

下载慢时，先确认是不是解析到了远端节点。本机实测（2026-12-02）：

| 节点 IP | 连接 | TLS | 来源 |
|---|---|---|---|
| 89.187.185.168 | 0.178s | 0.399s | 阿里 223.5.5.5 / Google 8.8.8.8 解析 |
| 89.187.191.30 | 0.215s | 0.472s | 网上分享的固定 IP |
| 169.150.243.139 | 0.341s | 0.729s | 本机 DNS 解析 |

hosts 写法（两个域名都已验证可用该 IP）：

```
89.187.185.168  files.nexus-cdn.com
89.187.185.168  staticdelivery.nexusmods.com
```

备选：把 IP 换 `89.187.191.30`。

注意事项：

- 上面是**本机网络**下的实测值，你的网络可能解析到别的节点，建议自己测一遍再定
- CDN 节点会调整，IP 失效就把 hosts 那两行删掉，恢复自动解析
- 表里是握手耗时，不等于真实带宽；改完实际下载一次，用面板上的速度数字对比
- 浏览器不允许页面改 DNS，脚本无法代做，只能手动配 hosts 或换 DNS

### 这个方法解决不了什么

**时段性限速**。白天被限制到几十 KB/s、晚上恢复 1-2 MB/s 时，换节点 IP 没有效果——
限制施加在带宽上，跟连的是哪个节点无关。

判断方法：下载启动的头几秒速度正常，之后稳定掉到限速值。这个波形说明限速在生效，
不是节点远、也不是服务端负载高（负载高是从一开始就慢）。

这种时段限速只能换出口或挑时段，改 hosts / 换 DNS 都无效。

## 构建

装进脚本管理器的 `nexus-mods-plus.user.js` 是构建产物，改源码后跑一次构建（不要手改产物）。

```
node scripts/build.mjs                  # 生成根目录 nexus-mods-plus.user.js
node scripts/build.mjs --check          # 只校验产物是否与源同步（不同步退出码 1）
node scripts/build.mjs --sync-version   # 让 src/main.js 的 VERSION 跟随 @version
```

| 源文件 | 放什么 |
|---|---|
| `src/meta.txt` | UserScript 元数据；`@version` 的唯一真相 |
| `src/main.js` | 主脚本正文；组件处留 `// __INJECT_ARIA2_SENDER__` 占位 |
| `lib/aria2-sender.js` | `<aria2-sender>` 组件源，独立维护，构建时整份注入 |

构建会拦住四种会让产物「看着正常、其实坏了」的情况：版本号两处不一致、注入占位标记不是恰好一个、组件源不是组件、产物语法编译不过。

## 测试

```
for f in test/*.mjs; do node "$f"; done     # 跑全部
node test/test-archive-helpers.mjs      # 目录名清洗、文件名兜底、分段落盘阈值
node test/test-archive-flow.mjs         # 路径拼接、图片同目录、失败容错
node test/test-downloaded-mark.mjs      # 已下载标记匹配
node test/test-file-row.mjs             # 文件行渲染与转义
node test/test-route-key.mjs            # 站内路由键判定
node test/test-speed-meter.mjs          # 速度估算与停滞判据
node test/test-visibility-guard.mjs     # 切后台暂停与恢复
node test/test-toplevel-load.mjs        # 顶层执行（抓 TDZ 与顶层异常）
node test/test-channel-reuse.mjs        # 通道复用与降级
node test/test-context-fields.mjs       # 页面上下文取字段
node test/test-aria2-sender.mjs         # aria2 发送组件（设 ARIA2_RPC 可联调真实实例）
node test/test-aria2-backfill.mjs       # 回填：URL 拆解、fileId 三级匹配、幂等计数
node test/test-aria2-images.mjs         # 图片批量投递：分批边界、复用契约
node test/test-aria2-component-sync.mjs # 产物里注入的组件仍等于 lib 源
node test/test-build.mjs                # 构建：版本校验、注入门禁、产物与源逐字节一致
node test/test-settings-persist.mjs     # 设置保存顺序（赋值必须在 saveCfg 之前）
```

## 文档索引

- [发布说明](https://raw.githubusercontent.com/EIGHTfs/nexus-mods-plus-userscript/main/docs/%E5%8F%91%E5%B8%83%E8%AF%B4%E6%98%8E.md)
- [1.3.3 原版备份](https://raw.githubusercontent.com/EIGHTfs/nexus-mods-plus-userscript/main/archive/nexus-mods-plus-1.3.3.orig.user.js)

## 许可

MIT · 原作者 SmallRob。脚本头部保留原始 `@author` 与 `@license` 声明。
