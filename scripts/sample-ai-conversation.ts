// node --import ./scripts/node-aliases.ts scripts/sample-ai-conversation.ts [small|medium|plan] [repetitions]
import { cpus, release, totalmem } from "node:os";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { startHttpServer } from "../src/internal/fs/runtime.ts";
import { encryptApiKey } from "../src/features/ai/crypto.ts";
import { launchBrowser } from "../web/e2e/helpers/browser.ts";
import { scopedEnv } from "../web/e2e/helpers/fake-ai.ts";
import {
    authenticateContext,
    seedAiSessionUser,
    startProductionApp,
} from "../web/e2e/helpers/production-app.ts";

const scale = process.argv[2] ?? "small";
const repeats = Number(process.argv[3] ?? 1);
if (
    !["small", "medium", "plan"].includes(scale) ||
    !Number.isSafeInteger(repeats) ||
    repeats < 1
)
    throw Error("用法：small | medium | plan，重复次数为正整数");
const turns = scale === "small" ? 40 : scale === "medium" ? 80 : 500;
const branches = turns / 5;
const viewport = { width: 1440, height: 960 };
const model = "mock-model-standard";
const keys = "sampletyping";
const chunkMs = 40;
const memoryIntervalMs = 100;
const failures: { run: number; stage: string; error: string }[] = [];
const samples: Record<string, number[]> = {};
function stats(raw: number[]) {
    const sorted = raw.toSorted((a, b) => a - b);
    const at = (p: number) => sorted[Math.ceil(p * raw.length) - 1] ?? null;
    return { raw, p50: at(0.5), p95: at(0.95) };
}

