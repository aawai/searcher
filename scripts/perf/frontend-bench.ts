import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { eq } from "drizzle-orm";
import type { Browser, BrowserContext, CDPSession, Page } from "playwright";
import { aiModels } from "../../src/db/ai-schema.ts";
import { startHttpServer } from "../../src/internal/fs/runtime.ts";
import {
    launchBrowser,
    settlePresentation,
} from "../../web/e2e/helpers/browser.ts";
import { windowFrame } from "../../web/e2e/helpers/dock.ts";
import { scopedEnv } from "../../web/e2e/helpers/fake-ai.ts";
import {
    clickIntoEditor,
    ensureSidebarOpen,
    openApps,
    openNoteRows,
    switchDocumentMode,
} from "../../web/e2e/helpers/library.ts";
import {
    apiRequest,
    loginAndVisit,
    startProductionApp,
} from "../../web/e2e/helpers/production-app.ts";

export interface InitialBundleMetric {
    jsOnlyRawBytes: number;
    jsOnlyGzipBytes: number;
    jsOnlyRequests: number;
    jsFiles: string[];
    jsCssRawBytes: number;
    jsCssGzipBytes: number;
    jsCssRequests: number;
    cssFiles: string[];
}

export interface HomeLoadSample {
    fcpMs: number | null;
    searchInputReadyMs: number;
}

export interface HomeFirstLoadMetric {
    samplesPerMode: number;
    coldVisit: HomeLoadSample;
    authenticatedVisit: HomeLoadSample;
}

export interface AiPageWasmPreloadMetric {
    route: string;
    waitMs: number;
    wasmRequested: boolean;
    wasmRequestCount: number;
    wasmTotalBytes: number;
    wasmUrls: string[];
}

export interface AiStreaming120FramesMetric {
    chunksSent: number;
    chunkIntervalMs: number;
    streamDurationMs: number;
    codeBlockAndTableUnmounts: number;
    preUnmounts: number;
    codeUnmounts: number;
    tableUnmounts: number;
    longTaskTotalMs: number;
    longTaskCount: number;
}

export interface DocumentContinuousTyping50Metric {
    keystrokes: 50;
    totalTypingMs: number;
    layoutCountDelta: number;
    layoutDurationMsDelta: number;
}

export interface DocumentSwitch10Metric {
    switches: number;
    avgSwitchMs: number;
    p95SwitchMs: number;
    samplesMs: number[];
}

export interface DocumentAutoSaveSidebarRequestsMetric {
    patchStatus: number;
    windowMs: number;
    sidebarApiRequestCount: number;
    requestUrls: string[];
}

export interface WindowDrag30FramesMetric {
    windowId: string;
    frames: number;
    movedDistancePx: number;
    avgFrameMs: number;
    p95FrameMs: number;
    layoutCountDelta: number;
    layoutDurationMsDelta: number;
}

export interface FrontendBenchResult {
    initialBundle: InitialBundleMetric;
    homeFirstLoad: HomeFirstLoadMetric;
    aiPageWasmPreload: AiPageWasmPreloadMetric;
    aiStreaming120Frames: AiStreaming120FramesMetric;
    documentContinuousTyping50: DocumentContinuousTyping50Metric;
    documentSwitch10: DocumentSwitch10Metric;
    documentAutoSaveSidebarRequests: DocumentAutoSaveSidebarRequestsMetric;
    windowDrag30Frames: WindowDrag30FramesMetric;
}

const BENCH_ENCRYPTION_KEY = "perf-bench-frontend-encryption-key";
const BENCH_DESKTOP_VIEWPORT = { width: 1440, height: 900 } as const;
const STREAM_CHUNK_COUNT = 120;
const STREAM_CHUNK_INTERVAL_MS = 16;
const STREAM_END_SENTINEL = "PERF_STREAM_COMPLETE_END";
const TYPING_TEXT_50 = "The quick brown fox jumps over the lazy dog 123456";
const HOME_LOAD_SAMPLES = 3;
const AI_WASM_WAIT_MS = 3_000;
const AUTOSAVE_WINDOW_MS = 2_500;
const DRAG_FRAMES = 30;

