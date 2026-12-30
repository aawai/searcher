import { readdir, rm, stat } from "node:fs/promises";
import http from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import {
    isNotFoundError,
    makeTempDir,
    type RunningHttpServer,
    startHttpServer,
} from "../../src/internal/fs/runtime.ts";
import { createApp } from "../../src/app.ts";
import { openDatabase } from "../../src/db/database.ts";
import { migrateDatabase } from "../../src/db/migrate.ts";
import { backfillDocumentMaterializedData } from "../../src/db/m4-backfill.ts";
import { cleanupLegacyInlineAiMessageBlobs } from "../../src/db/ai-parts-cleanup.ts";
import { migrateInlineBlobsToDisk } from "../../src/db/blob-migrator.ts";
import {
    AiBlobStore,
    AvatarAssetStore,
    parseBinaryAssetFsFilename,
} from "../../src/internal/storage/binary-asset-store.ts";
import {
    aiBlobs,
    aiConversations,
    aiMessages,
    aiModels,
    aiProviders,
} from "../../src/db/ai-schema.ts";
import {
    documentNotebooks,
    preferences,
    users,
    webappGroups,
    webapps,
} from "../../src/db/schema.ts";
import { encryptApiKey } from "../../src/features/ai/crypto.ts";
import { AiService } from "../../src/features/ai/service.ts";
import {
    AuthService,
    SESSION_COOKIE_NAME,
} from "../../src/features/auth/service.ts";
import { DocumentAssetStore } from "../../src/features/documents/asset-store.ts";
import { SystemSettingsStore } from "../../src/features/system/settings-store.ts";
import { WallpaperService } from "../../src/features/wallpaper/service.ts";
import { WebAppIconService } from "../../src/features/webapp-icons/service.ts";
import {
    analyzeDocumentTasks,
    extractPrimaryCommand,
} from "../../src/shared/markdown.ts";

export interface LatencyStats {
    iterations: number;
    minMs: number;
    p50Ms: number;
    p95Ms: number;
    maxMs: number;
    avgMs: number;
}

export interface EndpointLatencyStats {
    endpoint: string;
    statusCodes: number[];
    stats: LatencyStats;
}

export interface StaticAssetBenchResult {
    kind: "css" | "wasm";
    filename: string;
    path: string;
    status: number;
    ms: number;
    contentEncoding: string | null;
    transferBytes: number;
    rawBytes: number;
    cacheControl: string | null;
    vary: string | null;
}

export interface BackendBenchResult {
    seedSummary: {
        documents: number;
        notebooks: number;
        webapps: number;
        webappGroups: number;
        rawImageBytes: number;
        imageDataUrlBytes: number;
        hubBacklinkSeededCount: number;
    };
    homeBurst8Concurrent: {
        rounds: number;
        endpoints: string[];
        allStatus200: boolean;
        burstWallMs: LatencyStats;
        requestMs: LatencyStats;
        perEndpoint: EndpointLatencyStats[];
    };
    documentAutoSavePatch: {
        stats: LatencyStats;
        statusCodes: number[];
        finalVersion: number;
    };
    documentTags: {
        stats: LatencyStats;
        statusCodes: number[];
        tagCount: number;
    };
    documentBacklinks: {
        stats: LatencyStats;
        statusCodes: number[];
        backlinkCount: number;
        outlinkCount: number;
    };
    documentTasksOverview: {
        stats: LatencyStats;
        statusCodes: number[];
        documentCount: number;
    };
    aiChatStreamWithImage: {
        iterations: number;
        statusCodes: number[];
        ttfbMs: LatencyStats;
        firstTokenMs: LatencyStats;
        totalMs: LatencyStats;
    };
    aiBlobRepeatVisit: {
        blobId: string;
        status: number;
        bytes: number;
        durationMs: number;
        etag: string | null;
        cacheControl: string | null;
        usedIfNoneMatch: boolean;
        repeatStatus: number;
        repeatBytes: number;
        repeatDurationMs: number;
        dbFileBytes: number;
        sqliteFileBytes: number;
        walFileBytes: number;
        aiBlobRowBytes: number;
        aiBlobDiskBytes: number;
        aiMessagePartsBytes: number;
        rawImageBytes: number;
    };
    staticAssetsCold: {
        css: StaticAssetBenchResult;
        wasm: StaticAssetBenchResult;
    };
}

const HOME_ENDPOINTS = [
    "/api/auth/session",
    "/api/preferences",
    "/api/webapps",
    "/api/documents?scope=home",
    "/api/home/continue",
    "/api/ai/models",
    "/api/documents/tags",
    "/api/documents/tasks/overview",
] as const;

const TAG_POOL = [
    "architecture",
    "performance",
    "frontend",
    "backend",
    "sqlite",
    "fts5",
    "react",
    "markdown",
    "ai",
    "cache",
    "indexing",
    "streaming",
    "rendering",
    "layout",
    "security",
    "backup",
    "pwa",
    "testing",
    "bench",
    "observability",
    "架构",
    "性能",
    "前端",
    "后端",
    "缓存",
    "检索",
    "任务",
    "设计",
    "文档",
    "笔记",
] as const;

const HUB_TITLES = [
    "核心架构总览",
    "性能基准规范",
    "索引策略笔记",
    "前端渲染管线",
    "缓存一致性",
] as const;