async function sample(run: number) {
    let stage = "setup";
    const fail = (error: unknown, at = stage) =>
        failures.push({ run, stage: at, error: String(error) });
    const record = (name: string, value: number) =>
        (samples[name] ??= []).push(value);
    let finish = false,
        chunks = 0;
    const resume = Promise.withResolvers<void>();
    const server = await startHttpServer(
        async (req) => {
            if (new URL(req.url).pathname !== "/v1/chat/completions")
                return new Response(null, { status: 404 });
            const body = (await req.json()) as { stream: boolean };
            if (!body.stream)
                return Response.json({
                    choices: [
                        { message: { role: "assistant", content: "长对话" } },
                    ],
                });
            const encoder = new TextEncoder();
            return new Response(
                new ReadableStream({
                    async pull(controller) {
                        if (chunks === 1) await resume.promise;
                        await delay(chunkMs);
                        const content = finish
                            ? "采样结束"
                            : `采样片段${++chunks} `;
                        const frame = {
                            id: "sample",
                            object: "chat.completion.chunk",
                            model,
                            choices: [
                                {
                                    index: 0,
                                    delta: { role: "assistant", content },
                                    finish_reason: finish ? "stop" : null,
                                },
                            ],
                        };
                        controller.enqueue(
                            encoder.encode(
                                `data: ${JSON.stringify(frame)}\n\n`,
                            ),
                        );
                        if (finish) {
                            controller.enqueue(
                                encoder.encode("data: [DONE]\n\n"),
                            );
                            controller.close();
                        }
                    },
                }),
                { headers: { "Content-Type": "text/event-stream" } },
            );
        },
        { hostname: "127.0.0.1", port: 0 },
    );
    const memory: { ms: number; rssBytes: number; heapBytes: number }[] = [];
    const result = {
        run,
        browser: "",
        memory,
        selection: [] as string[],
        originalTextNodeConnected: null as boolean | null,
        chunks: 0,
        badges: 0,
        inputChunks: [] as number[],
    };
    try {
        await using app = await startProductionApp();
        const user = await seedAiSessionUser(app, "long_dialogue", {
            plainAppearance: true,
        });
        const cipher = await encryptApiKey("sk-sample");
        await app.store.nativeTransaction((db) => {
            db.prepare(
                "UPDATE ai_providers SET base_url=?,encrypted_api_key=? WHERE id=?",
            ).run(
                `http://127.0.0.1:${server.port}/v1`,
                cipher,
                user.providerId,
            );
            db.prepare("DELETE FROM ai_messages WHERE conversation_id=?").run(
                user.conversationId,
            );
            const insert = db.prepare(
                `INSERT INTO ai_messages(id,conversation_id,parent_message_id,role,content,provider_id,model_id,created_at) VALUES(?,?,?,?,?,?,?,?)`,
            );
            let time = 1700000000000;
            for (let i = 1; i <= turns; i++) {
                const add = (
                    id: string,
                    parent: string | null,
                    role: string,
                    text: string,
                ) =>
                    insert.run(
                        id,
                        user.conversationId,
                        parent,
                        role,
                        text,
                        user.providerId,
                        model,
                        time++,
                    );
                add(
                    `u${i}`,
                    i === 1 ? null : `a${i - 1}`,
                    "user",
                    `轮次${i}：如何整理第${i}组观察记录？`,
                );
                add(
                    `a${i}`,
                    `u${i}`,
                    "assistant",
                    `SelectionAnchor${i} 先保留原始记录，再按日期归类。\n\n- 记录来源与时间\n- 核对第${i}组样本的差异\n- 汇总结果并标注不确定性`,
                );
                if (i % 5 === 0)
                    add(
                        `b${i}`,
                        `u${i}`,
                        "assistant",
                        `备选答案${i}：先按来源分组。`,
                    );
            }
            db.prepare(
                "UPDATE ai_conversations SET active_leaf_message_id=? WHERE id=?",
            ).run(`a${turns}`, user.conversationId);
        });
        await using browser = await launchBrowser({
            args: [
                "--no-sandbox",
                "--disable-background-networking",
                "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
            ],
        });
        result.browser = browser.version();
        const context = await browser.newContext({ viewport });
        await context.route("**/*", (route) =>
            new URL(route.request().url()).origin === app.origin
                ? route.continue()
                : route.abort(),
        );
        await authenticateContext(context, app, user);
        const page = await context.newPage();
        page.setDefaultTimeout(5000);
        page.on("pageerror", (error) => fail(error, "pageerror"));
        let challenges = 0;
        let confirmedAt: number | undefined;
        page.on("request", (request) => {
            if (new URL(request.url()).pathname !== "/api/ai/chat/stream" || !request.headers()["x-ai-confirmation"]) return;
            if (confirmedAt !== undefined) fail("重复派发", "http");
            confirmedAt = performance.now();
        });
        page.on("response", (res) => {
            if (res.status() === 428 && new URL(res.url()).pathname === "/api/ai/chat/stream" && ++challenges === 1) return;
            if (res.status() >= 400)
                fail(`${res.status()} ${new URL(res.url()).pathname}`, "http");
        });
        const browserSession = await browser.newBrowserCDPSession();
        const session = await context.newCDPSession(page);
        const start = performance.now();
        async function measure() {
            const { processInfo } = await browserSession.send(
                "SystemInfo.getProcessInfo",
            );
            const rss = await Promise.all(
                processInfo.map(async ({ id }) => {
                    const status = await readFile(`/proc/${id}/status`, "utf8");
                    const kb = status.match(/^VmRSS:\s+(\d+)/m)?.[1];
                    if (!kb) throw Error(`VmRSS missing: ${id}`);
                    return Number(kb) * 1024;
                }),
            );
            const heap = await session.send("Runtime.getHeapUsage");
            return {
                ms: performance.now() - start,
                rssBytes: rss.reduce((a, b) => a + b, 0),
                heapBytes: heap.usedSize,
            };
        }
        let sampling = true;
        const monitor = (async () => {
            while (sampling) {
                try {
                    memory.push(await measure());
                } catch (error) {
                    fail(error, "memory");
                }
                await delay(memoryIntervalMs);
            }
        })();
        const composer = page.locator(".ask-composer__textarea");
        const frames = () =>
            page.evaluate(() => {
                const { promise, resolve } = Promise.withResolvers<void>();
                requestAnimationFrame(() =>
                    requestAnimationFrame(() => resolve()),
                );
                return promise;
            });
        try {
            stage = "firstInteractive";
            const nav = performance.now();
            await page.goto(`${app.origin}/ask/${user.conversationId}`, {
                waitUntil: "commit",
            });
            await page.locator(`[data-message-id=a${turns}]`).waitFor();
            await composer.click();
            await page.keyboard.press("x");
            if ((await composer.inputValue()) !== "x")
                throw Error("首键未显示");
            await frames();
            record("firstInteractiveMs", performance.now() - nav);
            await page.keyboard.press("Backspace");
            const rail = page.locator(".ask-map-rail");
            for (const [name, n] of [
                ["jump", 2],
                ["return", turns],
            ] as const) {
                stage = name;
                try {
                    await rail.hover();
                    const item = page.locator(
                        `.ask-map-item[data-turn-id=u${n}]`,
                    );
                    await item.waitFor();
                    result.badges = await page
                        .locator(".ask-map-item__badge")
                        .count();
                    if (result.badges !== branches)
                        fail(`分支标记 ${result.badges}/${branches}`);
                    await item.scrollIntoViewIfNeeded();
                    const before = performance.now();
                    await item.click();
                    await page.waitForFunction((id) => {
                        const el = document.querySelector(
                            `[data-message-id=${id}].is-search-target`,
                        );
                        if (!el) return false;
                        const box = el.getBoundingClientRect();
                        return (
                            document
                                .elementFromPoint(
                                    box.x + box.width / 2,
                                    box.y + box.height / 2,
                                )
                                ?.closest("[data-message-id]") === el
                        );
                    }, `u${n}`);
                    record(`${name}Ms`, performance.now() - before);
                } catch (error) {
                    fail(error);
                }
                await page.keyboard.press("Escape");
                await page.mouse.move(10, 10);
            }
            stage = "stream";
            await composer.fill("请继续整理观察记录");
            await composer.press("Enter");
            await page.locator('[data-ask-action="approve-cost"]').click();
            if (challenges !== 1) throw Error("首发未经过唯一的费用确认");
            const output = page
                .locator("[data-message-id]")
                .filter({ hasText: "采样片段1" })
                .last();
            await output.waitFor();
            if (confirmedAt === undefined) throw Error("未观察到确认后的实际请求");
            record("firstChunkMs", performance.now() - confirmedAt);
            stage = "selection";
            try {
                const text = output.locator("p").first();
                await text.dblclick({ position: { x: 7, y: 8 } });
                result.selection.push(
                    await page.evaluate(
                        () => window.getSelection()?.toString() ?? "",
                    ),
                );
                if (!result.selection[0].trim())
                    throw Error("首个片段未建立选区");
                const anchor = await page.evaluateHandle(
                    () => window.getSelection()?.anchorNode,
                );
                resume.resolve();
                await output.filter({ hasText: "采样片段6" }).waitFor();
                result.selection.push(
                    await page.evaluate(
                        () => window.getSelection()?.toString() ?? "",
                    ),
                );
                result.originalTextNodeConnected = await anchor.evaluate(
                    (node) => node?.isConnected ?? null,
                );
                await anchor.dispose();
                const stable = result.selection[0] === result.selection[1];
                record("selectionStable", Number(stable));
                if (!stable) fail("同段追加五个流式片段后选区改变");
            } catch (error) {
                fail(error);
            } finally {
                resume.resolve();
            }
            stage = "typing";
            await composer.click();
            let expected = "";
            for (const key of keys) {
                const before = performance.now();
                await page.keyboard.press(key);
                await frames();
                expected += key;
                if ((await composer.inputValue()) !== expected)
                    throw Error(`输入不匹配：${expected}`);
                record("inputMs", performance.now() - before);
                result.inputChunks.push(chunks);
            }
            if (result.inputChunks.at(-1) === result.inputChunks[0])
                fail("输入期间无新增流式片段");
            finish = true;
            await output.filter({ hasText: "采样结束" }).waitFor();
        } catch (error) {
            fail(error);
            fail(
                (await page.locator("body").innerText()).slice(-400),
                "visibleContext",
            );
        } finally {
            finish = true;
            resume.resolve();
            result.chunks = chunks;
            sampling = false;
            await monitor;
            if (memory.length) {
                record(
                    "peakRssBytes",
                    Math.max(...memory.map((m) => m.rssBytes)),
                );
                record(
                    "peakHeapBytes",
                    Math.max(...memory.map((m) => m.heapBytes)),
                );
            }
            stage = "exit";
            await page.goto(app.origin + "/");
            await page.locator("main.home").waitFor();
            await delay(1000);
            const after = await measure();
            record("exitRssBytes", after.rssBytes);
            record("exitHeapBytes", after.heapBytes);
        }
    } catch (error) {
        fail(error);
    } finally {
        finish = true;
        resume.resolve();
        await server.shutdown();
    }
    return result;
}

