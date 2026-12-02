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
选择保存目录         选根目录；不选则落浏览器默认目录
一键下载 / 重试      下载中显示进度与速度，失败后变「重试」
```

进度条颜色随百分比变化：红 → 橙 → 黄 → 绿。

### 设置面板

```
下载   保存目录、按 mod 建文件夹、图片数上限、合集间隔、跳过等待页
界面   每页条数、界面中文化、模组语言徽章
AI     API 地址、API Key、模型、测试连通性
调试   角色徽章预览（只看显示效果，不改真实身份）
```

三个分组默认折叠，点标题展开。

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

## 测试

```
node test/test-archive-helpers.mjs      # 目录名清洗、文件名兜底、分段落盘阈值
node test/test-archive-flow.mjs         # 路径拼接、图片同目录、失败容错
node test/test-downloaded-mark.mjs      # 已下载标记匹配
node test/test-file-row.mjs             # 文件行渲染与转义
node test/test-route-key.mjs            # 站内路由键判定
node test/test-speed-meter.mjs          # 速度估算与停滞判据
node test/test-visibility-guard.mjs     # 切后台暂停与恢复
```

## 文档索引

- [使用说明](https://raw.githubusercontent.com/EIGHTfs/nexus-mods-plus-userscript/main/docs/%E4%BD%BF%E7%94%A8%E8%AF%B4%E6%98%8E.md)
- [发布说明](https://raw.githubusercontent.com/EIGHTfs/nexus-mods-plus-userscript/main/docs/%E5%8F%91%E5%B8%83%E8%AF%B4%E6%98%8E.md)
- [1.3.3 原版备份](https://raw.githubusercontent.com/EIGHTfs/nexus-mods-plus-userscript/main/archive/nexus-mods-plus-1.3.3.orig.user.js)

## 许可

MIT · 原作者 SmallRob。脚本头部保留原始 `@author` 与 `@license` 声明。