const DOC_COUNT = 500;
const NOTEBOOK_COUNT = 10;
const WEBAPP_COUNT = 50;
const WEBAPP_GROUP_COUNT = 5;
const RAW_IMAGE_TARGET_BYTES = 2 * 1024 * 1024;
const HOME_BURST_ROUNDS = 6;
const DOC_BENCH_ITERATIONS = 12;
const AI_STREAM_ITERATIONS = 3;
const BENCH_ENCRYPTION_KEY = "searcher-perf-bench-encryption-key-2026";

function round2(value: number): number {
    return Math.round(value * 100) / 100;
}

function percentile(sorted: readonly number[], p: number): number {
    if (sorted.length === 0) return 0;
    const rank = Math.ceil((p / 100) * sorted.length) - 1;
    const index = Math.min(sorted.length - 1, Math.max(0, rank));
    return round2(sorted[index]);
}

function computeLatencyStats(samples: readonly number[]): LatencyStats {
    if (samples.length === 0) {
        return {
            iterations: 0,
            minMs: 0,
            p50Ms: 0,
            p95Ms: 0,
            maxMs: 0,
            avgMs: 0,
        };
    }
    const sorted = [...samples].sort((a, b) => a - b);
    const sum = sorted.reduce((acc, value) => acc + value, 0);
    return {
        iterations: sorted.length,
        minMs: round2(sorted[0]),
        p50Ms: percentile(sorted, 50),
        p95Ms: percentile(sorted, 95),
        maxMs: round2(sorted[sorted.length - 1]),
        avgMs: round2(sum / sorted.length),
    };
}

function encodeBase64Chunked(bytes: Uint8Array): string {
    // Use a chunk size divisible by 3 so concatenated base64 segments need no mid-stream padding.
    const alignedChunk = 3 * 1024 * 16; // 49,152 bytes
    const out: string[] = [];
    for (let i = 0; i < bytes.length; i += alignedChunk) {
        const slice = bytes.subarray(
            i,
            Math.min(bytes.length, i + alignedChunk),
        );
        let binary = "";
        for (let j = 0; j < slice.length; j++) {
            binary += String.fromCharCode(slice[j]);
        }
        out.push(btoa(binary));
    }
    return out.join("");
}

function createSyntheticPngBytes(targetBytes: number): Uint8Array {
    // Valid PNG signature + IHDR + deterministic incompressible IDAT-sized payload + IEND.
    const pngSignature = new Uint8Array([
        0x89,
        0x50,
        0x4e,
        0x47,
        0x0d,
        0x0a,
        0x1a,
        0x0a,
    ]);
    const ihdr = new Uint8Array([
        0x00,
        0x00,
        0x00,
        0x0d,
        0x49,
        0x48,
        0x44,
        0x52,
        0x00,
        0x00,
        0x04,
        0x00,
        0x00,
        0x00,
        0x04,
        0x00,
        0x08,
        0x02,
        0x00,
        0x00,
        0x00,
        0xf0,
        0x7f,
        0xbc,
        0xd4,
    ]);
    const iend = new Uint8Array([
        0x00,
        0x00,
        0x00,
        0x00,
        0x49,
        0x45,
        0x4e,
        0x44,
        0xae,
        0x42,
        0x60,
        0x82,
    ]);
    const overhead = pngSignature.length + ihdr.length + 12 + iend.length;
    const payloadLen = Math.max(0, targetBytes - overhead);
    const out = new Uint8Array(overhead + payloadLen);
    let offset = 0;
    out.set(pngSignature, offset);
    offset += pngSignature.length;
    out.set(ihdr, offset);
    offset += ihdr.length;

    const view = new DataView(out.buffer);
    view.setUint32(offset, payloadLen, false);
    offset += 4;
    out[offset++] = 0x49; // I
    out[offset++] = 0x44; // D
    out[offset++] = 0x41; // A
    out[offset++] = 0x54; // T

    // Deterministic LCG bytes simulate incompressible PNG deflate payload.
    let state = 0x9e3779b9;
    for (let i = 0; i < payloadLen; i++) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        out[offset + i] = state >>> 24;
    }
    offset += payloadLen;
    view.setUint32(offset, 0, false); // placeholder CRC (magic-byte check only)
    offset += 4;
    out.set(iend, offset);
    return out;
}