using _mode = scopedEnv("NODE_ENV", "test");
using _key = scopedEnv("ENCRYPTION_KEY", "sample-conversation-local-only");
const raw = [];
for (let i = 1; i <= repeats; i++) raw.push(await sample(i));
console.log(
    JSON.stringify(
        {
            scale,
            turns,
            branches,
            repeats,
            warmup: 0,
            concurrency: 1,
            viewport,
            model,
            chunkMs,
            keys,
            selection:
                "hold after first SSE chunk, double-click first word, resume and read after chunk 6",
            seed: "dialogue-v1/every-fifth-answer",
            cache: "fresh Chromium, routing disables HTTP cache",
            cpu: cpus()[0]?.model,
            ramBytes: totalmem(),
            os: `${process.platform} ${release()}`,
            node: process.version,
            build: createHash("sha256")
                .update(
                    await readFile(
                        new URL("../web/dist/index.html", import.meta.url),
                    ),
                )
                .digest("hex"),
            timing: {
                firstInteractive:
                    "navigation to final answer mounted and verified key + two RAF",
                jumpReturn:
                    "map item click to highlighted target center hit-test, turn 2 then last",
                firstChunk: "confirmed stream request to first visible fragment; excludes user confirmation time",
                input: "Playwright key to two RAF and verified value during SSE",
                memory: `Linux Chromium CDP process RSS sum (shared pages counted repeatedly), page V8 heap, ${memoryIntervalMs}ms polling; exit = home visible + 1s, no forced GC`,
            },
            raw,
            metrics: Object.fromEntries(
                Object.entries(samples).map(([name, values]) => [
                    name,
                    stats(values),
                ]),
            ),
            failures,
        },
        null,
        2,
    ),
);
if (failures.length) process.exitCode = 1;
