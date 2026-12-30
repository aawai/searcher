import { Hono } from "hono";
import { compress } from "hono/compress";
import { createBodyLimitMiddleware } from "@internal/hono/body-policy.ts";
import { getMimeType } from "hono/utils/mime";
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
import { aiWriteGate } from "./features/ai/rollout.ts";
import { registerAiRoutes } from "./features/ai/ai.route.ts";
import { AiService } from "./features/ai/service.ts";
import { registerTaskRoutes } from "./features/ai/task.route.ts";
import { registerCapabilityRoutes } from "./features/ai/capability.route.ts";
import { registerPricingRoutes } from "./features/ai/pricing.route.ts";
import { registerSpaceRoutes } from "./features/ai/space.route.ts";
import { registerSourceRoutes } from "./features/ai/source.route.ts";
import { registerAiSearchRoutes } from "./features/ai/search.route.ts";
import { registerImageStudioRoutes } from "./features/ai/image-studio.route.ts";
import { registerArtifactRoutes } from "./features/ai/artifact.route.ts";
import { registerComparisonRoutes } from "./features/ai/comparison.route.ts";
import { registerResearchRoutes } from "./features/ai/research.route.ts";
import { registerContextRoutes } from "./features/ai/context.route.ts";
import { registerAuditRoutes } from "./features/audit/audit.route.ts";
import { registerSearchRoutes } from "./features/search/search.route.ts";
import { registerWebAppIconsRoutes } from "./features/webapp-icons/webapp-icons.route.ts";
import { registerDocumentImportRoutes } from "./features/portability/document-import.route.ts";
import { registerPortabilityRoutes } from "./features/portability/portability.route.ts";
import { registerSystemRoutes } from "./features/system/system.route.ts";
import { SystemService } from "./features/system/service.ts";
import { SystemSettingsStore } from "./features/system/settings-store.ts";
import type { Stats } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, join, resolve, sep as SEPARATOR } from "node:path";
import { isNotFoundError, openFileWebStream } from "@internal/fs/runtime.ts";
import { WebAppIconService } from "./features/webapp-icons/service.ts";
import { WallpaperService } from "./features/wallpaper/service.ts";
import { DocumentAssetStore } from "./features/documents/asset-store.ts";
import { DocumentsEvents } from "./features/documents/events.ts";
import { DocumentLockGrantStore } from "./features/documents/lock-grants.ts";
import {
    AiBlobStore,
    AvatarAssetStore,
} from "./internal/storage/binary-asset-store.ts";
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
const PRECOMPRESSIBLE_ASSET_EXT_RE = /\.(?:js|css|wasm|svg)$/i;
const VERSIONED_ASSET_RE =
    /^.+-[A-Za-z0-9_-]{8,}\.(?:js|css|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|otf|wasm)$/;
const ASSET_CONTENT_TYPES: Readonly<Record<string, string>> = {
    ".wasm": "application/wasm",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
};
const STATIC_ETAG_CACHE_MAX_ENTRIES = 256;

interface ResolvedStaticFile {
    path: string;
    stat: Stats;
    realBaseDir: string;
}

interface EtagCacheEntry {
    ino: number;
    ctimeMs: number;
    mtimeMs: number;
    size: number;
    etag: string;
}

class StaticEtagCache {
    readonly #maxEntries: number;
    readonly #entries = new Map<string, EtagCacheEntry>();

    constructor(maxEntries = STATIC_ETAG_CACHE_MAX_ENTRIES) {
        this.#maxEntries = maxEntries;
    }

    async getOrCompute(
        filePath: string,
        fileStat: Stats,
    ): Promise<{ etag: string; bytes?: Uint8Array }> {
        const { ino, ctimeMs, mtimeMs, size } = fileStat;
        const cached = this.#entries.get(filePath);
        if (
            cached && cached.ino === ino && cached.ctimeMs === ctimeMs &&
            cached.mtimeMs === mtimeMs && cached.size === size
        ) {
            this.#entries.delete(filePath);
            this.#entries.set(filePath, cached);
            return { etag: cached.etag };
        }

        const bytes = await readFile(filePath);
        const etag = await computeSha256Etag(bytes);
        this.#entries.delete(filePath);
        if (this.#entries.size >= this.#maxEntries) {
            const oldestKey = this.#entries.keys().next().value;
            if (oldestKey !== undefined) this.#entries.delete(oldestKey);
        }
        this.#entries.set(filePath, { ino, ctimeMs, mtimeMs, size, etag });
        return { etag, bytes };
    }
}