function buildDocumentBody(index: number, revision = 0): string {
    const tagA = TAG_POOL[index % TAG_POOL.length];
    const tagB = TAG_POOL[(index * 7 + 3) % TAG_POOL.length];
    const tagC = TAG_POOL[(index * 13 + 11) % TAG_POOL.length];
    const hubA = HUB_TITLES[index % HUB_TITLES.length];
    const hubB = HUB_TITLES[(index + 1) % HUB_TITLES.length];
    const peerDoc = `文档 ${((index + 17) % DOC_COUNT).toString().padStart(3, "0")} 架构笔记`;
    const codeSnippet = index % 3 === 0
        ? `\n\`\`\`ts\nexport function metric_${index}(input: number): number {\n    return Math.round((input + ${index + revision}) * 1.25);\n}\n\`\`\`\n`
        : "";

    return [
        `# 文档 ${index.toString().padStart(3, "0")} 设计记录${revision > 0 ? `（修订 ${revision}）` : ""}`,
        "",
        `本节围绕 #${tagA} 与 #${tagB} 记录第 ${index} 篇工作笔记，关联 [[${hubA}]] 以及 [[${hubB}]]，并参考 [[${peerDoc}]] 的边界设计。`,
        "",
        "## 关键说明",
        "",
        `为了保证在 500 篇文档规模下的读写吞吐与检索一致性，当前方案覆盖标签解析、双向链接统计、全文检索触发器与自动保存节流策略（关键词：#${tagC}）。` +
        "正文保持接近真实技术笔记的长度，避免空文档或超短文本掩盖 remark AST 解析、FTS5 更新和任务统计的实际耗时。",
        "",
        "在多标签页协同场景中，编辑端会持续提交快照增量并依赖服务端版本号做乐观并发控制，同时侧栏会根据最近更新、标签聚合和待办概览动态刷新视图状态。",
        "",
        "## 待办事项",
        "",
        `- [ ] 复核第 ${index} 篇文档的索引覆盖与查询延迟 #${tagA}`,
        `- [ ] 验证 [[${hubA}]] 反向链接上下文摘要稳定性`,
        `- [x] 整理 #${tagB} 阶段性基准说明与数据样本`,
        index % 2 === 0 ? `- [ ] 跟进 #${tagC} 回归用例补充（r${revision}）` : "",
        codeSnippet,
    ].filter((line, idx, arr) =>
        line !== "" || (idx > 0 && arr[idx - 1] !== "")
    ).join("\n");
}

async function startMockOpenAiServer(): Promise<{
    origin: string;
    close: () => Promise<void>;
}> {
    const encoder = new TextEncoder();
    const frame = (value: unknown) =>
        encoder.encode(
            `data: ${
                typeof value === "string" ? value : JSON.stringify(value)
            }\n\n`,
        );
    const makeChunk = (
        delta: Record<string, unknown>,
        finish: string | null = null,
        usage?: Record<string, number>,
    ) => ({
        id: "chatcmpl-bench",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "bench-vision-model",
        choices: [{ index: 0, delta, finish_reason: finish }],
        ...(usage ? { usage } : {}),
    });

    const server = await startHttpServer(
        async (request) => {
            const url = new URL(request.url);
            if (url.pathname === "/v1/models") {
                return Response.json({
                    object: "list",
                    data: [{ id: "bench-vision-model", object: "model" }],
                });
            }
            if (
                url.pathname !== "/v1/chat/completions" ||
                request.method !== "POST"
            ) {
                return new Response("Not Found", { status: 404 });
            }
            const body = await request.json() as { stream?: boolean };
            if (body.stream === false) {
                return Response.json({
                    choices: [{
                        index: 0,
                        message: { role: "assistant", content: "基准测试对话" },
                        finish_reason: "stop",
                    }],
                });
            }

            const stream = new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(
                        frame(makeChunk({ role: "assistant", content: "图片" })),
                    );
                    controller.enqueue(
                        frame(makeChunk({ content: "附件校验通过，" })),
                    );
                    controller.enqueue(
                        frame(makeChunk({ content: "基准流式响应完成。" })),
                    );
                    controller.enqueue(
                        frame(
                            makeChunk({}, "stop", {
                                prompt_tokens: 120,
                                completion_tokens: 24,
                            }),
                        ),
                    );
                    controller.enqueue(frame("[DONE]"));
                    controller.close();
                },
            });

            return new Response(stream, {
                headers: { "content-type": "text/event-stream" },
            });
        },
        { hostname: "127.0.0.1", port: 0 },
    );

    return {
        origin: `http://127.0.0.1:${server.port}`,
        close: () => server.shutdown(),
    };
}

function httpGetRaw(
    url: string,
    headers: Record<string, string>,
): Promise<{
    status: number;
    headers: Record<string, string | string[] | undefined>;
    bodyBytes: number;
    ms: number;
}> {
    return new Promise((resolve, reject) => {
        const start = performance.now();
        const req = http.get(
            url,
            { headers: { ...headers, Connection: "close" }, agent: false },
            (res) => {
                let bodyBytes = 0;
                res.on("data", (chunk: Uint8Array) => {
                    bodyBytes += chunk.byteLength;
                });
                res.on("end", () => {
                    resolve({
                        status: res.statusCode ?? 0,
                        headers: res.headers,
                        bodyBytes,
                        ms: round2(performance.now() - start),
                    });
                });
                res.on("error", reject);
            },
        );
        req.on("error", reject);
    });
}

async function resolveStaticAssetPaths(frontendPath: string): Promise<{
    css: { filename: string; rawBytes: number };
    wasm: { filename: string; rawBytes: number };
}> {
    const assetsDir = join(frontendPath, "assets");
    let css: { filename: string; rawBytes: number } | undefined;
    let wasm: { filename: string; rawBytes: number } | undefined;

    try {
        for (const entry of await readdir(assetsDir, { withFileTypes: true })) {
            if (!entry.isFile()) continue;
            if (!css && /^web-.*\.css$/.test(entry.name)) {
                const info = await stat(join(assetsDir, entry.name));
                css = { filename: entry.name, rawBytes: info.size };
            } else if (!wasm && /^anydoc_wasm_bg-.*\.wasm$/.test(entry.name)) {
                const info = await stat(join(assetsDir, entry.name));
                wasm = { filename: entry.name, rawBytes: info.size };
            }
            if (css && wasm) break;
        }
    } catch (error) {
        if (isNotFoundError(error)) {
            throw new Error(
                `Missing ${assetsDir} — run \`pnpm run build\` first.`,
            );
        }
        throw error;
    }

    if (!css) {
        throw new Error(
            `Could not find web-*.css in ${assetsDir} — run \`pnpm run build\` first.`,
        );
    }
    if (!wasm) {
        throw new Error(
            `Could not find anydoc_wasm_bg-*.wasm in ${assetsDir} — run \`pnpm run build\` first.`,
        );
    }
    return { css, wasm };
}