const STREAM_MARKDOWN_SOURCE = `# Searcher 性能基线报告

本文档由本地 SSE 流式基准服务按约 120 帧输出，用于在早期即包含围栏代码块和 GFM 表格，从而观测流式渲染期间的 DOM 卸载重建频率与主线程长任务开销。

\`\`\`typescript
export interface StreamMetrics {
    readonly chunks: number;
    readonly durationMs: number;
    readonly domUnmounts: number;
    readonly longTaskMs: number;
}

export function summarizeStream(samples: readonly number[]): {
    avgMs: number;
    p95Ms: number;
} {
    const sorted = [...samples].sort((a, b) => a - b);
    const total = sorted.reduce((sum, v) => sum + v, 0);
    const p95Index = Math.min(
        sorted.length - 1,
        Math.max(0, Math.ceil(sorted.length * 0.95) - 1),
    );
    return {
        avgMs: sorted.length ? total / sorted.length : 0,
        p95Ms: sorted[p95Index] ?? 0,
    };
}
\`\`\`

以下表格汇总各核心模块的观测维度与预期验收口径：

| 模块 | 测量指标 | 当前策略 | 预期验收 |
| :--- | :--- | :--- | :--- |
| 首屏加载 | JS / CSS 字节与请求数 | 静态依赖闭环统计 | 按预算收敛 |
| AI 附件解析 | 打开页面 3s 内 WASM 下载 | 空闲预热待移除 | 0 B |
| AI 流式渲染 | pre / code / table 卸载数 | 内联组件重建待修复 | 0 次 |
| 文档连续编辑 | 50 次敲键 Layout 增量 | 连续模式短路分页 | 0 次回流 |
| 文档切换 | 10 次切换平均 / P95 耗时 | 引擎池复用 + LRU | 命中瞬切 |
| 自动保存侧栏 | PATCH 后 2.5s GET 请求数 | 过滤本页自回声 | 接近 0 |
| 窗口拖拽 | 30 帧平均帧时间与 Layout | transform 合成预览 | 帧率稳定 |

\`\`\`sql
SELECT d.id, d.display_title, d.updated_at
FROM documents d
WHERE d.user_id = ?1 AND d.deleted_at IS NULL
ORDER BY d.is_favorite DESC, d.updated_at DESC, d.id DESC
LIMIT 50;
\`\`\`

## 后续观测摘要

- 围栏代码块在流式后续文本持续到达时必须保持稳定挂载，不得每帧销毁重建。
- GFM 表格单元格与表头节点应在流式末尾追加阶段保持 DOM 引用一致。
- 长任务统计依赖 PerformanceObserver longtask 条目，用于在优化前后对比主线程阻塞时长。
- 流式完成后应正确渲染末尾标记，确保所有缓冲帧均已提交至浏览器排版树。
- 最后一行校验标记：${STREAM_END_SENTINEL}
`;

function roundMs(value: number): number {
    return Math.round(value * 100) / 100;
}

function median(values: readonly number[]): number {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1
        ? sorted[mid]
        : (sorted[mid - 1] + sorted[mid]) / 2;
}

function average(values: readonly number[]): number {
    if (values.length === 0) return 0;
    return values.reduce((sum, v) => sum + v, 0) / values.length;
}

function percentile95(values: readonly number[]): number {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const idx = Math.min(
        sorted.length - 1,
        Math.max(0, Math.ceil(sorted.length * 0.95) - 1),
    );
    return sorted[idx];
}

function buildDocumentBody(marker: string, paragraphs = 20): string {
    const lines: string[] = [
        `# 文档基准测试 ${marker}`,
        "",
        `唯一标识：${marker}`,
        "",
    ];
    for (let i = 1; i <= paragraphs; i++) {
        lines.push(
            `## 第 ${i} 节`,
            "",
            `这是用于测量文档编辑、连续输入排版与切换延迟的基准段落 ${i}（${marker}），包含 #perf #bench 标签以及 [[关联文档-${i}]] 双向链接。`,
            "",
            `- [ ] 校验段落 ${i} 的布局稳定性和自动保存节流行为`,
            "",
        );
    }
    return lines.join("\n");
}

function extractAssetRefsFromHtml(
    html: string,
    tagPattern: RegExp,
): string[] {
    const refs = new Set<string>();
    for (const match of html.matchAll(tagPattern)) {
        const assetPath = match[1];
        if (assetPath) refs.add(assetPath.replace(/^\/+/, ""));
    }
    return [...refs];
}

function measureInitialBundle(rootDir: string): InitialBundleMetric {
    const distDir = resolve(rootDir, "web/dist");
    const indexPath = resolve(distDir, "index.html");
    if (!existsSync(indexPath)) {
        throw new Error(
            `Missing ${indexPath}. Please run 'pnpm run build' before running the frontend benchmark.`,
        );
    }
    const html = readFileSync(indexPath, "utf-8");

    const scriptJs = extractAssetRefsFromHtml(
        html,
        /<script\b[^>]*\bsrc="(\/assets\/[^"]+\.js)"/gi,
    );
    const preloadJsA = extractAssetRefsFromHtml(
        html,
        /<link\b[^>]*\brel="modulepreload"[^>]*\bhref="(\/assets\/[^"]+\.js)"/gi,
    );
    const preloadJsB = extractAssetRefsFromHtml(
        html,
        /<link\b[^>]*\bhref="(\/assets\/[^"]+\.js)"[^>]*\brel="modulepreload"/gi,
    );
    const cssA = extractAssetRefsFromHtml(
        html,
        /<link\b[^>]*\brel="stylesheet"[^>]*\bhref="(\/assets\/[^"]+\.css)"/gi,
    );
    const cssB = extractAssetRefsFromHtml(
        html,
        /<link\b[^>]*\bhref="(\/assets\/[^"]+\.css)"[^>]*\brel="stylesheet"/gi,
    );

    const jsFiles = [...new Set([...scriptJs, ...preloadJsA, ...preloadJsB])];
    const cssFiles = [...new Set([...cssA, ...cssB])];

    const measureFiles = (files: readonly string[]) => {
        let rawBytes = 0;
        let gzipBytes = 0;
        for (const relFile of files) {
            const fullPath = resolve(distDir, relFile);
            if (!existsSync(fullPath)) {
                throw new Error(
                    `Asset referenced by web/dist/index.html is missing: ${fullPath}`,
                );
            }
            const bytes = readFileSync(fullPath);
            rawBytes += bytes.byteLength;
            gzipBytes += gzipSync(bytes, { level: 9 }).byteLength;
        }
        return { rawBytes, gzipBytes };
    };

    const jsTotals = measureFiles(jsFiles);
    const allTotals = measureFiles([...jsFiles, ...cssFiles]);

    return {
        jsOnlyRawBytes: jsTotals.rawBytes,
        jsOnlyGzipBytes: jsTotals.gzipBytes,
        jsOnlyRequests: jsFiles.length,
        jsFiles,
        jsCssRawBytes: allTotals.rawBytes,
        jsCssGzipBytes: allTotals.gzipBytes,
        jsCssRequests: jsFiles.length + cssFiles.length,
        cssFiles,
    };
}