function getStaticContentType(filename: string): string {
    const dotIndex = filename.lastIndexOf(".");
    if (dotIndex !== -1) {
        const ext = filename.slice(dotIndex).toLowerCase();
        const explicit = ASSET_CONTENT_TYPES[ext];
        if (explicit) return explicit;
    }
    return getMimeType(filename) ?? "application/octet-stream";
}

function parseAcceptedEncodings(
    header: string | undefined,
): Array<"br" | "gzip"> {
    if (!header) return [];
    const scores = new Map<"br" | "gzip", number>();
    for (const rawPart of header.split(",")) {
        const segments = rawPart.trim().split(";");
        const encoding = segments[0]?.trim().toLowerCase();
        if (encoding !== "br" && encoding !== "gzip") continue;
        const parsedQ = (() => {
            for (let i = 1; i < segments.length; i++) {
                const param = segments[i]?.trim();
                if (!param || !/^q\s*=/i.test(param)) continue;
                const value = Number(
                    param.slice(param.indexOf("=") + 1).trim(),
                );
                return Number.isFinite(value) ? value : 0;
            }
            return 1;
        })();
        if (parsedQ <= 0) {
            scores.delete(encoding);
            continue;
        }
        const prev = scores.get(encoding) ?? 0;
        if (parsedQ > prev) {
            scores.set(encoding, parsedQ);
        }
    }
    return [...scores.entries()]
        .sort((a, b) => {
            if (b[1] !== a[1]) return b[1] - a[1];
            return a[0] === "br" ? -1 : 1;
        })
        .map(([encoding]) => encoding);
}

function isWithinDir(baseDir: string, targetPath: string): boolean {
    const prefix = baseDir.endsWith(SEPARATOR)
        ? baseDir
        : `${baseDir}${SEPARATOR}`;
    return targetPath.startsWith(prefix);
}

function decodeSafeSegments(relativePath: string): string[] | null {
    if (!relativePath) return null;
    const decoded = (() => {
        try {
            return decodeURIComponent(relativePath);
        } catch {
            return null;
        }
    })();
    if (!decoded || decoded.includes("\0") || decoded.includes("\\")) {
        return null;
    }
    const segments = decoded.split("/");
    for (const seg of segments) {
        if (!seg || seg === "." || seg === "..") {
            return null;
        }
    }
    return segments;
}

async function tryStatFile(filePath: string): Promise<Stats | null> {
    try {
        const fileStat = await stat(filePath);
        return fileStat.isFile() ? fileStat : null;
    } catch {
        return null;
    }
}

async function resolveContainedFile(
    baseDir: string,
    relativePath: string,
): Promise<ResolvedStaticFile | null> {
    const segments = decodeSafeSegments(relativePath);
    if (!segments) return null;
    const resolvedBase = resolve(baseDir);
    const candidate = resolve(resolvedBase, ...segments);
    if (!isWithinDir(resolvedBase, candidate)) return null;
    const fileStat = await tryStatFile(candidate);
    if (!fileStat) return null;
    try {
        const [realBaseDir, realCandidate] = await Promise.all([
            realpath(resolvedBase),
            realpath(candidate),
        ]);
        if (!isWithinDir(realBaseDir, realCandidate)) return null;
        return { path: realCandidate, stat: fileStat, realBaseDir };
    } catch {
        return null;
    }
}

async function tryResolveSidecar(
    baseFile: ResolvedStaticFile,
    suffix: ".br" | ".gz",
): Promise<{ path: string; stat: Stats } | null> {
    const candidate = `${baseFile.path}${suffix}`;
    const fileStat = await tryStatFile(candidate);
    if (!fileStat) return null;
    try {
        const realPath = await realpath(candidate);
        if (!isWithinDir(baseFile.realBaseDir, realPath)) return null;
        return { path: realPath, stat: fileStat };
    } catch {
        return null;
    }
}

