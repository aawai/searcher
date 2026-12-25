# 部署与运维指南

README 的 [部署](../README.md#部署) 覆盖启动、Docker / Unraid、管理员与备份的常用操作；本文保留面向人类运维者的部署边界、反代核验、Service Worker 回滚、权限与备份恢复 Runbook（具体路由、请求体上限与容器构建细节以 `src/app.ts`、`src/internal/hono/body-policy.ts` 和 `Dockerfile` 为准）。

## 运行与存储边界

- 仅支持单进程、同源部署与持久本地磁盘。生产启动前构建前端，并在 `APP_ORIGIN` 中配置一个或多个以逗号分隔的精确 origin（包含协议和非默认端口，不含路径或尾斜杠）；非回环 origin 必须 HTTPS，TLS 由部署环境终止。
- 多域名须全部指向同一服务，反向代理必须将浏览器访问的原始 `Host`（含非默认端口）传给 Searcher。写入请求的 Origin 必须在配置中，且配置多个 origin 时其 Host 必须与请求 Host 一致；不信任 `X-Forwarded-Host`。Cookie 不设置 Domain，不同域名须分别登录；账号数据共享，浏览器本地数据、离线缓存与匿名外观偏好按 origin 隔离。
- 生产须提供固定的 `ENCRYPTION_KEY`，否则既有 AI Provider Key 无法解密；备份不包含该密钥，恢复要求见[备份与恢复](#备份与恢复)。
- 环境变量与默认值见 [README 配置](../README.md#配置) 与 [`.env.example`](../.env.example)。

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

备份不包含 `ENCRYPTION_KEY`；跨部署恢复时须另行提供原实例的密钥才能解密既有 AI Provider Key。不要将备份 ZIP、密钥或 `data/` 提交到 Git。
