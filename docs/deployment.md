# 部署与运维指南

README 的 [部署](../README.md#部署) 覆盖启动、Docker / Unraid、管理员与备份的常用操作；本文保留面向人类运维者的部署边界、反代核验、Service Worker 回滚、权限与备份恢复 Runbook（具体路由、请求体上限与容器构建细节以 `src/app.ts`、`src/internal/hono/body-policy.ts` 和 `Dockerfile` 为准）。

## 运行与存储边界

- 仅支持单进程、同源部署与持久本地磁盘。生产启动前构建前端，并在 `APP_ORIGIN` 中配置一个或多个以逗号分隔的精确 origin（包含协议和非默认端口，不含路径或尾斜杠）；非回环 origin 必须 HTTPS，TLS 由部署环境终止。
- 多域名须全部指向同一服务，反向代理必须将浏览器访问的原始 `Host`（含非默认端口）传给 Searcher。写入请求的 Origin 必须在配置中，且配置多个 origin 时其 Host 必须与请求 Host 一致；不信任 `X-Forwarded-Host`。Cookie 不设置 Domain，不同域名须分别登录；账号数据共享，浏览器本地数据、离线缓存与匿名外观偏好按 origin 隔离。
- 生产须提供固定的 `ENCRYPTION_KEY`，否则既有 AI Provider Key 无法解密；备份不包含该密钥，恢复要求见[备份与恢复](#备份与恢复)。
- 环境变量与默认值见 [README 配置](../README.md#配置) 与 [`.env.example`](../.env.example)。

## AI 配置与升级

- **升级前核对运行模式。** 未配置 `AI_ROLLOUT` 时，开发、测试及未指定 `NODE_ENV` 的实例开放全部八项；生产及其他模式仍只读。多人实例应明确指定策略，不要通过切换运行模式放开权限。旧共享服务商在原缺省只读的环境中，需要管理员在「管理后台 → 共享 AI」确认新增付费用途，或由运维显式配置策略。原有普通即时对话不变；确认不会打开已停用的模型。
- 策略从全只读开始，按逗号从左到右覆盖。键为 `chat`、`spaces`、`knowledge`、`images`、`artifacts`、`research`、`comparison`、`models` 或 `*`。`read` 查看，`write` 可保存配置，`send` 可外发。仅允许配置而不发起验证可用 `models=write`；图片验证同时需要 `models=send,images=send`。回退为 `*=read` 后重启服务。只读不禁止查看历史、停止、停用和原普通对话。
- 在「设置 → AI → 添加服务商」选预设或自定义地址，核对密钥接收地址后获取模型。OpenAI 兼容、Gemini、Anthropic、Ollama 各用自己的协议；Gemini 的 `/v1beta/openai` 是兼容入口，与原生 `/v1beta` 不同。自定义代理不轮流试发密钥。仅明确选择后端本机的 Ollama 原生连接才可免认证。更换地址、租户路径、协议或认证方式后重新核对凭据。
- 获取目录不触发模型调用。无目录可用「按 ID 添加」。Models.dev 和 LiteLLM 在后台提供模型资料和参考价格，不接收服务商凭据或用户模型列表。公共资料不代表当前连接已通过验证；用「检查模型更新」核对差异、下架及用途影响后再应用。「重新加载列表」只读取本地状态。旧版直接刷新遇到需要核对的变化会返回 409；请重新打开最新版设置核对连接和默认用途。代理只返回图片型号时确认生成能力和图片协议，编辑另选。纯图片服务无需设置聊天默认。下架项和失效偏好须显式重选，不会改投。
- 升级到 0076 前停止旧版写入并备份数据库。旧 Home 连接改用 OpenAI 兼容主目录，不再访问扩展目录；原生连接保留原协议。历史限制继续生效，来源不明的模型须重新核对，不能因原有默认标记自动派发。回退时使用配套旧版和升级前备份，先隔离并核对升级后的新增写入。
- 数据库迁移（0071–0073）为对话增加可空偏好，保留今后删除服务商时的历史来源，并依据同一用户的原任务或留存回执标识已删空的图片消息，避免当作文字回答重发。不会恢复已删除的原图或任务正文。升级后核对旧聊天、已删除图片和外键检查结果。
- 交互偏好迁移不把旧消息的模型写成固定选择。原会话可沿用上次模型或恢复自动，临时对话及只读模式的新覆盖只在本窗口有效。检索开关默认只影响当前对话；明确设为个人默认后才影响跟随默认的对话和首页。
- 升级到 0074–0075 后，历史尝试标记为 legacy_unknown，不按当前服务商反推归属。旧队列中未绑定连接的任务需重新提交。
- 手动切换模型即表示选择接收方，发送前不再弹出费用或外发确认。服务端仍校验接收方、权限及资源范围。结果未知时先核对原请求，不要换 requestKey 重发。
- 个人密钥不设消费硬限额。管理员可为共享 AI 设置调用次数或 Token 额度；金额硬限额要求可验证的费用上界，内置模型目前不提供该保证。
- **上线与回退**：先隔离检验备份、迁移与外键，再用指定账户名单试点，检查真实密钥范围和预算。生产缺省开放、商业模型冒烟和正式恢复需分别审批。若有误发、重复付费、配置丢失、串户或预算异常，先停新派发并停用相关服务商，收紧开关、保留未决证据，再回退规则或前向修复。只读不撤销已发生的费用，也不能代替停派发。不要把升级后的库交给旧程序。

## 反向代理与缓存核验

- **请求体上限**：反向代理的请求体上限不应低于 **50 MiB**（壁纸与备份上传；各类端点精确上限见 `src/internal/hono/body-policy.ts`）。
- **页面路由**：反向代理应将全部页面请求直接交给 Searcher，不自行维护前端 URL 白名单。
- **缓存策略**：带内容哈希的 `/assets/*` 返回 `immutable`，而 SPA HTML、`/manifest.webmanifest`、`/sw.js` 与 `/icons/*` 保持 `no-cache`（规则见 `src/app.ts`）。反向代理/CDN 不得覆盖源站 `Cache-Control` 长期缓存 HTML 或 `sw.js`，否则客户端会滞留在旧版本。
- **部署后人工核验**：在浏览器 Network 关闭 `Disable cache`，首次访问后在同一会话新标签页访问，哈希 JS/CSS 应命中缓存，HTML/API 仍请求网络；比对容器直连与正式域名的 `Cache-Control` 头。

## Service Worker 与回滚

生产构建仅在 HTTPS 或回环地址注册 `/sw.js`（源码 `web/src/pwa/sw.ts`）。页面导航为 network first，`/api/*`、非 GET 与安装文件不缓存。

### 回滚：自注销 service worker

回滚到不含 service worker 的版本，或需要停用离线外壳时，让 `/sw.js` 返回以下脚本（`Content-Type: text/javascript`、`Cache-Control: no-cache`）：

```js
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => {
    event.waitUntil((async () => {
        for (const name of await caches.keys()) {
            if (name.startsWith("searcher-shell-")) await caches.delete(name);
        }
        await self.registration.unregister();
    })());
});
```

不含 service worker 的旧版本对 `/sw.js` 返回 HTML shell，浏览器不会据此注销，须在反向代理为该路径返回上述脚本并保持至所有客户端都已访问过；当前版本也可直接替换 `web/dist/sw.js`。

## Docker 运行用户与目录权限

镜像默认以 `node` 用户（UID/GID `1000:1000`）运行，启动时不修改挂载目录权限。Docker 新建 named volume 继承镜像内 `/app/data` 的属主；bind mount 使用宿主目录权限。

也可通过 `--user=<UID>:<GID>`（Unraid Extra Parameters）使用宿主机非 root 用户（例如 `--user=99:100`），并将数据目录属主调整为相同 UID/GID；`docker exec` 沿用该运行用户。镜像不支持 `PUID` / `PGID` 环境变量；不要用 `chmod 777` 或恢复 root 运行绕过权限问题。

## GHCR 可见性提醒

仓库保持 Private。GHCR 首次创建 package 时默认 Private；首次成功发布后，若需 Unraid 匿名 pull，可在 GitHub 的 `searcher` package 设置中将 **Change visibility** 改为 **Public**。GitHub 不允许 Public package 改回 Private，该操作不可逆，请确认镜像可公开分发后再执行。

**镜像包含运行所需的后端构建产物与前端构建产物；package 设为 Public 后任何人均可匿名提取，Private 仓库不意味着镜像内产物保密。**

## 备份与恢复

数据库采用 WAL；不要在服务运行中直接复制单个 `.sqlite` 文件当备份。

管理员后台导出的 ZIP 包含 `manifest.json`、`database.sqlite`、系统设置和 `assets/`（壁纸、图标）。还原前会校验 SQLite 完整性与迁移版本、壁纸 manifest/文件/配额及偏好引用一致性；非法、缺失、跨用户或悬挂引用均阻止还原。数据库旁会保存恢复前 ZIP 快照。还原后重新加载页面，必要时重启服务。

AI 任务从首次结束（含结果未知）起七天剔除正文、进度和结果指针；临时租约到期、删除和撤权可更早清理。无价、缺回执或迟到核实均不延长期限。去重键与必要用量、预占、核实标识继续保留。用户主动保存的消息、图片和成果按各自生命周期处理。导出副本也会清理到期内容。

还原前先停止新派发。同一实例能核对增量时合并快照后的派发、去重和限额记录，备份中的活动任务不会自动重发。原实例不可用或增量不完整时，不能据旧快照推测后续消费；系统隔离无法核实的 AI 内容并暂停付费派发。管理员须在「备份与还原」确认快照时间和缺失范围，核实服务商侧记录、共享用途与剩余额度后再放行。放行不补发任务，也不能找回缺失的增量。

备份不包含 `ENCRYPTION_KEY`；跨部署恢复时须另行提供原实例的密钥才能解密既有 AI Provider Key。不要将备份 ZIP、密钥或 `data/` 提交到 Git。
