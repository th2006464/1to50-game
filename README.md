# 1to50

1to50 是一款数字反应游戏。在 5×5 棋盘上按顺序找到 1 到 50，用时越短越好。网页由 Cloudflare Workers 托管，排行榜使用 D1。

[在线游玩](https://1to50.game.foxtang.com) · [经典界面](https://1to50.game.foxtang.com/classic/) · [Android 原版分析记录](REVERSE-ENGINEERING.md)

## 产品基线

| 项目 | 版本 |
| --- | --- |
| 基线日期 | 2026 年 12 月 8 日 |
| Git 标签 | `product-baseline-2026-12-08` |
| 已发布提交 | `f408f012831c41afc204726af11e6039dd3a150a` |
| Cloudflare Worker 版本 | `cb2795dd-69bc-49ad-9b4d-f7e8e9badfba` |

标签固定已部署的产品代码。后续 README 更新随 `main` 演进，基线标签保持不变。

## 游戏与排行榜

- 开局按「3 → 2 → 1 → Go」倒计时，随后开始计时。棋盘先随机排列 1–25，答对后陆续补入 26–50。点完 50 即通关。
- 默认界面按手机可视区域布局，棋盘保持方格。点阵标题两侧可返回首页或重新开始。首页设置可切换音效、震动与界面，浏览器会记住选择。
- 打破本机个人最佳时，结算直接显示「新纪录！」。通关后优先用本机缓存的昵称提交。尚未设置昵称时先保存到本机并提示输入。
- 结算直接打开排行榜。右上角可再来一局，榜单底部可修改昵称、更新本局成绩或返回首页。同一局重复提交只更新昵称，保持原用时和记录时间。
- 「全部」显示公开总榜中用时最快的前 50 条，以及当天已提交成绩的总局数和累计用时。「今天」显示个人当日成绩，包括本机记录和按昵称查询到的记录。日期和每日统计采用北京时间。

经典界面可从首页的设置进入，也可以在经典界面的设置中切回新版。两种界面共用排行榜和本机昵称，经典版保留自己的结算流程。

## 离线游玩

首次联网打开新版后，Service Worker 缓存游戏界面。之后可以断网开局，通关成绩先保存到本机，可从排行榜的「今天」查看。已有昵称时，待上传成绩会在恢复联网或再次打开游戏后自动同步。没有昵称时，填写后再同步。

同步使用同一局的标识防止重复上榜，并保留实际通关日期。清除浏览器网站数据会删除尚未同步的本机记录。

## 项目结构

| 位置 | 用途 |
| --- | --- |
| `public/index.html`、`public/modern.js`、`public/modern.css` | 默认界面、Canvas 棋盘、游戏流程和排行榜 |
| `public/classic/index.html`、`public/game.js`、`public/style.css` | 经典界面 |
| `public/service-worker.js`、`public/manifest.webmanifest` | PWA 安装和静态资源缓存 |
| `src/index.js` | Worker 的静态资源入口、健康检查和排行榜 API |
| `migrations/` | 成绩表及索引的 D1 迁移 |
| `tests/leaderboard.test.mjs` | 今日边界、前 50 名和同局重试的回归测试 |
| `wrangler.jsonc` | Worker、静态资源、自定义域名和 D1 绑定 |

Worker 提供 `GET /api/health`、`GET /api/leaderboard`、`GET /api/leaderboard?period=today`、`GET /api/scores/by-name?name=昵称` 和 `POST /api/score`。新版提交使用设备标识和单局标识去重。排行榜和提交接口始终走网络。

## 本地开发

使用 Node.js 22.13 或更新版本。测试使用 Node 自带的 SQLite 模块。

```bash
npm ci
npx wrangler d1 migrations apply game-data --local
npm run dev
```

默认访问 [http://localhost:8787](http://localhost:8787)。本地开发使用本地 D1 数据。

```bash
node --test tests/leaderboard.test.mjs
npm run deploy -- --dry-run
```

## 发布与回退

- `main` 维护可部署版本。新功能或实验从 `main` 建独立分支，验证后再合并。历史 UI 预览保留在 `ui-test-page`。
- 发布前跑测试与打包预检查，回归开局、重开、通关上榜、昵称更新、排行榜筛选和界面切换。涉及移动布局、手势或音效时，在 iPhone Safari 上复查。
- 正式环境共用 D1 数据库 `game-data`。本游戏使用 `one_to_fifty_scores` 成绩表和 `one_to_fifty_migrations` 迁移记录表。有待发布的迁移时，先应用迁移再部署 Worker。

```bash
npx wrangler d1 migrations list game-data --remote
npx wrangler d1 migrations apply game-data --remote
npm run deploy
```

部署后记录 Git 提交和 Worker 版本，并检查首页、经典界面和排行榜接口。发布需要固定的新基线时，给实际部署的提交创建新的附注标签。回退 Worker 前，确认旧代码与当前数据库结构兼容。Worker 回退与 D1 数据变更是独立操作。

## 实现说明

Android v3.9 的静态分析记录见 [REVERSE-ENGINEERING.md](REVERSE-ENGINEERING.md)。默认界面由网页绘制，提示音通过 Web Audio 合成。经典界面仍有历史音频文件，项目中的代码和素材应按各自的权利归属使用。