async function hasPrecompressedAssetSidecar(
    staticRoot: string,
    path: string,
): Promise<boolean> {
    if (
        !path.startsWith("/assets/") ||
        !PRECOMPRESSIBLE_ASSET_EXT_RE.test(path)
    ) {
        return false;
    }
    const assetsDir = join(staticRoot, "assets");
    const resolved = await resolveContainedFile(
        assetsDir,
        path.slice("/assets/".length),
    );
    if (!resolved) return false;
    const [br, gz] = await Promise.all([
        tryResolveSidecar(resolved, ".br"),
        tryResolveSidecar(resolved, ".gz"),
    ]);
    return br !== null || gz !== null;
}

async function buildFileResponse(
    method: string,
    filePath: string,
    headers: Headers,
    prefetchedBytes?: Uint8Array,
): Promise<Response | null> {
    if (method === "HEAD") {
        return new Response(null, { status: 200, headers });
    }
    if (prefetchedBytes !== undefined) {
        return new Response(prefetchedBytes.slice(), { status: 200, headers });
    }
    try {
        const fileStat = await stat(filePath);
        if (!fileStat.isFile()) return null;
        return new Response(openFileWebStream(filePath), {
            status: 200,
            headers,
        });
    } catch (error) {
        if (isNotFoundError(error)) {
            return null;
        }
        throw error;
    }
}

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
    if (path.startsWith("/api/documents/") && path.includes("/assets/")) {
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

async function computeSha256Etag(
    content: string | Uint8Array,
): Promise<string> {
    const bytes =
        typeof content === "string"
            ? new TextEncoder().encode(content)
            : content.buffer instanceof ArrayBuffer &&
                content.byteOffset === 0 &&
                content.byteLength === content.buffer.byteLength
              ? new Uint8Array(content.buffer)
              : new Uint8Array(content.slice());
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return `"${bufferToHex(digest)}"`;
}

async function computeInlineScriptHashes(
    indexHtmlPath: string,
): Promise<string[]> {
    let html: string;
    try {
        html = await readFile(indexHtmlPath, "utf8");
    } catch (error) {
        if (isNotFoundError(error)) {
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
    const wallpaperService =
        deps.wallpaper ??
        new WallpaperService(undefined, undefined, undefined, deps.store);
    if (!wallpaperService.store && deps.store) {
        wallpaperService.setStore(deps.store);
    }
    const documentAssetStore = deps.documentAssets ??
        DocumentAssetStore.forDatabase(deps.store.storagePath);
    const avatarAssetStore = deps.avatarAssets ??
        new AvatarAssetStore(
            deps.store.storagePath === ":memory:"
                ? ":memory:"
                : join(dirname(deps.store.storagePath), "avatars"),
        );
    const aiBlobStore =
        deps.aiBlobs ??
        deps.ai?.aiBlobs ??
        new AiBlobStore(
            deps.store.storagePath === ":memory:"
                ? ":memory:"
                : join(dirname(deps.store.storagePath), "ai-blobs"),
        );
    const documentLockGrants =
        deps.documentLockGrants ?? new DocumentLockGrantStore(deps.now);
    const documentEvents = deps.documentEvents ?? new DocumentsEvents();
    const sharedDeps: AppDeps = {
        ...deps,
        wallpaper: wallpaperService,
        icons: deps.icons ?? new WebAppIconService(),
        documentAssets: documentAssetStore,
        documentLockGrants,
        documentEvents,
        avatarAssets: avatarAssetStore,
        aiBlobs: aiBlobStore,
        settings: settingsStore,
    };
    if (deps.ai && !deps.ai.icons && sharedDeps.icons) {
        deps.ai.setIcons(sharedDeps.icons);
    }
    if (
        deps.ai &&
        (!deps.ai.aiBlobs ||
            (deps.aiBlobs && deps.ai.aiBlobs !== deps.aiBlobs)) &&
        sharedDeps.aiBlobs
    ) {
        deps.ai.setAiBlobs(sharedDeps.aiBlobs);
    }
    const systemService = new SystemService({
        store: sharedDeps.store,
        settingsStore,
        wallpaperService: sharedDeps.wallpaper,
        iconService: sharedDeps.icons,
        documentAssetStore: sharedDeps.documentAssets,
        documentLockGrants: sharedDeps.documentLockGrants,
        avatarAssetStore: sharedDeps.avatarAssets,
        aiBlobStore: sharedDeps.aiBlobs,
        auth: sharedDeps.auth,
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
        loggerMiddleware(process.env.NODE_ENV === "test" ? false : "console"),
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
    const staticEtagCache = new StaticEtagCache();
    const assetsDir = join(staticRoot, "assets");
    const compressMiddleware = compress();
    app.use("*", async (c, next) => {
        if (shouldSkipCompression(c.req.path)) {
            await next();
            return;
        }
        if (
            (c.req.method === "GET" || c.req.method === "HEAD") &&
            (await hasPrecompressedAssetSidecar(staticRoot, c.req.path))
        ) {
            await next();
            return;
        }
        return await compressMiddleware(c, next);
    });
    // Account-bound JSON must never be served from an HTTP cache after a
    // cookie switch, bypassing the session middleware's owner comparison.
    app.use("/api/*", async (c, next) => {
        await next();
        if (c.req.header("X-Expected-User-Id") !== undefined) {
            c.header("Cache-Control", "private, no-store");
        }
    });
    app.use("/api/*", createBodyLimitMiddleware());
    app.use("/api/*", createApiSecurityMiddleware({ origin: deps.origin }));

    const ai =
        sharedDeps.ai ??
        new AiService({
            store: sharedDeps.store,
            now: sharedDeps.now,
            icons: sharedDeps.icons,
            aiBlobs: sharedDeps.aiBlobs,
        });
    sharedDeps.ai = ai;
    const routes = new Routes<AppEnv>();
    registerAuthRoutes(routes, sharedDeps);
    registerAvatarRoutes(routes, sharedDeps);
    registerUserRoutes(routes, sharedDeps);
    registerBookmarksRoutes(routes, sharedDeps);
    registerDocumentsRoutes(routes, sharedDeps);
    registerPreferencesRoutes(routes, sharedDeps);
    registerHomeRoutes(routes, sharedDeps);
    registerWallpaperRoutes(routes, sharedDeps);
    registerAiRoutes(routes, sharedDeps, ai);
    registerTaskRoutes(routes, sharedDeps, ai);
    registerCapabilityRoutes(routes, sharedDeps, ai);
    registerPricingRoutes(routes, sharedDeps, ai);
    registerSpaceRoutes(routes, sharedDeps, ai);
    registerSourceRoutes(routes, sharedDeps, ai);
    registerAiSearchRoutes(routes, sharedDeps, ai);
    registerImageStudioRoutes(routes, sharedDeps, ai);
    registerArtifactRoutes(routes, sharedDeps, ai);
    registerComparisonRoutes(routes, sharedDeps, ai);
    registerResearchRoutes(routes, sharedDeps, ai);
    registerContextRoutes(routes, sharedDeps, ai);
    registerAuditRoutes(routes, deps);
    registerSearchRoutes(routes, sharedDeps);
    registerWebAppIconsRoutes(routes, sharedDeps);
    registerPortabilityRoutes(routes, sharedDeps);
    registerDocumentImportRoutes(routes, sharedDeps);
    registerSystemRoutes(routes, sharedDeps, systemService);
    routes.mount(app, [createSessionMiddleware(deps.auth), aiWriteGate]);
    app.on(["GET", "HEAD"], "/assets/*", async (c) => {
        const relativePath = c.req.path.slice("/assets/".length);
        const resolved = await resolveContainedFile(assetsDir, relativePath);
        if (!resolved) {
            return staticNotFound(c);
        }

        const filename = c.req.path.slice(c.req.path.lastIndexOf("/") + 1);
        const versioned = VERSIONED_ASSET_RE.test(filename);
        const headers = new Headers({
            "Content-Type": getStaticContentType(filename),
            "Cache-Control": versioned
                ? "public, max-age=31536000, immutable"
                : "no-cache",
        });

        const selectedFile = await (async () => {
            if (!PRECOMPRESSIBLE_ASSET_EXT_RE.test(filename)) {
                return {
                    path: resolved.path,
                    size: resolved.stat.size,
                    encoding: null as "br" | "gzip" | null,
                    hasSidecars: false,
                };
            }
            const [br, gz] = await Promise.all([
                tryResolveSidecar(resolved, ".br"),
                tryResolveSidecar(resolved, ".gz"),
            ]);
            const hasSidecars = br !== null || gz !== null;
            for (const encoding of parseAcceptedEncodings(
                c.req.header("accept-encoding"),
            )) {
                const candidate = encoding === "br" ? br : gz;
                if (candidate) {
                    return {
                        path: candidate.path,
                        size: candidate.stat.size,
                        encoding,
                        hasSidecars,
                    };
                }
            }
            return {
                path: resolved.path,
                size: resolved.stat.size,
                encoding: null as "br" | "gzip" | null,
                hasSidecars,
            };
        })();

        if (selectedFile.hasSidecars) {
            headers.set("Vary", "Accept-Encoding");
        }
        if (selectedFile.encoding) {
            headers.set("Content-Encoding", selectedFile.encoding);
        }
        headers.set("Content-Length", String(selectedFile.size));

        const res = await buildFileResponse(
            c.req.method,
            selectedFile.path,
            headers,
        );
        return res ?? staticNotFound(c);
    });
    app.all("/assets/*", staticNotFound);
    app.all("/assets", staticNotFound);

    // Unversioned install files revalidate so a deploy reaches clients at once.
    const createRevalidatedHandler =
        (baseDir: string, prefix: string) => async (c: Context<AppEnv>) => {
            const relativePath = c.req.path.slice(prefix.length);
            const resolved = await resolveContainedFile(baseDir, relativePath);
            if (!resolved) {
                return staticNotFound(c);
            }
            const { etag, bytes } = await staticEtagCache.getOrCompute(
                resolved.path,
                resolved.stat,
            );
            if (matchesIfNoneMatch(c.req.header("if-none-match"), etag)) {
                c.header("ETag", etag);
                c.header("Cache-Control", "no-cache");
                return c.body(null, 304);
            }
            const filename = c.req.path.slice(c.req.path.lastIndexOf("/") + 1);
            const headers = new Headers({
                "Content-Type": getStaticContentType(filename),
                "Cache-Control": "no-cache",
                ETag: etag,
                "Content-Length": String(resolved.stat.size),
            });
            const res = await buildFileResponse(
                c.req.method,
                resolved.path,
                headers,
                bytes,
            );
            return res ?? staticNotFound(c);
        };
    for (const { path, baseDir, prefix } of [
        { path: PWA_MANIFEST_PATH, baseDir: staticRoot, prefix: "/" },
        { path: SERVICE_WORKER_PATH, baseDir: staticRoot, prefix: "/" },
        {
            path: `${PWA_ICONS_PATH}/*`,
            baseDir: join(staticRoot, PWA_ICONS_PATH.slice(1)),
            prefix: `${PWA_ICONS_PATH}/`,
        },
        {
            path: "/textures/*",
            baseDir: join(staticRoot, "textures"),
            prefix: "/textures/",
        },
    ]) {
        app.on(
            ["GET", "HEAD"],
            path,
            createRevalidatedHandler(baseDir, prefix),
        );
        app.all(path, staticNotFound);
    }
    app.all(PWA_ICONS_PATH, staticNotFound);
    app.all("/textures", staticNotFound);

    let cachedIndexHtml: Promise<{ html: string; etag: string }> | null = null;
    const loadIndexHtml = (): Promise<{ html: string; etag: string }> => {
        const readAndHash = async () => {
            const html = await readFile(`${staticRoot}/index.html`, "utf8");
            const etag = await computeSha256Etag(html);
            return { html, etag };
        };
        if (process.env.NODE_ENV !== "production") {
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
