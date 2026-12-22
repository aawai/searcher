import { Hono } from "hono";
import { compress } from "hono/compress";
import { createBodyLimitMiddleware } from "@internal/hono/body-policy.ts";
import { serveStatic } from "hono/deno";
import { bufferToHex } from "@internal/tool/encoding.ts";
import { Routes } from "@internal/hono/routes.ts";
import { responseMiddleware } from "@internal/hono/middleware/response.ts";
import { loggerMiddleware } from "@internal/hono/middleware/logger.ts";
import { errorResponse, notFoundResponse } from "@internal/hono/error.ts";
import { createSessionMiddleware } from "./features/auth/middleware.ts";
import { createApiSecurityMiddleware } from "./features/auth/security.ts";
import { registerAuthRoutes } from "./features/auth/auth.route.ts";
import { registerAvatarRoutes } from "./features/avatar/avatar.route.ts";
import { registerUserRoutes } from "./features/users/users.route.ts";
import { registerBookmarksRoutes } from "./features/bookmarks/bookmarks.route.ts";
import { registerDocumentsRoutes } from "./features/documents/documents.route.ts";
import { registerPreferencesRoutes } from "./features/preferences/preferences.route.ts";
import { registerHomeRoutes } from "./features/home/home.route.ts";
import { registerWallpaperRoutes } from "./features/wallpaper/wallpaper.route.ts";
import { registerAiRoutes } from "./features/ai/ai.route.ts";
import { registerAuditRoutes } from "./features/audit/audit.route.ts";
import { registerSearchRoutes } from "./features/search/search.route.ts";
import { registerWebAppIconsRoutes } from "./features/webapp-icons/webapp-icons.route.ts";
import { registerPortabilityRoutes } from "./features/portability/portability.route.ts";
import { registerSystemRoutes } from "./features/system/system.route.ts";
import { SystemService } from "./features/system/service.ts";
import { SystemSettingsStore } from "./features/system/settings-store.ts";
import { dirname, join } from "@std/path";
import { WebAppIconService } from "./features/webapp-icons/service.ts";
import { WallpaperService } from "./features/wallpaper/service.ts";
import { DocumentAssetStore } from "./features/documents/asset-store.ts";
import type { AppDeps, AppEnv } from "./serve/env.ts";
import {
    PWA_ICONS_PATH,
    PWA_MANIFEST_PATH,
    SERVICE_WORKER_PATH,
} from "@shared/pwa.ts";
import type { Context } from "hono";

const frontend = new URL("../web/dist/", import.meta.url);
const frontendPath = decodeURIComponent(frontend.pathname);
const staticNotFound = (c: Context) => c.text("Not Found", 404);

const PRECOMPRESSED_EXT_RE =
    /\.(?:png|jpe?g|webp|avif|gif|ico|woff2?|zip|gz|br|mp4|webm|mp3|ogg|pdf)$/i;

function shouldSkipCompression(path: string): boolean {
    if (
        path === "/api/documents/events" ||
        path === "/api/ai/chat/stream" ||
        path === "/api/system/backup" ||
        path.startsWith("/api/wallpaper/") ||
        path.startsWith("/api/webapp-icons/") ||
        path.startsWith("/api/avatar/") ||
        path.startsWith("/api/avatars/") ||
        path.startsWith("/api/ai/blobs/")
    ) {
        return true;
    }
    if (
        path.startsWith("/api/documents/") &&
        path.includes("/assets/")
    ) {
        return true;
    }
    return PRECOMPRESSED_EXT_RE.test(path);
}

function matchesIfNoneMatch(
    ifNoneMatch: string | undefined,
    etag: string,
): boolean {
    if (!ifNoneMatch) return false;
    const trimmed = ifNoneMatch.trim();
    if (trimmed === "*") return true;
    for (const part of trimmed.split(",")) {
        const candidate = part.trim();
        if (candidate === etag || candidate === `W/${etag}`) {
            return true;
        }
    }
    return false;
}

async function computeSha256Etag(content: string): Promise<string> {
    const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(content),
    );
    return `"${bufferToHex(digest)}"`;
}