async function statSizeOrZero(path: string): Promise<number> {
    try {
        const info = await stat(path);
        return info.size;
    } catch (error) {
        if (isNotFoundError(error)) return 0;
        throw error;
    }
}

export async function runBackendBench(): Promise<BackendBenchResult> {
    const frontendPath = fileURLToPath(
        new URL("../../web/dist", import.meta.url),
    );
    const assetPaths = await resolveStaticAssetPaths(frontendPath);

    const prevNodeEnv = process.env.NODE_ENV;
    // Suppress pino-pretty stdout noise so `--json` remains strictly valid JSON.
    process.env.NODE_ENV = "test";

    const tempDir = await makeTempDir({
        prefix: "searcher_backend_bench_",
    });
    const dbPath = join(tempDir, "searcher.sqlite");
    const store = openDatabase(dbPath);
    const mockAi = await startMockOpenAiServer();
    let appServer: RunningHttpServer | undefined;

    try {
        await migrateDatabase(store);

        const icons = new WebAppIconService(join(tempDir, "icons"));
        const wallpaper = new WallpaperService(
            join(tempDir, "wallpapers"),
            undefined,
            Date.now,
            store,
        );
        const documentAssets = new DocumentAssetStore(
            join(tempDir, "document-assets"),
        );
        const avatarAssets = new AvatarAssetStore(join(tempDir, "avatars"));
        const aiBlobsStore = new AiBlobStore(join(tempDir, "ai-blobs"));
        const settings = new SystemSettingsStore(":memory:");
        const ai = new AiService({
            store,
            encryptionKey: BENCH_ENCRYPTION_KEY,
            icons,
            aiBlobs: aiBlobsStore,
        });

        let appHandler: ((request: Request) => Response | Promise<Response>) =
            () => new Response("Starting", { status: 503 });
        appServer = await startHttpServer(
            (request) => appHandler(request),
            { hostname: "127.0.0.1", port: 0 },
        );
        const origin = `http://127.0.0.1:${appServer.port}`;
        const auth = new AuthService({ store, origin });
        await auth.getDummyHash();

        const app = createApp({
            store,
            auth,
            origin,
            settings,
            wallpaper,
            icons,
            documentAssets,
            avatarAssets,
            aiBlobs: aiBlobsStore,
            ai,
        }, { frontendPath });
        appHandler = (request) => app.fetch(request);

        // Seed user, notebooks, 500 documents, 50 webapps, and 2 MB image AI conversation.
        const now = Date.now();
        const userId = crypto.randomUUID();
        const passwordHash = await auth.hashPassword("Bench-pass-2026!");
        const providerId = `prov_${crypto.randomUUID()}`;
        const modelDbId = `model_${crypto.randomUUID()}`;
        const conversationId = `conv_${crypto.randomUUID()}`;
        const userMsgId = `msg_${crypto.randomUUID()}`;
        const assistantMsgId = `msg_${crypto.randomUUID()}`;
        const seededBlobId = `blob_${crypto.randomUUID()}`;

        const pngBytes = createSyntheticPngBytes(RAW_IMAGE_TARGET_BYTES);
        const imageDataUrl = `data:image/png;base64,${encodeBase64Chunked(pngBytes)}`;
        const encryptedApiKey = await encryptApiKey(
            "sk-bench-mock-key",
            BENCH_ENCRYPTION_KEY,
        );

        const notebookIds = Array.from(
            { length: NOTEBOOK_COUNT },
            (_, i) => `nb_${i.toString().padStart(2, "0")}`,
        );
        const groupIds = Array.from(
            { length: WEBAPP_GROUP_COUNT },
            (_, i) => `grp_${i.toString().padStart(2, "0")}`,
        );

        const hubDocId = "doc_000";
        const targetPatchDocId = "doc_005";
        let targetPatchVersion = 1;
        let hubBacklinkSeededCount = 0;

        await store.run(async (db) => {
            await db.insert(users).values({
                id: userId,
                username: "bench_user",
                displayName: "Bench User",
                passwordHash,
                role: "user",
                disabled: false,
                mustChangePassword: false,
                authVersion: 1,
                createdAt: now,
                updatedAt: now,
            });

            await db.insert(preferences).values({
                userId,
                defaultEngine: "bing",
                theme: "system",
                accent: "wallpaper",
                showHomeContinue: true,
            });

            await db.insert(documentNotebooks).values(
                notebookIds.map((id, idx) => ({
                    id,
                    userId,
                    parentId: null,
                    name: `笔记本 ${idx + 1}`,
                    sortOrder: idx,
                    createdAt: now - idx * 1000,
                    updatedAt: now - idx * 1000,
                })),
            );

            await db.insert(webappGroups).values(
                groupIds.map((id, idx) => ({
                    id,
                    userId,
                    name: `常用分组 ${idx + 1}`,
                    sortOrder: idx,
                    folderSize: "small" as const,
                    createdAt: now,
                    updatedAt: now,
                })),
            );

            await db.insert(webapps).values(
                Array.from({ length: WEBAPP_COUNT }, (_, idx) => ({
                    id: `app_${idx.toString().padStart(3, "0")}`,
                    userId,
                    name: `应用 ${idx + 1}`,
                    url: `https://example.com/app/${idx + 1}`,
                    groupId: groupIds[idx % WEBAPP_GROUP_COUNT],
                    iconAssetId: null,
                    iconSource: "default" as const,
                    sortOrder: WEBAPP_COUNT - idx,
                    openMode: "new_tab" as const,
                    deletedAt: null,
                    createdAt: now - idx * 100,
                    updatedAt: now - idx * 100,
                })),
            );

            await db.insert(aiProviders).values({
                id: providerId,
                ownerUserId: userId,
                scope: "user",
                name: "Local Bench Provider",
                baseUrl: `${mockAi.origin}/v1`,
                encryptedApiKey,
                discoveryMode: "openai-compatible",
                enabled: true,
                createdAt: now,
                updatedAt: now,
            });

            await db.insert(aiModels).values({
                id: modelDbId,
                providerId,
                modelId: "bench-vision-model",
                displayName: "Bench Vision Model",
                enabled: true,
                visibleToUsers: true,
                isDefault: true,
                supportsText: true,
                supportsVision: true,
                supportsTools: true,
                supportsStreaming: true,
                updatedAt: now,
            });

            await db.insert(aiConversations).values({
                id: conversationId,
                userId,
                title: "2MB 图片附件基准对话",
                historyEnabled: true,
                activeLeafMessageId: assistantMsgId,
                systemInstruction: null,
                createdAt: now,
                updatedAt: now,
            });

            await db.insert(aiBlobs).values({
                id: seededBlobId,
                userId,
                conversationId,
                mimeType: "image/png",
                data: imageDataUrl,
                size: pngBytes.byteLength,
                createdAt: now,
            });

            const userPartsJson = JSON.stringify([
                { type: "text", text: "请分析这张 2MB 测试图片。" },
                {
                    type: "attachment",
                    id: seededBlobId,
                    name: "bench-image.png",
                    mimeType: "image/png",
                    size: pngBytes.byteLength,
                    url: `/api/ai/blobs/${seededBlobId}`,
                    data: imageDataUrl,
                },
            ]);

            await db.insert(aiMessages).values([
                {
                    id: userMsgId,
                    conversationId,
                    parentMessageId: null,
                    role: "user",
                    content: "请分析这张 2MB 测试图片。",
                    providerId: null,
                    modelId: null,
                    status: "complete",
                    partsJson: userPartsJson,
                    createdAt: now,
                },
                {
                    id: assistantMsgId,
                    conversationId,
                    parentMessageId: userMsgId,
                    role: "assistant",
                    content: "已完成 2MB 图片附件的解析说明。",
                    providerId,
                    modelId: "bench-vision-model",
                    status: "complete",
                    partsJson: null,
                    createdAt: now + 50,
                },
            ]);
        });

        // Batch-insert 500 documents in a single native transaction (fires FTS triggers).
        await store.nativeTransaction((native) => {
            const insertDoc = native.prepare(`
                INSERT INTO documents (
                    id, user_id, notebook_id, title, kind,
                    open_task_count, total_task_count,
                    primary_command, primary_command_lang,
                    current_body, current_version,
                    is_favorite, is_home_fixed, home_sort_order, sort_order,
                    last_opened_at, deleted_at, created_at, updated_at
                ) VALUES (?, ?, ?, ?, 'doc', ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, NULL, ?, ?)
            `);
            const insertVersion = native.prepare(`
                INSERT INTO document_versions (
                    id, document_id, user_id, version, title, body, reason, created_at
                ) VALUES (?, ?, ?, 1, ?, ?, 'manual', ?)
            `);

            for (let i = 0; i < DOC_COUNT; i++) {
                const docId = `doc_${i.toString().padStart(3, "0")}`;
                const title = i < HUB_TITLES.length
                    ? HUB_TITLES[i]
                    : `文档 ${i.toString().padStart(3, "0")} 架构笔记`;
                const body = buildDocumentBody(i);
                if (body.includes(`[[${HUB_TITLES[0]}]]`)) {
                    hubBacklinkSeededCount++;
                }
                const taskStats = analyzeDocumentTasks(body);
                const commandInfo = extractPrimaryCommand(body);
                const createdAt = now - (DOC_COUNT - i) * 60_000;
                const updatedAt = now - (DOC_COUNT - i) * 15_000;
                const lastOpenedAt = i < 20 ? now - i * 30_000 : null;
                const isHomeFixed = i < 12 ? 1 : 0;
                const isFavorite = i % 10 === 0 ? 1 : 0;

                insertDoc.run(
                    docId,
                    userId,
                    notebookIds[i % NOTEBOOK_COUNT],
                    title,
                    taskStats.open,
                    taskStats.total,
                    commandInfo?.command ?? null,
                    commandInfo?.lang ?? null,
                    body,
                    isFavorite,
                    isHomeFixed,
                    i,
                    i,
                    lastOpenedAt,
                    createdAt,
                    updatedAt,
                );
                if (docId === targetPatchDocId || i < 5) {
                    insertVersion.run(
                        `ver_${docId}_1`,
                        docId,
                        userId,
                        title,
                        body,
                        createdAt,
                    );
                }
            }
        });

        // Simulate startup M4.1 backfill, inline AI parts cleanup, and M4.2 blob disk offload on an upgraded legacy DB.
        await backfillDocumentMaterializedData(store);
        const aiCleanup = await cleanupLegacyInlineAiMessageBlobs(store);
        await migrateInlineBlobsToDisk(store, {
            avatarStore: avatarAssets,
            aiBlobStore: aiBlobsStore,
            extraFreedBytes: aiCleanup.freedBytes,
        });

        const { token } = await auth.createSession(userId, 1);
        const sessionCookie = `${SESSION_COOKIE_NAME}=${token}`;
        const authHeaders = { Cookie: sessionCookie };
        const jsonHeaders = {
            Cookie: sessionCookie,
            Origin: origin,
            "Content-Type": "application/json",
        };

        // Measure DB footprint immediately after seeding (before chat stream appends extra 2MB rows).
        const sqliteFileBytes = await statSizeOrZero(dbPath);
        const walFileBytes = await statSizeOrZero(`${dbPath}-wal`);
        const dbFileBytes = sqliteFileBytes + walFileBytes;
        const encoder = new TextEncoder();
        const { aiBlobRowBytes, aiBlobStorageRef, aiMessagePartsBytes } =
            await store.run(
                async (db) => {
                    const [blobRow] = await db
                        .select({
                            data: aiBlobs.data,
                            storageRef: aiBlobs.storageRef,
                        })
                        .from(aiBlobs)
                        .where(eq(aiBlobs.id, seededBlobId))
                        .limit(1)
                        .all();
                    const [msgRow] = await db
                        .select({ partsJson: aiMessages.partsJson })
                        .from(aiMessages)
                        .where(eq(aiMessages.id, userMsgId))
                        .limit(1)
                        .all();
                    return {
                        aiBlobRowBytes: blobRow?.data
                            ? encoder.encode(blobRow.data).byteLength
                            : 0,
                        aiBlobStorageRef: blobRow?.storageRef ?? null,
                        aiMessagePartsBytes: msgRow?.partsJson
                            ? encoder.encode(msgRow.partsJson).byteLength
                            : 0,
                    };
                },
            );
        const aiBlobFilename = aiBlobStorageRef
            ? parseBinaryAssetFsFilename(aiBlobStorageRef)
            : null;
        const aiBlobDiskBytes = aiBlobFilename
            ? await statSizeOrZero(
                join(aiBlobsStore.storageDir, aiBlobFilename),
            )
            : 0;

        // 8. Static assets cold (run BEFORE any warmup hits `/assets/*`).
        const measureStaticAsset = async (
            kind: "css" | "wasm",
            info: { filename: string; rawBytes: number },
        ): Promise<StaticAssetBenchResult> => {
            const path = `/assets/${info.filename}`;
            const raw = await httpGetRaw(`${origin}${path}`, {
                "Accept-Encoding": "br, gzip",
            });
            const contentEncodingHeader = raw.headers["content-encoding"];
            const cacheControlHeader = raw.headers["cache-control"];
            const varyHeader = raw.headers["vary"];
            return {
                kind,
                filename: info.filename,
                path,
                status: raw.status,
                ms: raw.ms,
                contentEncoding: typeof contentEncodingHeader === "string"
                    ? contentEncodingHeader
                    : null,
                transferBytes: raw.bodyBytes,
                rawBytes: info.rawBytes,
                cacheControl: typeof cacheControlHeader === "string"
                    ? cacheControlHeader
                    : null,
                vary: typeof varyHeader === "string" ? varyHeader : null,
            };
        };

        const staticAssetsCold = {
            css: await measureStaticAsset("css", assetPaths.css),
            wasm: await measureStaticAsset("wasm", assetPaths.wasm),
        };

        // 1. Home burst: 8 concurrent read endpoints across 6 rounds.
        const burstWallSamples: number[] = [];
        const allRequestSamples: number[] = [];
        const perEndpointSamples = new Map<
            string,
            { times: number[]; statuses: number[] }
        >();
        for (const ep of HOME_ENDPOINTS) {
            perEndpointSamples.set(ep, { times: [], statuses: [] });
        }
        let allStatus200 = true;

        for (let round = 0; round < HOME_BURST_ROUNDS; round++) {
            const burstStart = performance.now();
            await Promise.all(
                HOME_ENDPOINTS.map(async (ep) => {
                    const reqStart = performance.now();
                    const res = await fetch(`${origin}${ep}`, {
                        headers: authHeaders,
                    });
                    await res.arrayBuffer();
                    const elapsed = performance.now() - reqStart;
                    if (res.status !== 200) allStatus200 = false;
                    allRequestSamples.push(elapsed);
                    const bucket = perEndpointSamples.get(ep)!;
                    bucket.times.push(elapsed);
                    bucket.statuses.push(res.status);
                }),
            );
            burstWallSamples.push(performance.now() - burstStart);
        }

        const perEndpoint: EndpointLatencyStats[] = HOME_ENDPOINTS.map((ep) => {
            const bucket = perEndpointSamples.get(ep)!;
            return {
                endpoint: ep,
                statusCodes: bucket.statuses,
                stats: computeLatencyStats(bucket.times),
            };
        });

        // 2. Document auto-save PATCH on 500-doc DB.
        const patchSamples: number[] = [];
        const patchStatuses: number[] = [];
        for (let i = 1; i <= DOC_BENCH_ITERATIONS; i++) {
            const nextBody = buildDocumentBody(5, i);
            const nextTitle = `文档 005 架构笔记 r${i}`;
            const start = performance.now();
            const res = await fetch(
                `${origin}/api/documents/${targetPatchDocId}`,
                {
                    method: "PATCH",
                    headers: jsonHeaders,
                    body: JSON.stringify({
                        version: targetPatchVersion,
                        title: nextTitle,
                        body: nextBody,
                        origin: "autosave",
                    }),
                },
            );
            const elapsed = performance.now() - start;
            patchStatuses.push(res.status);
            patchSamples.push(elapsed);
            const json = await res.json() as {
                status: boolean;
                data?: { version?: number };
            };
            if (res.status !== 200 || typeof json.data?.version !== "number") {
                throw new Error(
                    `PATCH /api/documents/${targetPatchDocId} failed (${res.status}): ${JSON.stringify(json)}`,
                );
            }
            targetPatchVersion = json.data.version;
        }

        // 3. GET /api/documents/tags.
        const tagsSamples: number[] = [];
        const tagsStatuses: number[] = [];
        let tagCount = 0;
        for (let i = 0; i < DOC_BENCH_ITERATIONS; i++) {
            const start = performance.now();
            const res = await fetch(`${origin}/api/documents/tags`, {
                headers: authHeaders,
            });
            const json = await res.json() as {
                data?: { items?: unknown[] };
            };
            tagsSamples.push(performance.now() - start);
            tagsStatuses.push(res.status);
            if (res.status !== 200) {
                throw new Error(`GET /api/documents/tags returned ${res.status}`);
            }
            tagCount = json.data?.items?.length ?? 0;
        }

        // 4. GET /api/documents/:id/backlinks.
        const backlinksSamples: number[] = [];
        const backlinksStatuses: number[] = [];
        let backlinkCount = 0;
        let outlinkCount = 0;
        for (let i = 0; i < DOC_BENCH_ITERATIONS; i++) {
            const start = performance.now();
            const res = await fetch(
                `${origin}/api/documents/${hubDocId}/backlinks`,
                { headers: authHeaders },
            );
            const json = await res.json() as {
                data?: { backlinks?: unknown[]; outlinks?: unknown[] };
            };
            backlinksSamples.push(performance.now() - start);
            backlinksStatuses.push(res.status);
            if (res.status !== 200) {
                throw new Error(
                    `GET /api/documents/${hubDocId}/backlinks returned ${res.status}`,
                );
            }
            backlinkCount = json.data?.backlinks?.length ?? 0;
            outlinkCount = json.data?.outlinks?.length ?? 0;
        }

        // 5. GET /api/documents/tasks/overview.
        const tasksSamples: number[] = [];
        const tasksStatuses: number[] = [];
        let taskDocumentCount = 0;
        for (let i = 0; i < DOC_BENCH_ITERATIONS; i++) {
            const start = performance.now();
            const res = await fetch(`${origin}/api/documents/tasks/overview`, {
                headers: authHeaders,
            });
            const json = await res.json() as {
                data?: { items?: unknown[] };
            };
            tasksSamples.push(performance.now() - start);
            tasksStatuses.push(res.status);
            if (res.status !== 200) {
                throw new Error(
                    `GET /api/documents/tasks/overview returned ${res.status}`,
                );
            }
            taskDocumentCount = json.data?.items?.length ?? 0;
        }

        // 7. AI blob repeat visit (before chat stream creates extra rows).
        const blobFirstStart = performance.now();
        const blobFirstRes = await fetch(
            `${origin}/api/ai/blobs/${seededBlobId}`,
            { headers: authHeaders },
        );
        const blobFirstBytes = (await blobFirstRes.arrayBuffer()).byteLength;
        const blobFirstMs = round2(performance.now() - blobFirstStart);
        const blobEtag = blobFirstRes.headers.get("etag");
        const blobCacheControl = blobFirstRes.headers.get("cache-control");

        const repeatHeaders: Record<string, string> = blobEtag
            ? { ...authHeaders, "If-None-Match": blobEtag }
            : { ...authHeaders };
        const blobRepeatStart = performance.now();
        const blobRepeatRes = await fetch(
            `${origin}/api/ai/blobs/${seededBlobId}`,
            { headers: repeatHeaders },
        );
        const blobRepeatBytes = (await blobRepeatRes.arrayBuffer()).byteLength;
        const blobRepeatMs = round2(performance.now() - blobRepeatStart);

        // 6. POST /api/ai/chat/stream with ~2 MB PNG image attachment against local mock upstream.
        const streamStatuses: number[] = [];
        const ttfbSamples: number[] = [];
        const firstTokenSamples: number[] = [];
        const totalSamples: number[] = [];
        const decoder = new TextDecoder();

        for (let i = 0; i < AI_STREAM_ITERATIONS; i++) {
            const start = performance.now();
            const body = JSON.stringify({
                    requestKey: crypto.randomUUID(), providerId,
                    modelId: "bench-vision-model",
                    message: `请简述第 ${i + 1} 次基准测试图片内容。`,
                    historyEnabled: true,
                    attachments: [{
                        id: `att_${i}_${crypto.randomUUID()}`,
                        name: "bench-image.png",
                        type: "image",
                        mimeType: "image/png",
                        data: imageDataUrl,
                        size: pngBytes.byteLength,
                    }],
                });
            const send = (headers: Record<string, string>) => fetch(`${origin}/api/ai/chat/stream`, {
                method: "POST", headers: { ...jsonHeaders, ...headers }, body,
            });
            let res = await send({});
            if (res.status === 428) {
                const { data } = await res.json();
                if (data.kind !== "ai-cost-confirmation") throw Error("Unexpected local AI challenge");
                res = await send({ "X-AI-Confirmation": data.token });
            }
            streamStatuses.push(res.status);
            if (res.status !== 200 || !res.body) {
                const errText = await res.text();
                throw new Error(
                    `POST /api/ai/chat/stream failed (${res.status}): ${errText}`,
                );
            }

            const reader = res.body.getReader();
            let ttfbMs: number | null = null;
            let firstTokenMs: number | null = null;
            let sseText = "";
            let sawDone = false;
            let sawError = false;

            while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                if (value && value.byteLength > 0) {
                    const nowMs = performance.now() - start;
                    if (ttfbMs === null) ttfbMs = nowMs;
                    sseText += decoder.decode(value, { stream: true });
                    if (
                        firstTokenMs === null &&
                        sseText.includes("event: token")
                    ) {
                        firstTokenMs = nowMs;
                    }
                    if (sseText.includes("event: done")) sawDone = true;
                    if (sseText.includes("event: error")) sawError = true;
                }
            }
            sseText += decoder.decode();
            const totalMs = performance.now() - start;
            if (sawError || !sawDone) {
                throw new Error(
                    `AI stream iteration ${i + 1} did not complete cleanly: ${sseText.slice(0, 400)}`,
                );
            }
            ttfbSamples.push(ttfbMs ?? totalMs);
            firstTokenSamples.push(firstTokenMs ?? ttfbMs ?? totalMs);
            totalSamples.push(totalMs);
        }

        return {
            seedSummary: {
                documents: DOC_COUNT,
                notebooks: NOTEBOOK_COUNT,
                webapps: WEBAPP_COUNT,
                webappGroups: WEBAPP_GROUP_COUNT,
                rawImageBytes: pngBytes.byteLength,
                imageDataUrlBytes: encoder.encode(imageDataUrl).byteLength,
                hubBacklinkSeededCount,
            },
            homeBurst8Concurrent: {
                rounds: HOME_BURST_ROUNDS,
                endpoints: [...HOME_ENDPOINTS],
                allStatus200,
                burstWallMs: computeLatencyStats(burstWallSamples),
                requestMs: computeLatencyStats(allRequestSamples),
                perEndpoint,
            },
            documentAutoSavePatch: {
                stats: computeLatencyStats(patchSamples),
                statusCodes: patchStatuses,
                finalVersion: targetPatchVersion,
            },
            documentTags: {
                stats: computeLatencyStats(tagsSamples),
                statusCodes: tagsStatuses,
                tagCount,
            },
            documentBacklinks: {
                stats: computeLatencyStats(backlinksSamples),
                statusCodes: backlinksStatuses,
                backlinkCount,
                outlinkCount,
            },
            documentTasksOverview: {
                stats: computeLatencyStats(tasksSamples),
                statusCodes: tasksStatuses,
                documentCount: taskDocumentCount,
            },
            aiChatStreamWithImage: {
                iterations: AI_STREAM_ITERATIONS,
                statusCodes: streamStatuses,
                ttfbMs: computeLatencyStats(ttfbSamples),
                firstTokenMs: computeLatencyStats(firstTokenSamples),
                totalMs: computeLatencyStats(totalSamples),
            },
            aiBlobRepeatVisit: {
                blobId: seededBlobId,
                status: blobFirstRes.status,
                bytes: blobFirstBytes,
                durationMs: blobFirstMs,
                etag: blobEtag,
                cacheControl: blobCacheControl,
                usedIfNoneMatch: Boolean(blobEtag),
                repeatStatus: blobRepeatRes.status,
                repeatBytes: blobRepeatBytes,
                repeatDurationMs: blobRepeatMs,
                dbFileBytes,
                sqliteFileBytes,
                walFileBytes,
                aiBlobRowBytes,
                aiBlobDiskBytes,
                aiMessagePartsBytes,
                rawImageBytes: pngBytes.byteLength,
            },
            staticAssetsCold,
        };
    } finally {
        if (appServer) {
            await appServer.shutdown().catch(() => {});
        }
        await mockAi.close().catch(() => {});
        await store.close().catch(() => {});
        await rm(tempDir, { recursive: true, force: true }).catch(() => {});
        if (prevNodeEnv === undefined) {
            delete process.env.NODE_ENV;
        } else {
            process.env.NODE_ENV = prevNodeEnv;
        }
    }
}