function splitIntoChunks(text: string, targetCount: number): string[] {
    const chars = Array.from(text);
    const count = Math.min(targetCount, chars.length);
    const baseSize = Math.floor(chars.length / count);
    const remainder = chars.length % count;
    const chunks: string[] = [];
    let offset = 0;
    for (let i = 0; i < count; i++) {
        const size = baseSize + (i < remainder ? 1 : 0);
        chunks.push(chars.slice(offset, offset + size).join(""));
        offset += size;
    }
    return chunks;
}

interface StreamingFakeAiServer extends AsyncDisposable {
    readonly origin: string;
    readonly modelId: string;
    readonly chunkCount: number;
    waitForLastStreamDone(): Promise<void>;
    close(): Promise<void>;
}

async function startStreamingFakeAiServer(
    markdown: string,
    targetChunkCount: number,
    intervalMs: number,
): Promise<StreamingFakeAiServer> {
    const modelId = "bench-stream-model";
    const chunks = splitIntoChunks(markdown, targetChunkCount);
    const encoder = new TextEncoder();
    let lastStreamDone = Promise.resolve();

    const frame = (value: unknown) =>
        encoder.encode(
            `data: ${
                typeof value === "string" ? value : JSON.stringify(value)
            }\n\n`,
        );

    const makeChunk = (
        delta: Record<string, unknown>,
        finish: string | null = null,
    ) => ({
        id: "chatcmpl-bench-stream",
        object: "chat.completion.chunk",
        created: 0,
        model: modelId,
        choices: [{ index: 0, delta, finish_reason: finish }],
    });

    const server = await startHttpServer(
        async (request) => {
            const url = new URL(request.url);
            if (url.pathname === "/v1/models") {
                return Response.json({
                    object: "list",
                    data: [{ id: modelId, object: "model" }],
                });
            }
            if (
                url.pathname !== "/v1/chat/completions" ||
                request.method !== "POST"
            ) {
                return new Response("not found", { status: 404 });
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

            const done = Promise.withResolvers<void>();
            lastStreamDone = done.promise;

            const stream = new ReadableStream<Uint8Array>({
                start(controller) {
                    void (async () => {
                        try {
                            for (let i = 0; i < chunks.length; i++) {
                                if (request.signal.aborted) {
                                    controller.close();
                                    return;
                                }
                                const delta = i === 0
                                    ? { role: "assistant", content: chunks[i] }
                                    : { content: chunks[i] };
                                controller.enqueue(frame(makeChunk(delta)));
                                if (i < chunks.length - 1 && intervalMs > 0) {
                                    await new Promise<void>((resolveDelay) => {
                                        const timer = setTimeout(
                                            resolveDelay,
                                            intervalMs,
                                        );
                                        request.signal.addEventListener(
                                            "abort",
                                            () => {
                                                clearTimeout(timer);
                                                resolveDelay();
                                            },
                                            { once: true },
                                        );
                                    });
                                }
                            }
                            if (!request.signal.aborted) {
                                controller.enqueue(
                                    frame(makeChunk({}, "stop")),
                                );
                                controller.enqueue(frame("[DONE]"));
                            }
                            controller.close();
                        } catch {
                            // Client disconnected early.
                        } finally {
                            done.resolve();
                        }
                    })();
                },
            });

            return new Response(stream, {
                headers: { "content-type": "text/event-stream" },
            });
        },
        { hostname: "127.0.0.1", port: 0 },
    );

    const close = () => server.shutdown();
    return {
        origin: `http://127.0.0.1:${server.port}`,
        modelId,
        chunkCount: chunks.length,
        waitForLastStreamDone: () => lastStreamDone,
        close,
        [Symbol.asyncDispose]: close,
    };
}

interface LayoutMetrics {
    layoutCount: number;
    layoutDurationSec: number;
}

async function readLayoutMetrics(cdp: CDPSession): Promise<LayoutMetrics> {
    const { metrics } = await cdp.send("Performance.getMetrics");
    let layoutCount = 0;
    let layoutDurationSec = 0;
    for (const metric of metrics) {
        if (metric.name === "LayoutCount") layoutCount = metric.value;
        else if (metric.name === "LayoutDuration") {
            layoutDurationSec = metric.value;
        }
    }
    return { layoutCount, layoutDurationSec };
}

async function withIsolatedContext<T>(
    browser: Browser,
    options: {
        storageState?: Parameters<Browser["newContext"]>[0] extends
            { storageState?: infer S } | undefined ? S : never;
        disableCache?: boolean;
    },
    fn: (page: Page, context: BrowserContext) => Promise<T>,
): Promise<T> {
    const context = await browser.newContext({
        viewport: BENCH_DESKTOP_VIEWPORT,
        serviceWorkers: "block",
        ...(options.storageState ? { storageState: options.storageState } : {}),
    });
    let cdp: CDPSession | null = null;
    try {
        const page = await context.newPage();
        page.setDefaultTimeout(20_000);
        if (options.disableCache) {
            cdp = await context.newCDPSession(page);
            await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
        }
        return await fn(page, context);
    } finally {
        if (cdp) await cdp.detach().catch(() => {});
        await context.close();
    }
}

async function measureSingleHomeLoad(
    browser: Browser,
    origin: string,
    storageState?: Parameters<Browser["newContext"]>[0] extends
        { storageState?: infer S } | undefined ? S : never,
): Promise<HomeLoadSample> {
    return await withIsolatedContext(
        browser,
        { storageState, disableCache: true },
        async (page) => {
            await page.addInitScript(() => {
                const state = {
                    fcpMs: null as number | null,
                    searchReadyMs: null as number | null,
                };
                (globalThis as Record<string, unknown>).__perfHome = state;

                try {
                    const po = new PerformanceObserver((list) => {
                        for (const entry of list.getEntries()) {
                            if (
                                entry.name === "first-contentful-paint" &&
                                state.fcpMs === null
                            ) {
                                state.fcpMs = entry.startTime;
                            }
                        }
                    });
                    po.observe({ type: "paint", buffered: true });
                } catch {
                    // Paint timing unsupported.
                }

                const checkSearchReady = () => {
                    if (state.searchReadyMs !== null) return;
                    const input = document.querySelector<HTMLInputElement>(
                        "#search-query",
                    );
                    if (input && !input.disabled) {
                        const rect = input.getBoundingClientRect();
                        const style = getComputedStyle(input);
                        if (
                            rect.width > 0 &&
                            rect.height > 0 &&
                            style.visibility !== "hidden" &&
                            style.display !== "none"
                        ) {
                            state.searchReadyMs = performance.now();
                            return;
                        }
                    }
                    requestAnimationFrame(checkSearchReady);
                };
                requestAnimationFrame(checkSearchReady);
            });

            await page.goto(`${origin}/`, { waitUntil: "domcontentloaded" });
            await page.waitForFunction(() => {
                const state = (globalThis as Record<string, unknown>)
                    .__perfHome as {
                        fcpMs: number | null;
                        searchReadyMs: number | null;
                    } | undefined;
                return state?.searchReadyMs !== null &&
                    state?.searchReadyMs !== undefined;
            });
            // Allow paint entry to land if FCP fired slightly after search input became ready.
            await page.waitForFunction(
                () => {
                    const paint = performance.getEntriesByName(
                        "first-contentful-paint",
                    );
                    const state = (globalThis as Record<string, unknown>)
                        .__perfHome as { fcpMs: number | null } | undefined;
                    return paint.length > 0 || state?.fcpMs !== null;
                },
                undefined,
                { timeout: 5_000 },
            ).catch(() => {});

            const sample = await page.evaluate(() => {
                const state = (globalThis as Record<string, unknown>)
                    .__perfHome as {
                        fcpMs: number | null;
                        searchReadyMs: number | null;
                    };
                const directFcp = performance.getEntriesByName(
                    "first-contentful-paint",
                )[0]?.startTime ?? null;
                return {
                    fcpMs: state.fcpMs ?? directFcp,
                    searchInputReadyMs: state.searchReadyMs ?? 0,
                };
            });

            return {
                fcpMs: sample.fcpMs === null ? null : roundMs(sample.fcpMs),
                searchInputReadyMs: roundMs(sample.searchInputReadyMs),
            };
        },
    );
}

async function measureHomeFirstLoad(
    browser: Browser,
    origin: string,
    storageState: Parameters<Browser["newContext"]>[0] extends
        { storageState?: infer S } | undefined ? S : never,
): Promise<HomeFirstLoadMetric> {
    const collect = async (
        state?: typeof storageState,
    ): Promise<HomeLoadSample> => {
        const fcpSamples: number[] = [];
        const readySamples: number[] = [];
        for (let i = 0; i < HOME_LOAD_SAMPLES; i++) {
            const sample = await measureSingleHomeLoad(browser, origin, state);
            if (sample.fcpMs !== null) fcpSamples.push(sample.fcpMs);
            readySamples.push(sample.searchInputReadyMs);
        }
        return {
            fcpMs: fcpSamples.length > 0 ? roundMs(median(fcpSamples)) : null,
            searchInputReadyMs: roundMs(median(readySamples)),
        };
    };

    const coldVisit = await collect();
    const authenticatedVisit = await collect(storageState);
    return {
        samplesPerMode: HOME_LOAD_SAMPLES,
        coldVisit,
        authenticatedVisit,
    };
}

async function measureAiPageWasmPreload(
    browser: Browser,
    origin: string,
    storageState: Parameters<Browser["newContext"]>[0] extends
        { storageState?: infer S } | undefined ? S : never,
): Promise<AiPageWasmPreloadMetric> {
    return await withIsolatedContext(
        browser,
        { storageState, disableCache: true },
        async (page) => {
            const wasmUrlSet = new Set<string>();
            let wasmRequestCount = 0;
            let wasmTotalBytes = 0;
            const pendingResponses: Promise<void>[] = [];

            const isWasmUrl = (rawUrl: string): boolean => {
                try {
                    return new URL(rawUrl).pathname.toLowerCase().endsWith(
                        ".wasm",
                    );
                } catch {
                    return rawUrl.toLowerCase().includes(".wasm");
                }
            };

            page.on("request", (req) => {
                if (!isWasmUrl(req.url())) return;
                wasmRequestCount++;
                try {
                    wasmUrlSet.add(new URL(req.url()).pathname);
                } catch {
                    wasmUrlSet.add(req.url());
                }
            });
            page.on("response", (res) => {
                if (!isWasmUrl(res.url())) return;
                const task = (async () => {
                    try {
                        const body = await res.body();
                        wasmTotalBytes += body.byteLength;
                    } catch {
                        const headerLen = Number(
                            res.headers()["content-length"] ?? "0",
                        );
                        if (Number.isFinite(headerLen) && headerLen > 0) {
                            wasmTotalBytes += headerLen;
                        }
                    }
                })();
                pendingResponses.push(task);
            });

            // Searcher's AI workspace route is `/ask`.
            await page.goto(`${origin}/ask`, { waitUntil: "domcontentloaded" });
            await page.locator(".ask-composer__textarea").waitFor({
                state: "visible",
            });
            await page.waitForTimeout(AI_WASM_WAIT_MS);
            await Promise.allSettled(pendingResponses);

            const wasmUrls = [...wasmUrlSet];
            return {
                route: "/ask",
                waitMs: AI_WASM_WAIT_MS,
                wasmRequested: wasmRequestCount > 0,
                wasmRequestCount,
                wasmTotalBytes,
                wasmUrls,
            };
        },
    );
}

async function measureAiStreaming120Frames(
    browser: Browser,
    origin: string,
    storageState: Parameters<Browser["newContext"]>[0] extends
        { storageState?: infer S } | undefined ? S : never,
    fakeAi: StreamingFakeAiServer,
): Promise<AiStreaming120FramesMetric> {
    return await withIsolatedContext(
        browser,
        { storageState, disableCache: false },
        async (page) => {
            await page.goto(`${origin}/ask`, { waitUntil: "domcontentloaded" });
            const composer = page.locator(".ask-composer__textarea");
            await composer.waitFor({ state: "visible" });
            await page.locator('[data-ask-action="model"]').waitFor({
                state: "visible",
            });

            // Inject MutationObserver on `.ask-thread` (already mounted before the first message)
            // and PerformanceObserver for `longtask` entries before submitting.
            await page.evaluate(() => {
                const counts = {
                    preUnmounts: 0,
                    codeUnmounts: 0,
                    tableUnmounts: 0,
                    longTaskTotalMs: 0,
                    longTaskCount: 0,
                };
                const threadRoot = document.querySelector(".ask-thread") ??
                    document.body;

                const countRemoved = (node: Node) => {
                    if (node.nodeType !== Node.ELEMENT_NODE) return;
                    const el = node as Element;
                    const tag = el.tagName;
                    if (tag === "PRE") counts.preUnmounts++;
                    else if (tag === "CODE") counts.codeUnmounts++;
                    else if (tag === "TABLE") counts.tableUnmounts++;

                    counts.preUnmounts += el.querySelectorAll("pre").length;
                    counts.codeUnmounts += el.querySelectorAll("code").length;
                    counts.tableUnmounts += el.querySelectorAll("table").length;
                };

                const mo = new MutationObserver((records) => {
                    for (const record of records) {
                        const targetEl = record.target.nodeType ===
                                Node.ELEMENT_NODE
                            ? record.target as Element
                            : record.target.parentElement;
                        const insideAssistant = Boolean(
                            targetEl?.closest(".ask-assistant-msg-container"),
                        );
                        for (const removed of record.removedNodes) {
                            if (removed.nodeType !== Node.ELEMENT_NODE) {
                                continue;
                            }
                            const el = removed as Element;
                            if (
                                insideAssistant ||
                                el.matches(".ask-assistant-msg-container") ||
                                el.querySelector(".ask-assistant-msg-container")
                            ) {
                                countRemoved(el);
                            }
                        }
                    }
                });
                mo.observe(threadRoot, { childList: true, subtree: true });

                let po: PerformanceObserver | null = null;
                try {
                    po = new PerformanceObserver((list) => {
                        for (const entry of list.getEntries()) {
                            counts.longTaskCount++;
                            counts.longTaskTotalMs += entry.duration;
                        }
                    });
                    po.observe({ type: "longtask", buffered: false });
                } catch {
                    po = null;
                }

                (globalThis as Record<string, unknown>).__perfStream = {
                    counts,
                    mo,
                    po,
                };
            });

            await composer.fill("请输出包含代码块与表格的性能基准测试报告。");
            const startMs = performance.now();
            await page.locator('[data-ask-action="send"]').click();

            await page.waitForFunction(
                (sentinel) => {
                    const assistantText = Array.from(
                        document.querySelectorAll(
                            ".ask-assistant-msg-container",
                        ),
                    ).map((el) => el.textContent ?? "").join("\n");
                    const stopVisible = Boolean(
                        document.querySelector('[data-ask-action="stop"]'),
                    );
                    return assistantText.includes(sentinel) && !stopVisible;
                },
                STREAM_END_SENTINEL,
                { timeout: 30_000 },
            );
            await fakeAi.waitForLastStreamDone();
            const streamDurationMs = performance.now() - startMs;

            // Flush final observers and animation frame commits.
            await page.waitForTimeout(150);

            const stats = await page.evaluate(() => {
                const holder = (globalThis as Record<string, unknown>)
                    .__perfStream as {
                        counts: {
                            preUnmounts: number;
                            codeUnmounts: number;
                            tableUnmounts: number;
                            longTaskTotalMs: number;
                            longTaskCount: number;
                        };
                        mo: MutationObserver;
                        po: PerformanceObserver | null;
                    };
                const pendingLongTasks = holder.po?.takeRecords() ?? [];
                for (const entry of pendingLongTasks) {
                    holder.counts.longTaskCount++;
                    holder.counts.longTaskTotalMs += entry.duration;
                }
                holder.mo.disconnect();
                holder.po?.disconnect();
                return { ...holder.counts };
            });

            return {
                chunksSent: fakeAi.chunkCount,
                chunkIntervalMs: STREAM_CHUNK_INTERVAL_MS,
                streamDurationMs: roundMs(streamDurationMs),
                codeBlockAndTableUnmounts: stats.preUnmounts +
                    stats.codeUnmounts + stats.tableUnmounts,
                preUnmounts: stats.preUnmounts,
                codeUnmounts: stats.codeUnmounts,
                tableUnmounts: stats.tableUnmounts,
                longTaskTotalMs: roundMs(stats.longTaskTotalMs),
                longTaskCount: stats.longTaskCount,
            };
        },
    );
}

interface SeededBenchDoc {
    id: string;
    title: string;
    marker: string;
}

async function measureDocumentsBenchmarks(
    browser: Browser,
    origin: string,
    storageState: Parameters<Browser["newContext"]>[0] extends
        { storageState?: infer S } | undefined ? S : never,
): Promise<{
    documentContinuousTyping50: DocumentContinuousTyping50Metric;
    documentSwitch10: DocumentSwitch10Metric;
    documentAutoSaveSidebarRequests: DocumentAutoSaveSidebarRequestsMetric;
}> {
    return await withIsolatedContext(
        browser,
        { storageState, disableCache: false },
        async (page, context) => {
            await page.goto(`${origin}/`, { waitUntil: "domcontentloaded" });
            await page.locator("#search-query").waitFor({ state: "visible" });

            const docs: SeededBenchDoc[] = [];
            for (const label of ["Alpha", "Beta", "Gamma"]) {
                const marker = `PERF_DOC_MARKER_${label.toUpperCase()}`;
                const title = `Perf Bench Doc ${label}`;
                const created = await apiRequest<{ id: string }>(
                    page,
                    "/api/documents",
                    "POST",
                    {
                        title,
                        body: buildDocumentBody(marker, 20),
                    },
                );
                docs.push({ id: created.id, title, marker });
            }

            const panel = await openNoteRows(page);
            const firstDoc = docs[0];
            await panel.locator(`[data-document-id="${firstDoc.id}"] h4 button`)
                .click();

            const liveEditor = page.locator(
                ".document-editor-container .ProseMirror",
            );
            await liveEditor.waitFor({ state: "visible" });
            await page.waitForFunction(
                (marker) =>
                    document.querySelector(
                        ".document-editor-container .ProseMirror",
                    )?.textContent?.includes(marker) === true,
                firstDoc.marker,
            );

            // 5. documentContinuousTyping50
            await switchDocumentMode(page, "continuous");
            await clickIntoEditor(liveEditor);
            await liveEditor.press("Control+End");
            await settlePresentation(page);

            const cdp = await context.newCDPSession(page);
            let typingMetric: DocumentContinuousTyping50Metric;
            try {
                await cdp.send("Performance.enable");
                const before = await readLayoutMetrics(cdp);
                const typingStart = performance.now();
                await page.keyboard.type(TYPING_TEXT_50, { delay: 10 });
                await page.evaluate(async () => {
                    for (let i = 0; i < 2; i++) {
                        await new Promise<void>((resolveRaf) =>
                            requestAnimationFrame(() => resolveRaf())
                        );
                    }
                });
                const totalTypingMs = performance.now() - typingStart;
                const after = await readLayoutMetrics(cdp);
                typingMetric = {
                    keystrokes: 50,
                    totalTypingMs: roundMs(totalTypingMs),
                    layoutCountDelta: after.layoutCount - before.layoutCount,
                    layoutDurationMsDelta: roundMs(
                        (after.layoutDurationSec - before.layoutDurationSec) *
                            1000,
                    ),
                };
            } finally {
                await cdp.detach().catch(() => {});
            }

            // Wait for any autosave triggered by typing to settle before measuring switch / autosave.
            await page.locator('.document-save-status[data-status="saved"]')
                .waitFor({ timeout: 15_000 }).catch(() => {});

            // 6. documentSwitch10
            await ensureSidebarOpen(page);
            const switchOrder = [1, 0, 2, 1, 0, 2, 1, 0, 2, 1];
            const samplesMs: number[] = [];
            for (const docIdx of switchOrder) {
                const target = docs[docIdx];
                const rowButton = panel.locator(
                    `[data-document-id="${target.id}"] h4 button`,
                );
                await rowButton.waitFor({ state: "visible" });
                const startMs = performance.now();
                await rowButton.click();
                await page.waitForFunction(
                    (marker) =>
                        document.querySelector(
                            ".document-editor-container .ProseMirror",
                        )?.textContent?.includes(marker) === true,
                    target.marker,
                    { timeout: 15_000 },
                );
                samplesMs.push(roundMs(performance.now() - startMs));
            }

            const documentSwitch10: DocumentSwitch10Metric = {
                switches: samplesMs.length,
                avgSwitchMs: roundMs(average(samplesMs)),
                p95SwitchMs: roundMs(percentile95(samplesMs)),
                samplesMs,
            };

            // 7. documentAutoSaveSidebarRequests (on currently active doc: docs[1])
            const activeDoc = docs[switchOrder[switchOrder.length - 1]];
            await ensureSidebarOpen(page);
            await page.waitForTimeout(600);

            const requestUrls: string[] = [];
            let counting = false;
            const onRequest = (req: import("playwright").Request) => {
                if (!counting || req.method() !== "GET") return;
                const url = new URL(req.url());
                if (
                    (url.pathname === "/api/documents" ||
                        url.pathname.startsWith("/api/documents/")) &&
                    url.pathname !== "/api/documents/events"
                ) {
                    requestUrls.push(url.pathname + url.search);
                }
            };
            page.on("request", onRequest);

            let patchStatus = 0;
            try {
                await clickIntoEditor(liveEditor);
                await liveEditor.press("Control+End");
                const patchPromise = page.waitForResponse(
                    (res) =>
                        res.request().method() === "PATCH" &&
                        new URL(res.url()).pathname ===
                            `/api/documents/${activeDoc.id}`,
                    { timeout: 15_000 },
                );
                await page.keyboard.type(" AUTOSAVE_PROBE");
                const patchRes = await patchPromise;
                patchStatus = patchRes.status();
                counting = true;
                await page.waitForTimeout(AUTOSAVE_WINDOW_MS);
            } finally {
                counting = false;
                page.off("request", onRequest);
            }

            return {
                documentContinuousTyping50: typingMetric,
                documentSwitch10,
                documentAutoSaveSidebarRequests: {
                    patchStatus,
                    windowMs: AUTOSAVE_WINDOW_MS,
                    sidebarApiRequestCount: requestUrls.length,
                    requestUrls,
                },
            };
        },
    );
}

async function measureWindowDrag30Frames(
    browser: Browser,
    origin: string,
    storageState: Parameters<Browser["newContext"]>[0] extends
        { storageState?: infer S } | undefined ? S : never,
): Promise<WindowDrag30FramesMetric> {
    return await withIsolatedContext(
        browser,
        { storageState, disableCache: false },
        async (page, context) => {
            await page.goto(`${origin}/`, { waitUntil: "domcontentloaded" });
            await page.locator("#search-query").waitFor({ state: "visible" });

            await openApps(page);
            const frame = windowFrame(page, "apps");
            await frame.waitFor({ state: "visible" });
            const title = frame.locator(".window-frame__title");
            await title.waitFor({ state: "visible" });
            await settlePresentation(page);

            const beforeBox = await frame.boundingBox();
            const titleBox = await title.boundingBox();
            if (!beforeBox || !titleBox) {
                throw new Error(
                    "Unable to measure bounding box for apps window drag benchmark.",
                );
            }

            const startX = titleBox.x + Math.min(80, titleBox.width / 2);
            const startY = titleBox.y + titleBox.height / 2;

            const cdp = await context.newCDPSession(page);
            const frameTimesMs: number[] = [];
            let layoutCountDelta = 0;
            let layoutDurationMsDelta = 0;
            try {
                await cdp.send("Performance.enable");
                const before = await readLayoutMetrics(cdp);

                await page.mouse.move(startX, startY);
                await page.mouse.down();

                for (let step = 1; step <= DRAG_FRAMES; step++) {
                    const targetX = startX + step * 4;
                    const targetY = startY + step * 2;
                    const t0 = performance.now();
                    await page.mouse.move(targetX, targetY);
                    await page.evaluate(() =>
                        new Promise<void>((resolveRaf) =>
                            requestAnimationFrame(() => resolveRaf())
                        )
                    );
                    frameTimesMs.push(performance.now() - t0);
                }

                await page.mouse.up();
                await page.evaluate(() =>
                    new Promise<void>((resolveRaf) =>
                        requestAnimationFrame(() => resolveRaf())
                    )
                );

                const after = await readLayoutMetrics(cdp);
                layoutCountDelta = after.layoutCount - before.layoutCount;
                layoutDurationMsDelta = roundMs(
                    (after.layoutDurationSec - before.layoutDurationSec) * 1000,
                );
            } finally {
                await cdp.detach().catch(() => {});
            }

            const afterBox = await frame.boundingBox();
            if (!afterBox) {
                throw new Error(
                    "Unable to measure bounding box after apps window drag.",
                );
            }
            const movedDistancePx = roundMs(
                Math.hypot(afterBox.x - beforeBox.x, afterBox.y - beforeBox.y),
            );
            if (movedDistancePx === 0) {
                throw new Error(
                    "Apps window did not move during drag benchmark.",
                );
            }

            return {
                windowId: "apps",
                frames: DRAG_FRAMES,
                movedDistancePx,
                avgFrameMs: roundMs(average(frameTimesMs)),
                p95FrameMs: roundMs(percentile95(frameTimesMs)),
                layoutCountDelta,
                layoutDurationMsDelta,
            };
        },
    );
}

/** Runs all Phase 0 frontend Playwright performance benchmarks against the built app. */
export async function runFrontendBench(): Promise<FrontendBenchResult> {
    const initialBundle = measureInitialBundle(process.cwd());

    using _nodeEnv = scopedEnv("NODE_ENV", "test");
    using _encryptionKey = scopedEnv("ENCRYPTION_KEY", BENCH_ENCRYPTION_KEY, {
        keepExisting: true,
    });
    const fakeAi = await startStreamingFakeAiServer(
        STREAM_MARKDOWN_SOURCE,
        STREAM_CHUNK_COUNT,
        STREAM_CHUNK_INTERVAL_MS,
    );
    const app = await startProductionApp({
        tempPrefix: "searcher_frontend_bench_",
    });
    const browser = await launchBrowser();

    try {
        const user = await app.seedAskFixtureUser({
            username: "perf_frontend_bench",
            password: "Perf-bench-password-123!",
            displayName: "Perf Bench User",
        });

        // Disable placeholder seeded models so the local streaming provider is active by default.
        await app.store.run((db) =>
            db.update(aiModels).set({ enabled: false }).where(
                eq(aiModels.providerId, user.providerId),
            ).run()
        );

        // Log in once to capture realistic authenticated storageState (cookies + first-frame localStorage).
        const authContext = await browser.newContext({
            viewport: BENCH_DESKTOP_VIEWPORT,
        });
        let storageState: Parameters<Browser["newContext"]>[0] extends
            { storageState?: infer S } | undefined ? S : never;
        try {
            const authPage = await authContext.newPage();
            authPage.setDefaultTimeout(20_000);
            await loginAndVisit(authPage, app.origin, "/", user);
            const providerRes = await authContext.request.post(
                `${app.origin}/api/ai/providers`,
                {
                    headers: { Origin: app.origin },
                    data: {
                        name: "Perf Streaming Provider",
                        baseUrl: `${fakeAi.origin}/v1`,
                        apiKey: "sk-perf-bench",
                        scope: "user",
                    },
                },
            );
            if (!providerRes.ok()) {
                throw new Error(
                    `Failed to register streaming fake AI provider: ${providerRes.status()} ${await providerRes
                        .text()}`,
                );
            }
            storageState = await authContext.storageState();
        } finally {
            await authContext.close();
        }

        const homeFirstLoad = await measureHomeFirstLoad(
            browser,
            app.origin,
            storageState,
        );
        const aiPageWasmPreload = await measureAiPageWasmPreload(
            browser,
            app.origin,
            storageState,
        );
        const aiStreaming120Frames = await measureAiStreaming120Frames(
            browser,
            app.origin,
            storageState,
            fakeAi,
        );
        const docsResults = await measureDocumentsBenchmarks(
            browser,
            app.origin,
            storageState,
        );
        const windowDrag30Frames = await measureWindowDrag30Frames(
            browser,
            app.origin,
            storageState,
        );

        return {
            initialBundle,
            homeFirstLoad,
            aiPageWasmPreload,
            aiStreaming120Frames,
            ...docsResults,
            windowDrag30Frames,
        };
    } finally {
        await browser.close().catch(() => {});
        await app.close().catch(() => {});
        await fakeAi.close().catch(() => {});
    }
}

if (import.meta.main) {
    const result = await runFrontendBench();
    console.log(JSON.stringify(result, null, 2));
}