async function computeInlineScriptHashes(
    indexHtmlPath: string,
): Promise<string[]> {
    let html: string;
    try {
        html = await Deno.readTextFile(indexHtmlPath);
    } catch (error) {
        if (error instanceof Deno.errors.NotFound) {
            return [];
        }
        throw error;
    }

    const hashes: string[] = [];
    const encoder = new TextEncoder();
    const scriptRegex = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
    for (const match of html.matchAll(scriptRegex)) {
        const attrs = match[1] ?? "";
        const body = match[2] ?? "";
        if (/\bsrc\s*=/i.test(attrs) || body.length === 0) {
            continue;
        }
        const digest = await crypto.subtle.digest(
            "SHA-256",
            encoder.encode(body),
        );
        const bytes = new Uint8Array(digest);
        let binary = "";
        for (let i = 0; i < bytes.length; i++) {
            binary += String.fromCharCode(bytes[i]);
        }
        hashes.push(`'sha256-${btoa(binary)}'`);
    }
    return hashes;
}

export interface CreateAppOptions {
    frontendPath?: string;
}

export function createApp(
    deps: AppDeps,
    options?: CreateAppOptions,
): Hono<AppEnv> {
    const staticRoot = (options?.frontendPath ?? frontendPath).replace(
        /\/+$/,
        "",
    );
    const settingsStore = deps.settings ?? new SystemSettingsStore();
    const wallpaperService = deps.wallpaper ??
        new WallpaperService(undefined, undefined, undefined, deps.store);
    if (!wallpaperService.store && deps.store) {
        wallpaperService.setStore(deps.store);
    }
    const documentAssetStore = deps.documentAssets ??
        new DocumentAssetStore(
            deps.store.storagePath === ":memory:"
                ? ":memory:"
                : join(dirname(deps.store.storagePath), "document-assets"),
        );
    const sharedDeps: AppDeps = {
        ...deps,
        wallpaper: wallpaperService,
        icons: deps.icons ?? new WebAppIconService(),
        documentAssets: documentAssetStore,
        settings: settingsStore,
    };
    if (deps.ai && !deps.ai.icons && sharedDeps.icons) {
        deps.ai.setIcons(sharedDeps.icons);
    }
    const systemService = new SystemService({
        store: sharedDeps.store,
        settingsStore,
        wallpaperService: sharedDeps.wallpaper,
        iconService: sharedDeps.icons,
        documentAssetStore: sharedDeps.documentAssets,
        now: sharedDeps.now,
    });
    const app = new Hono<AppEnv>();
    let cspHeaderPromise: Promise<string> | null = null;
    const getCspHeader = (): Promise<string> => {
        if (!cspHeaderPromise) {
            cspHeaderPromise = computeInlineScriptHashes(
                `${staticRoot}/index.html`,
            ).then((hashes) => {
                const scriptSrc = [
                    "'self'",
                    "'wasm-unsafe-eval'",
                    ...hashes,
                    "'report-sample'",
                ].join(" ");
                return [
                    `script-src ${scriptSrc}`,
                    "object-src 'none'",
                    "base-uri 'none'",
                    "frame-ancestors 'self'",
                ].join("; ");
            });
        }
        return cspHeaderPromise;
    };

    app.use("*", responseMiddleware);
    app.onError(errorResponse);
    app.notFound(notFoundResponse);
    app.use(
        "*",
        loggerMiddleware(
            Deno.env.get("NODE_ENV") === "test" ? false : "console",
        ),
    );
    app.use("*", async (c, next) => {
        await next();
        c.header("X-Content-Type-Options", "nosniff");
        c.header("X-Frame-Options", "SAMEORIGIN");
        c.header("Referrer-Policy", "strict-origin");
        c.header(
            "Permissions-Policy",
            "camera=(), geolocation=(), microphone=()",
        );
        c.header("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
        c.header("Cross-Origin-Resource-Policy", "same-origin");
        if (!c.res.headers.has("Content-Security-Policy")) {
            c.header("Content-Security-Policy", await getCspHeader());
        }

        const requestHost = c.req.header("host") ?? new URL(c.req.url).host;
        if (deps.auth.isSecureCookie(c.req.header("origin"), requestHost)) {
            c.header(
                "Strict-Transport-Security",
                "max-age=31536000; includeSubDomains",
            );
        }
    });
    const compressMiddleware = compress();
    app.use("*", async (c, next) => {
        if (shouldSkipCompression(c.req.path)) {
            await next();
            return;
        }
        return await compressMiddleware(c, next);
    });
    app.use("/api/*", createBodyLimitMiddleware());
    app.use("/api/*", createApiSecurityMiddleware({ origin: deps.origin }));

    const routes = new Routes<AppEnv>();
    registerAuthRoutes(routes, sharedDeps);
    registerAvatarRoutes(routes, sharedDeps);
    registerUserRoutes(routes, sharedDeps);
    registerBookmarksRoutes(routes, sharedDeps);
    registerDocumentsRoutes(routes, sharedDeps);
    registerPreferencesRoutes(routes, sharedDeps);
    registerHomeRoutes(routes, sharedDeps);
    registerWallpaperRoutes(routes, sharedDeps);
    registerAiRoutes(routes, sharedDeps);
    registerAuditRoutes(routes, deps);
    registerSearchRoutes(routes, sharedDeps);
    registerWebAppIconsRoutes(routes, sharedDeps);
    registerPortabilityRoutes(routes, sharedDeps);
    registerSystemRoutes(routes, sharedDeps, systemService);
    routes.mount(app, [createSessionMiddleware(deps.auth)]);
    app.on(
        ["GET", "HEAD"],
        "/assets/*",
        serveStatic({
            root: staticRoot,
            onFound: (_path, c) => {
                // Vite's default content hashes use base64url characters.
                const filename = c.req.path.slice(
                    c.req.path.lastIndexOf("/") + 1,
                );
                const versioned =
                    /^.+-[A-Za-z0-9_-]{8,}\.(?:js|css|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|otf|wasm)$/
                        .test(filename);
                if (filename.endsWith(".wasm")) {
                    c.header("Content-Type", "application/wasm");
                }
                c.header(
                    "Cache-Control",
                    versioned
                        ? "public, max-age=31536000, immutable"
                        : "no-cache",
                );
            },
        }),
    );
    app.all("/assets/*", staticNotFound);
    app.all("/assets", staticNotFound);

    // Unversioned install files revalidate so a deploy reaches clients at once.
    const revalidated = serveStatic<AppEnv>({
        root: staticRoot,
        onFound: (_path, c) => c.header("Cache-Control", "no-cache"),
    });
    for (
        const path of [
            PWA_MANIFEST_PATH,
            SERVICE_WORKER_PATH,
            `${PWA_ICONS_PATH}/*`,
            "/textures/*",
        ]
    ) {
        app.on(["GET", "HEAD"], path, revalidated);
        app.all(path, staticNotFound);
    }
    app.all(PWA_ICONS_PATH, staticNotFound);
    app.all("/textures", staticNotFound);

    let cachedIndexHtml: Promise<{ html: string; etag: string }> | null = null;
    const loadIndexHtml = (): Promise<{ html: string; etag: string }> => {
        const readAndHash = async () => {
            const html = await Deno.readTextFile(`${staticRoot}/index.html`);
            const etag = await computeSha256Etag(html);
            return { html, etag };
        };
        if (Deno.env.get("NODE_ENV") !== "production") {
            return readAndHash();
        }
        if (!cachedIndexHtml) {
            cachedIndexHtml = readAndHash().catch((error) => {
                cachedIndexHtml = null;
                throw error;
            });
        }
        return cachedIndexHtml;
    };

    app.on(["GET", "HEAD"], "*", async (c) => {
        const path = c.req.path;
        if (path === "/api" || path.startsWith("/api/")) {
            return notFoundResponse(c);
        }
        const { html, etag } = await loadIndexHtml();
        c.header("ETag", etag);
        c.header("Cache-Control", "no-cache");
        if (matchesIfNoneMatch(c.req.header("if-none-match"), etag)) {
            return c.body(null, 304);
        }
        return c.html(html);
    });
    return app;
}
