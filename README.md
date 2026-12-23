# Nexus Mods Downloader

Nexus Mods 的下载增强油猴脚本：把文件与图片按「游戏名/Mod名」归档，支持 aria2 远程下载、断点续传与已下载标记。

## 功能

| 功能 | 说明 |
|---|---|
| 按 mod 归档 | 文件落到 `<归档根>/<游戏名>/<Mod名>/`，文件名用站点真名 |
| 断点续传 | 中断、切后台、刷新后从已落盘的位置继续 |
| 卡死重试 | 30 秒没有数据自动重发，最多 3 次；界面显示「第 n/3 次重试」 |
| aria2 通道 | 单个文件、整批图片或整份合集交给 aria2，多连接下载，进度回显到行内 |
| 图片下载 | 下载当前 mod 的预览图原图，或合集页的媒体图（含合集封面）；可开关是否单独放 `images/` 子目录 |
| 已下载标记 | 本地记录 + 站点标记双重判断，行内显示徽章 |
| 总进度与速度 | 面板顶部显示总进度、总速度与来源（浏览器 / aria2） |
| 悬浮球进度 | 有任务时悬浮球变环形进度，球下显示速度 |
| 刷新后接回 | 刷新页面后自动认领 aria2 里在跑的任务，并补记已完成的；详情页与合集页都支持 |
| 站内跳转接管 | 在 mod 之间切换时不刷新页面也能换面板 |
| 列表页筛选 | 列表页点悬浮球，按「已下载 / 未下载 / 可更新 / Adult」四个 chip 直接筛选本页 mod，多选取并集；点标题在新标签页打开 |
| 列表页翻页 | 面板顶行提供 `‹ 当前页 / 总页数 ›`，页码可编辑跳页，翻页带动网页主体一起翻 |
| 合集页清单与下载 | 合集页点悬浮球，列出合集内每个 mod 的文件与体积；可逐个下，也可「全部下载」整批发起（配了 aria2 就交 aria2） |

## 界面预览

<div align="center">

| mod 详情页 | 悬浮球进度 |
|---|---|
| ![下载面板](https://raw.githubusercontent.com/EIGHTfs/Userscript-nexusmods-downloader/main/docs/images/panel-overview.png) | ![悬浮球进度](https://raw.githubusercontent.com/EIGHTfs/Userscript-nexusmods-downloader/main/docs/images/dock-progress.png) |

| 列表页筛选与翻页 | 合集页清单 |
|---|---|
| ![列表页筛选](https://raw.githubusercontent.com/EIGHTfs/Userscript-nexusmods-downloader/main/docs/images/list-filter-panel.png) | ![合集页清单](https://raw.githubusercontent.com/EIGHTfs/Userscript-nexusmods-downloader/main/docs/images/collection-panel.png) |

| 横屏布局 | 设置面板 |
|---|---|
| ![横屏布局](https://raw.githubusercontent.com/EIGHTfs/Userscript-nexusmods-downloader/main/docs/images/panel-landscape.png) | ![设置面板](https://raw.githubusercontent.com/EIGHTfs/Userscript-nexusmods-downloader/main/docs/images/settings-panel.png) |

</div>

## 使用

1. 在 Tampermonkey / ScriptCat 里安装 `dist/userscript-nexusmods-downloader.user.js`
2. 打开任意 mod 的详情页（`https://www.nexusmods.com/<游戏>/mods/<id>`）
3. 点右下角悬浮球展开面板
4. 第一次下载会要求选一个归档目录，之后自动复用
5. 在列表页（`https://www.nexusmods.com/games/<游戏>/mods`）点悬浮球，可看本页有多少 mod 有更新
6. 在合集页（`https://www.nexusmods.com/games/<游戏>/collections/<合集>`）点悬浮球，可看合集清单、逐个下载或点「全部下载」整批发起

归档结构：

```
<归档根>/<游戏名>/<Mod 名>/<文件名>                       ← 详情页
<归档根>/<游戏名>/<合集名 r编号>/<Mod 名>/<文件名>        ← 合集页，带 revision 号
```

## 设置

点面板右上角齿轮打开。

| 项 | 说明 |
|---|---|
| RPC 地址 | aria2 的 JSON-RPC 地址，留空则不显示「→ aria2」按钮；合集「全部下载」在没配时走浏览器通道 |
| Token | 与 aria2 的 `--rpc-secret` 一致，未设置就留空 |
| 归档根目录 | aria2 那台机器上的绝对路径；留空用它自己的下载目录 |
| 单任务连接数 | aria2 每个文件的连接数，1–16 |
| 图片批量上限 | 一次投递多少张图片，1–50 |
| 图片单独放进 images 子目录 | 关掉后图片与 mod 文件落在同一目录 |
| 从 aria2 回填已下载 | 把 aria2 历史里已完成、但本机没记录的文件补记为已下载（扫最近 2000 条） |

## 产物

```
dist/userscript-nexusmods-downloader.user.js
```

## 开发

```bash
npm install
npm run dev        # 监听构建
npm run typecheck  # 类型检查
npm test           # 单元测试
npm run build      # 出单文件 .user.js
```

## 许可

MIT
