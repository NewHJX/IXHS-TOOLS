# IXHS-TOOLS · 小红书抓取助手

一个「本地 Web 控制台 + Chrome 扩展」组合的小红书笔记采集工具。控制台负责下发任务与展示结果，真正的页面操作（搜索、筛选、抓取）由浏览器扩展在已登录的小红书页面中完成；图文笔记封面上的文字通过 macOS Vision OCR 识别补充。

## 功能

- 关键字搜索，支持排序依据、发布时间、笔记类型、搜索范围、位置距离等筛选
- 可限制采集条数（留空即全部），支持随时「停止」
- 采集字段：笔记 ID、标题、正文、作者、点赞/收藏/评论、发布时间、封面图、封面文字
- 图文笔记封面烧录文字的 OCR 识别（仅正文区，自动排除评论区配图）
- 任务开始后若没有小红书标签页，扩展自动打开一个
- 操作节奏随机化，模拟真人点击/输入，降低被风控概率
- 结果支持卡片浏览、导出 JSON / CSV、复制 JSON

## 架构

```
本地控制台 (server/)  <--HTTP apiGet/apiPost-->  Chrome 扩展
                                                  ├─ background.js  代理本地请求、心跳、详情抓取、自动开标签
                                                  └─ content.js     页面内轮询领任务、搜索筛选、抓取、OCR 请求
                                                                     └─ /api/ocr -> server -> ocr-bin (Vision)
```

本地服务是零依赖 Node.js HTTP 服务，任务状态持久化在 `server/state.json`（已加入 `.gitignore`，不入库）。

## 环境要求

- **Node.js 18+**（服务使用了全局 `fetch` 与 `AbortSignal.timeout`）
- **Chrome / Chromium**（Manifest V3 扩展）
- **macOS**（仅 OCR 功能需要）：封面文字识别依赖 Apple Vision，仓库已附带 arm64 编译产物 `server/ocr-bin`

> 非 macOS 也能运行采集主流程，但 `/api/ocr` 会不可用，封面文字只剩 DOM 中可读取的部分；其余功能不受影响。

## 使用

### 1. 启动本地服务

```bash
cd server
node server.js
```

看到 `小红书抓取助手管理页: http://127.0.0.1:8765` 即启动成功。

### 2. 安装扩展

1. 打开 `chrome://extensions`，开启「开发者模式」。
2. 点「加载已解压的扩展程序」，选择本项目根目录（含 `manifest.json` 的那一层）。
3. 在浏览器中登录小红书网页版（保持登录态）。

### 3. 开始采集

1. 打开控制台 <http://127.0.0.1:8765>，右上角应显示「插件已连接 · 采集器就绪」。
2. 填写搜索关键字，按需选择筛选条件与数量。
3. 点「开始任务」。扩展会搜索并抓取，结果实时显示，可随时「停止」。
4. 结果区可导出 JSON / CSV 或复制到剪贴板。

### 重新编译 OCR（可选）

若 `server/ocr-bin` 与你的机器不兼容（例如 Intel Mac），可自行编译：

```bash
cd server
swiftc -O ocr.swift -o ocr-bin
```

## 结果字段

| 字段 | 说明 |
| --- | --- |
| `noteId` | 笔记 ID |
| `title` | 标题 |
| `content` | 正文（含并入的封面文字） |
| `coverText` | 封面/图片上的文字（OCR + DOM），已排除评论区 |
| `author` | 作者 |
| `likes` / `collects` / `comments` | 赞 / 藏 / 评 |
| `time` | 发布时间（如 `2024-11-23`、`3天前`） |
| `url` | 笔记链接 |
| `cover` | 封面图地址 |
| `collectedAt` | 采集时间（ISO 8601） |

> JSON 导出包含全部字段；CSV 导出为常用列的子集。

## 说明与免责

- 本项目仅用于个人学习与研究，请遵守小红书的服务条款与 robots 约定。
- 请控制采集频率与数量，避免对平台造成压力；由此产生的后果由使用者自行承担。
- 采集到的 `xsec_token` 等凭据属于运行态数据，保存在本机 `server/state.json`，不会随代码提交。
