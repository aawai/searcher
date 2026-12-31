# Searcher

[![Docker Image](https://github.com/aawai/searcher/actions/workflows/docker.yml/badge.svg)](https://github.com/aawai/searcher/actions/workflows/docker.yml)
[![UI Guard](https://github.com/aawai/searcher/actions/workflows/ui-guard.yml/badge.svg)](https://github.com/aawai/searcher/actions/workflows/ui-guard.yml)
[![Workspace acceptance](https://github.com/aawai/searcher/actions/workflows/workspace-acceptance.yml/badge.svg)](https://github.com/aawai/searcher/actions/workflows/workspace-acceptance.yml)
![Node.js](https://img.shields.io/badge/Node.js-26%2B-339933?logo=nodedotjs&logoColor=white)

单进程、同源部署的搜索主页，基于 Node.js 26 + Hono、React + Vite、Drizzle + SQLite。

- 访客可使用搜索与外观设置；匿名外观偏好只保存在当前设备，不上传服务器。
- 登录后可管理应用、笔记（可固定到首页刊头）、AI 问答、壁纸和跨设备偏好。
- 管理员只能通过交互式 CLI 创建，不存在默认管理员或首个注册者提权。

## 产品原则

1. **Search First**：搜索框始终是首页第一视觉焦点。
2. **Personal, not Dashboard**：应用与笔记围绕搜索存在，管理操作下沉至工作区。
3. **Local-first Deployment**：核心功能只依赖 Node.js 26 + SQLite + 本地文件系统；AI Provider 与 SearXNG 为可选外部服务。
4. **Explicit AI**：AI 是显式进入的问答模式，不自动介入普通搜索；工具检索须由用户逐项启用。
5. **No Silent Data Loss**：草稿、冲突、同步失败、会话失效和版本恢复都不能静默导致数据丢失。

## 功能

| 功能 | 概要 |
| --- | --- |
| 搜索 | 多搜索引擎、搜索联想与快捷命令；访客即可使用 |
| 首页与工作区 | 单一 Zen（极简）首页：搜索框为主操作，搭配今日刊头（日期、时间、继续与固定笔记）及可选应用库；应用、笔记、AI 问答、设置与回收站以页面内窗口打开（桌面可拖动与调整，平板与手机为单活动窗口） |
| 应用 | 首页即应用库：网址快捷方式与文件夹、拖拽整理、可用 AI 生成图标 |
| 笔记 | Markdown 笔记（Milkdown 富文本 / 源码模式，支持 `/` 斜杠命令、表格/链接/图片/划词浮层、懒加载代码高亮、图片拖拽缩放、文字颜色/高亮与 AI 写作辅助），固定到首页刊头、笔记本、分页与打印、收藏、回收站、自动保存、实时同步、冲突处理与版本历史 |
| AI 问答 | `/ask` 支持按对话选模型和检索工具、引用资料、后台生成、排队续问、分支历史与对话内生图。可通过目录或按 ID 接入 OpenAI 兼容、Gemini、Anthropic、Ollama，生成与编辑可分别设默认。调用前核对接收方和费用，用量统计区分估算与回执 |
| 外观与壁纸 | 主题与强调色、玻璃材质与控件形状、搜索引擎与打开方式、壁纸来源（含内置水墨插画）与构图、上传历史、AI 生成默认参数 |

快捷键说明统一在“设置 → 快捷键”（`/settings/shortcuts`），无需登录即可查阅。

## 技术栈

| 层 | 技术 |
| --- | --- |
| Runtime | [Node.js](https://nodejs.org/) 26+（pnpm 12+） |
| 后端 | [Hono](https://hono.dev/)、[Drizzle ORM](https://orm.drizzle.team/)、`node:sqlite` |
| 前端 | React、Vite、Tailwind CSS、`@ui-sdk/react` |
| 编辑器 / AI | Milkdown、`@assistant-ui/react`、OpenAI 官方 SDK |
| 测试 | Vitest 5、Playwright 1.66.1 |

## 快速开始

要求 Node.js 26+ 与 pnpm，在仓库根目录执行：

```sh
pnpm install
APP_ORIGIN=http://localhost:5173 pnpm run dev:api
# 另开终端
pnpm run dev
```

打开 `http://localhost:5173`；Vite 将 `/api` 代理到 `127.0.0.1:34567`。
`dev:api` 内置开发用 `ENCRYPTION_KEY`；生产须单独提供固定密钥，不能沿用开发值。

局域网内其他设备调试时，可直接使用自动探测本机私网 IPv4 的局域网开发命令：

```sh
pnpm run dev:api:lan
# 另开终端
pnpm run dev:lan
```

或手动在 `APP_ORIGIN` 中列出实际访问的精确 origin（如 `APP_ORIGIN=http://localhost:5173,http://192.168.1.20:5173 pnpm run dev:api`）。注意局域网 HTTP 属于浏览器非安全上下文，`navigator.clipboard` 等仅限安全上下文的接口不可用。

## 配置

环境变量示例见 [`.env.example`](.env.example)。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `APP_ORIGIN` | 非生产为 `http://localhost:34567` | 浏览器访问的精确 origin，多个用逗号分隔；生产必填。生产环境非 loopback 必须为 HTTPS（TLS 由部署环境终止）；非生产环境允许私网局域网 HTTP origin 用于开发调试 |
| `PORT` | `34567` | 监听端口 |
| `DATABASE_PATH` | `./data/searcher.sqlite` | SQLite 路径；壁纸文件存于数据库旁的 `wallpapers/` |
| `NODE_ENV` | — | `production` 时要求设置 `APP_ORIGIN` 且已构建 `web/dist` |
| `ENCRYPTION_KEY` | — | 加密 AI Provider API Key；配置 Provider 前必须设置，之后保持不变，否则既有 Key 无法解密 |
| `AI_ROLLOUT` | 随运行模式 | 未设置且 `NODE_ENV` 未指定、为 `development` 或 `test` 时，八项 AI 能力均为 `send`。生产及其他模式仍只读。显式设置时从全只读按顺序覆盖：`models=send,images=send` 仅放行模型与图片，`*=send,research=read` 仅限制研究。空串或非法值整份回退到只读。见[部署说明](docs/deployment.md#ai-配置与升级) |
| `AI_ROLLOUT_USERS` | — | 可选，逗号分隔的用户 ID。名单外的用户（含管理员）只读；空名单表示所有人只读 |
| `SEARXNG_URL` | — | 可选，启用 JSON 输出的 SearXNG 实例地址（支持子路径），作为未在「管理后台 → 设置」配置外置搜索源时的默认回退；也可直接在管理后台可视化配置 SearXNG / Brave / Serper / Google CSE，或在 AI 设置中按模型启用原生联网 |

## 常用命令

| 用途 | 命令 |
| --- | --- |
| 安装依赖 | `pnpm install` |
| 开发 API / 前端 | `APP_ORIGIN=http://localhost:5173 pnpm run dev:api` / `pnpm run dev` |
| 局域网开发 API / 前端 | `pnpm run dev:api:lan` / `pnpm run dev:lan` |
| 构建前后端 | `pnpm run build` |
| 生产启动 | `NODE_ENV=production APP_ORIGIN=https://example.com pnpm run start` |
| 生成 / 执行迁移 | `pnpm run db:generate` / `pnpm run db:migrate`（服务启动时也会自动迁移） |
| 创建管理员 / 重置密码 | `pnpm run admin:create -- <username>` / `pnpm run admin:reset -- <username>` |
| 单元与契约测试 | `pnpm run test`（前端用 `pnpm run test:web`，含纯函数） |
| 本地快速反馈 | `pnpm run test:pure`、`pnpm run test:affected`（未提交改动）或 `pnpm run test:affected origin/main`（相对指定基线） |
| 浏览器 API 兼容性检查 | `pnpm run check:compat` |
| 一次构建并验证多个套件 | `pnpm run verify -- --e2e workspace,documents`（按文件去重，首次默认 5 秒隐式超时） |
| 安装 E2E 浏览器 | `pnpm exec playwright install chromium` |
| 完整 E2E | `pnpm run test:e2e:full -- --timeout 5000`（含视觉分片；超时失败去掉 `--timeout 5000` 复跑） |
| 分层 E2E | `pnpm run test:e2e:functional` 与 `pnpm run test:e2e:visual`（设置键盘焦点与标题栏对比度） |
| 架构与代码门禁 | `pnpm run lint`、`pnpm run check:arch` |
| UI 门禁 | `pnpm run check:ui` |
| Bundle 预算 | `pnpm run check:bundle` |

完整、受影响、工作区、功能与视觉 E2E 默认并行，可用 `E2E_JOBS` 指定并发数或 `--serial` 串行排查。视觉矩阵按风格独立运行，文件与文件内用例共用同一并发预算。

常规运行保留像素断言所需截图。AI 会话和图库各抽查四种风格，在两个场景间交错覆盖桌面、触屏与浅深色，图库还覆盖高对比度。设置 `E2E_EVIDENCE_DIR` 可运行完整的 AI 外观组合，采集内联回答、深色布局截图及 `artifacts/wallpaper/trace.zip`。

增量测试用于本地反馈，不能替代完整门禁。`pnpm run verify` 统一执行静态检查、单测和包体预算。`artifacts/tests/` 与 `artifacts/e2e/` 下的 `metrics.json` 记录用例失败率、慢用例、文件准备与执行耗时，以及调度进程的 CPU 和峰值内存；CI 另存命令级 `resources.txt`。`pnpm run test:e2e:balance` 按运行环境和并发数分组，使用每个文件最近 3–5 次成功记录的中位耗时给出分片建议，不自动更改覆盖范围。

专项 E2E（`test:routing`、`test:workspace`、`test:documents`、`test:wallpaper` 等）的清单与路径映射见 `scripts/e2e/suites.ts`。

## 部署

```sh
pnpm run build
NODE_ENV=production APP_ORIGIN=https://example.com pnpm run start
```

- 仅支持单进程与持久本地磁盘。同一服务提供 API 与前端，反向代理将页面请求全部交给 Searcher，不维护前端 URL 白名单。
- 反向代理的请求体上限不应低于 50 MiB（壁纸与备份上传）。
- 反代核验、Service Worker 回滚与运维细节见 [docs/deployment.md](docs/deployment.md)。

### 管理员

```sh
pnpm run admin:create -- <username>
pnpm run admin:reset -- <username>   # 重置密码并撤销该用户已有会话
```

注册、修改密码及管理员设置密码均要求 8–128 个字符。密码只在真实终端隐藏输入并确认，不要写入命令行。

### Docker / Unraid

镜像发布于 `ghcr.io/aawai/searcher`，内置 `NODE_ENV=production`、`PORT=34567`、`DATABASE_PATH=/app/data/searcher.sqlite`，只需持久化 `/app/data` 并提供 `APP_ORIGIN` 与稳定的 `ENCRYPTION_KEY`。

Unraid 推荐配置：

```text
Repository:      ghcr.io/aawai/searcher:latest
Network Type:    bridge

Port:
  Host Port:      34567（可改为任意未占用端口）
  Container Port: 34567

Path:
  Host Path:      /mnt/user/appdata/searcher
  Container Path: /app/data

Variables:
  APP_ORIGIN=https://search.example.com
  ENCRYPTION_KEY=<固定随机密钥>
  SEARXNG_URL=<可选>
```

- `APP_ORIGIN` 须列出浏览器实际访问的每个精确 origin，例如 `https://search.example.com,https://search.example.org`；反向代理需保留原始 `Host` 并终止 TLS。不同域名的登录 Cookie 相互独立。
- `ENCRYPTION_KEY` 在容器重建或升级时不能变化。
- Searcher 与 SearXNG 位于同一自定义 Docker network 时，`SEARXNG_URL` 可用容器内地址，如 `http://searxng:8080`。

镜像以 UID/GID `1000:1000` 运行，不在启动时修改挂载目录权限。首次部署或从旧 root 镜像升级前，先停止容器、备份数据，再仅对 Searcher 的数据目录执行：

```sh
mkdir -p /mnt/user/appdata/searcher
chown -R 1000:1000 /mnt/user/appdata/searcher
chmod -R u+rwX /mnt/user/appdata/searcher
```

使用其他运行用户（`--user`）见 [Docker 运行用户与目录权限](docs/deployment.md#docker-运行用户与目录权限)。

容器内没有开发 tasks，管理员命令直接调用 CLI 入口：

```sh
docker exec -it searcher node dist/admin.js create <username>
docker exec -it searcher node dist/admin.js reset <username>
```

### 备份

数据库采用 WAL，不要在运行中直接复制 `.sqlite` 文件。使用管理员后台导出 ZIP（数据库、系统设置、壁纸与图标），还原前会校验完整性与引用。备份不包含 `ENCRYPTION_KEY`，跨部署恢复须另行提供原密钥。备份 ZIP、密钥与 `data/` 不要提交到 Git。详情见 [备份与恢复](docs/deployment.md#备份与恢复)。

## 项目结构

```text
.
├── src/
│   ├── main.ts              # 启动入口：校验环境、迁移数据库、启动服务
│   ├── app.ts               # 路由组装
│   ├── features/            # 业务域路由与 service
│   ├── internal/            # Hono 策略、校验、日志等基础设施
│   ├── db/                  # schema、数据库访问与迁移入口
│   ├── shared/              # 前后端共享 DTO 与常量
│   └── commands/admin.ts    # 管理员 CLI
├── web/
│   ├── src/                 # React 应用（features、components、contexts、styles）
│   └── vite.config.ts       # 构建与开发代理
├── drizzle/                 # 已提交的 SQL 迁移
├── docs/                    # 运维指南与 UI 基础可用性底线
├── scripts/                 # 服务端构建、E2E、架构/UI 门禁与 bundle 检查脚本
├── Dockerfile
└── package.json             # 依赖与 scripts 的唯一事实来源
```

## 开发文档

| 文档 | 内容 |
| --- | --- |
| [AGENTS.md](AGENTS.md) | 项目工程与安全判断、自动化门禁入口 |
| [docs/deployment.md](docs/deployment.md) | 运维边界、反代核验、SW 回滚、Docker 权限与备份恢复 |
| [Visual Language](docs/design/VISUAL_LANGUAGE.md) / [UI 验收清单](docs/design/UI_CHECKLIST.md) | UI 基础可用性底线与自检清单 |
| [CHANGELOG.md](CHANGELOG.md) | 用户可观察变化 |

## 贡献

1. 从 `main` 创建分支，按 [AGENTS.md](AGENTS.md) 的工程约定实现改动。
2. 提交前至少运行与改动相关的测试及自动化门禁（`pnpm run lint`、`pnpm run check:arch`、`pnpm run check:ui`、`pnpm run check:agents`）。
3. 修改 schema 后执行 `pnpm run db:generate` 并提交迁移。
4. 用户可观察的行为变化记录在 [CHANGELOG.md](CHANGELOG.md) 的 `## [Unreleased]` 下。
5. 不提交 `data/`、`.env*`（`.env.example` 除外）、`node_modules/` 与 `web/dist/`。

## 许可证

本仓库尚未声明开源许可证。
