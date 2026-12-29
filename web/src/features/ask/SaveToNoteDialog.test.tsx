import { appendToNoteMarkdown } from "@shared/ai/artifacts.ts";
import type { MessageContext } from "@shared/ai/context.ts";
import { test } from "vitest";
import { assertEquals, assertExists, assertStringIncludes } from "@std/assert";
import type { DocumentSummaryDto } from "@shared/documents.ts";
import { ApiError } from "../../lib/api.ts";
import {
    flushMicrotasks,
    jsonResponse,
    makeDocumentDto,
    okEnvelopeResponse,
    sseResponse,
    requestPath,
    withMockFetch,
} from "../../testing/helpers.ts";
import { type MountedDomContext, withMounted } from "../../testing/react.ts";
import {
    buildNoteMarkdown,
    deriveSuggestedNoteTitle,
    formatSaveToNoteError,
    fetchRecentNotes,
} from "./save-to-note.ts";
import type { SourceCitation } from "./types.ts";
import { setInputValue } from "./test-helpers.ts";

interface RecordedRequest {
    url: string;
    method: string;
    body: unknown;
}

function createFetchRecorder(
    route: (req: RecordedRequest) => Response | undefined,
) {
    const requests: RecordedRequest[] = [];
    const handler = ((input: string | URL | Request, init?: RequestInit) => {
        const url =
            typeof input === "string"
                ? input
                : input instanceof URL
                  ? input.toString()
                  : input.url;
        const req: RecordedRequest = {
            url,
            method: init?.method ?? "GET",
            body:
                typeof init?.body === "string"
                    ? JSON.parse(init.body)
                    : undefined,
        };
        requests.push(req);
        return Promise.resolve(
            route(req) ??
                jsonResponse({ status: false, message: "unexpected" }, 500),
        );
    }) as typeof fetch;
    return { requests, handler };
}

async function clickButton(
    ctx: MountedDomContext,
    text: string,
    selector = "button",
) {
    const btn = Array.from(
        ctx.document.querySelectorAll<HTMLButtonElement>(selector),
    ).find((el) => el.textContent?.includes(text));
    assertExists(btn, `Expected "${selector}" containing "${text}"`);
    await ctx.actFlush(async () => {
        btn.click();
        await flushMicrotasks(6);
    });
}

test("save-to-note helpers: title suggestion, markdown sources, append separator, and 409 error", () => {
    assertEquals(
        deriveSuggestedNoteTitle("# Heading\nBody", "  什么是   SQLite WAL？ "),
        "什么是 SQLite WAL？",
    );
    assertEquals(
        deriveSuggestedNoteTitle(
            "\n```ts\nconst x = 1;\n```\n\n## **架构设计** 概览\n详细说明",
        ),
        "架构设计 概览",
    );
    assertEquals(deriveSuggestedNoteTitle("   \n---\n   "), "AI 问答文档");

    const sources: SourceCitation[] = [
        { type: "web", title: "Deno Docs [v2]", url: "https://docs.deno.com" },
        { type: "document", documentId: "doc-1", title: "本地架构笔记" },
        {
            type: "web",
            title: "Deno Docs duplicate",
            url: "https://docs.deno.com",
        },
    ];
    assertEquals(
        buildNoteMarkdown("核心结论如下。\n\n", sources),
        "核心结论如下。\n\n## 参考来源\n\n- 文档：本地架构笔记（doc-1）\n- [Deno Docs \\[v2\\]](https://docs.deno.com)",
    );
    assertEquals(buildNoteMarkdown("纯正文  \n", []), "纯正文");

    assertEquals(
        appendToNoteMarkdown("已有正文\n\n", "新增内容"),
        "已有正文\n\n---\n\n新增内容",
    );
    assertEquals(appendToNoteMarkdown("   \n  ", "新增内容"), "新增内容");
    assertStringIncludes(
        formatSaveToNoteError(new ApiError(409, "Version conflict"), "append"),
        "已被修改",
    );
});

test("SaveToNoteDialog: creates a new note with sources, registers escape layer, and opens saved note", async () => {
    const createdDoc = makeDocumentDto({
        id: "doc-new-1",
        title: "自定义标题",
        displayTitle: "自定义标题",
        snippet: "答案正文",
        body: "答案正文\n\n## 参考来源\n\n- [Example](https://example.com)",
    });
    const { requests, handler } = createFetchRecorder((req) =>
        req.url === "/api/ai/artifacts" && req.method === "POST"
            ? okEnvelopeResponse({ documentId: createdDoc.id, version: 1 })
            : undefined,
    );

    await withMockFetch(handler, () =>
        withMounted(async (ctx) => {
            const { SaveToNoteDialog } = await import("./SaveToNoteDialog.tsx");
            const { EscapeLayerProvider, useEscapeLayerActive } =
                await import("../../components/ui/escape-layer-stack.tsx");

            let layerActive = false;
            let openState = true;
            const openedIds: string[] = [];
            const sampleMarkdown = "## 回答标题\n\n答案正文";

            function Harness() {
                layerActive = useEscapeLayerActive("overlay");
                return (
                    <SaveToNoteDialog
                        messageId="answer-id"
                        open={openState}
                        onOpenChange={(next) => (openState = next)}
                        content={sampleMarkdown}
                        sources={[
                            {
                                type: "web",
                                title: "Example",
                                url: "https://example.com",
                            },
                        ]}
                        onOpenDocument={(id) => openedIds.push(id)}
                    />
                );
            }

            await ctx.render(
                <EscapeLayerProvider>
                    <Harness />
                </EscapeLayerProvider>,
            );
            assertEquals(layerActive, true);

            const titleInput = ctx.mustQuery<HTMLInputElement>(
                'input[placeholder="标题"]',
            );
            assertEquals(titleInput.value, "回答标题");

            await ctx.actFlush(async () => {
                titleInput.focus();
                setInputValue(titleInput, "自定义标题", ctx.env.win);
                await flushMicrotasks(6);
            });
            assertEquals(titleInput.value, "自定义标题");

            await clickButton(ctx, "创建");
            assertEquals(requests, [
                {
                    url: "/api/ai/artifacts",
                    method: "POST",
                    body: {
                        messageId: "answer-id",
                        requestId: (requests[0].body as { requestId: string })
                            .requestId,
                        target: { mode: "create", title: "自定义标题" },
                        body: "## 回答标题\n\n答案正文\n\n## 参考来源\n\n- [Example](https://example.com)",
                    },
                },
            ]);
            assertStringIncludes(
                ctx.mustQuery('[role="status"]').textContent ?? "",
                "已存为新文档",
            );

            await clickButton(ctx, "打开文档");
            assertEquals(openedIds, ["doc-new-1"]);
            assertEquals(openState, false);
        }),
    );
});

test("SaveToNoteDialog: appends to an existing recent note with separator and handles 409 conflict", async () => {
    let shouldConflict = true;
    const latestDoc = makeDocumentDto({
        id: "doc-recent-1",
        title: "周报草稿",
        displayTitle: "周报草稿",
        snippet: "本周进展",
        updatedAt: 2000,
        body: "已有内容",
        version: 4,
    });
    const { body: _b, version: _v, ...recentSummary } = latestDoc;
    const recentNotes: DocumentSummaryDto[] = [recentSummary];
    const updatedDoc = {
        ...latestDoc,
        body: "已有内容\n\n---\n\n追加的 AI 回复",
        version: 5,
    };

    const { requests, handler } = createFetchRecorder((req) => {
        if (
            req.url === "/api/documents?scope=recent&limit=30" &&
            req.method === "GET"
        ) {
            return okEnvelopeResponse({ items: recentNotes, nextCursor: null });
        }
        if (req.url === "/api/documents/doc-recent-1" && req.method === "GET") {
            return okEnvelopeResponse(latestDoc);
        }
        if (req.url === "/api/ai/artifacts" && req.method === "POST") {
            if (shouldConflict) {
                shouldConflict = false;
                latestDoc.version = 5;
                latestDoc.body = "其他设备修改的内容";
                return jsonResponse(
                    { status: false, message: "版本冲突" },
                    409,
                );
            }
            return okEnvelopeResponse({
                documentId: updatedDoc.id,
                version: updatedDoc.version,
            });
        }
        return undefined;
    });

    await withMockFetch(handler, () =>
        withMounted(async (ctx) => {
            const { SaveToNoteDialog } = await import("./SaveToNoteDialog.tsx");
            const { EscapeLayerProvider } =
                await import("../../components/ui/escape-layer-stack.tsx");
            const openedIds: string[] = [];

            await ctx.render(
                <EscapeLayerProvider>
                    <SaveToNoteDialog
                        messageId="answer-id"
                        open
                        onOpenChange={() => {}}
                        content="追加的 AI 回复"
                        onOpenDocument={(id) => openedIds.push(id)}
                    />
                </EscapeLayerProvider>,
            );

            await clickButton(ctx, "追加到文档", '[role="tab"]');
            assertEquals(
                requests[0].url,
                "/api/documents?scope=recent&limit=30",
            );
            assertStringIncludes(
                ctx.document.body.textContent ?? "",
                "周报草稿",
            );

            const choice = ctx.mustQuery<HTMLElement>('[role="radio"]');
            await ctx.actFlush(() => choice.click(), 30);
            assertStringIncludes(
                ctx.mustQuery(".artifact-diff").textContent ?? "",
                "已有内容",
            );
            await clickButton(ctx, "追加", 'button[type="submit"]');
            assertStringIncludes(
                ctx.mustQuery('[role="alert"]').textContent ?? "",
                "已被修改",
            );

            assertEquals(
                ctx.mustQuery<HTMLButtonElement>('button[type="submit"]')
                    .disabled,
                true,
            );
            await clickButton(ctx, "加载新版并比较");
            assertStringIncludes(
                ctx.mustQuery(".artifact-diff").textContent ?? "",
                "其他设备修改的内容",
            );
            assertStringIncludes(
                ctx.mustQuery(".artifact-diff").textContent ?? "",
                "追加的 AI 回复",
            );
            await clickButton(ctx, "追加", 'button[type="submit"]');
            const writes = requests
                .filter((r) => r.method === "POST")
                .map(
                    (req) =>
                        req.body as {
                            target: { expectedVersion: number };
                            body: string;
                            requestId: string;
                        },
                );
            assertEquals(
                writes.map((w) => w.target.expectedVersion),
                [4, 5],
            );
            assertEquals(writes[0].requestId === writes[1].requestId, false);
            assertEquals(writes[1].body, "追加的 AI 回复");
            assertStringIncludes(
                ctx.mustQuery('[role="status"]').textContent ?? "",
                "已追加到文档",
            );

            await clickButton(ctx, "打开文档");
            assertEquals(openedIds, ["doc-recent-1"]);
        }),
    );
});

test.each(["selection", "tool", undefined] as const)("成果写回：仅替换提问时的选区，来源 %s", async (origin) => {
    const doc = makeDocumentDto({
        id: "target",
        version: 7,
        body: "前言\n修改我\n后记",
    });
    const context: MessageContext = {
        mode: "normal",
        reading: "auto",
        references: [
            {
                type: "document",
                id: doc.id,
                version: 7,
                title: "来源",
                origin,
                start: 3,
                end: 6,
            },
        ],
        retrieved: [],
        citations: [],
        coverage: [],
        memories: [],
        historyIds: [],
        recipient: "local",
        model: "local",
        estimatedTokens: 0,
        capacity: null,
        reservedTokens: 0,
        expectedCalls: 0,
    };
    const { requests, handler } = createFetchRecorder((req) => {
        if (req.url === "/api/documents?scope=recent&limit=30")
            return okEnvelopeResponse({ items: [doc], nextCursor: null });
        if (req.url === "/api/documents/target") return okEnvelopeResponse(doc);
        if (req.url === "/api/ai/artifacts")
            return okEnvelopeResponse({ documentId: doc.id, version: 8 });
    });
    await withMockFetch(handler, () =>
        withMounted(async (ctx) => {
            const { SaveToNoteDialog } = await import("./SaveToNoteDialog.tsx");
            const { EscapeLayerProvider } =
                await import("../../components/ui/escape-layer-stack.tsx");
            await ctx.render(
                <EscapeLayerProvider>
                    <SaveToNoteDialog
                        open
                        messageId="answer"
                        content="修订后"
                        context={context}
                        onOpenChange={() => {}}
                        onOpenDocument={() => {}}
                    />
                </EscapeLayerProvider>,
            );
            await clickButton(ctx, "更新正文", '[role="tab"]');
            await ctx.actFlush(
                () => ctx.mustQuery<HTMLElement>('[role="radio"]').click(),
                30,
            );
            if (origin !== "selection") {
                assertEquals(ctx.document.body.textContent?.includes("仅替换原选区"), false);
                return;
            }
            await clickButton(ctx, "仅替换原选区");
            assertStringIncludes(
                ctx.mustQuery(".artifact-diff").textContent ?? "",
                "后记",
            );
            await clickButton(ctx, "接受并更新");
            const write = requests.find((req) => req.method === "POST")
                ?.body as { target: unknown; body: string };
            assertEquals(write.target, {
                mode: "replace",
                documentId: "target",
                expectedVersion: 7,
            });
            assertStringIncludes(
                write.body,
                "前言\n修订后\n后记\n\n## 参考来源",
            );
            assertStringIncludes(write.body, "target · v7 · 字符 4–6");
        }),
    );
});

test("恢复回答后继续手工编辑不会被过时的撤销改写覆盖", async () => {
    await withMockFetch(createFetchRecorder(() => undefined).handler, () =>
        withMounted(async (ctx) => {
            const { SaveToNoteDialog } = await import("./SaveToNoteDialog.tsx");
            const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
            await ctx.render(
                <EscapeLayerProvider>
                    <SaveToNoteDialog open messageId="m" content="原回答"
                        onOpenChange={() => {}} onOpenDocument={() => {}} />
                </EscapeLayerProvider>,
            );
            const body = ctx.mustQuery<HTMLTextAreaElement>('textarea[aria-label="成果正文"]');
            const type = (text: string) => ctx.actFlush(() => {
                Object.getOwnPropertyDescriptor(Object.getPrototypeOf(body), "value")!.set!.call(body, text);
                body.dispatchEvent(new Event("input", { bubbles: true }));
            });
            await type("初稿");
            await clickButton(ctx, "恢复原回答");
            assertStringIncludes(ctx.document.body.textContent ?? "", "撤销改写");
            await type("新手稿");
            assertEquals(ctx.document.body.textContent?.includes("撤销改写"), false);
            assertEquals(body.value, "新手稿");
        }),
    );
});
test("成果撤销：只针对刚写入的版本，冲突时仍可打开现有文档", async () => {
    const doc = makeDocumentDto({ id: "report", version: 8, body: "原报告" });
    const { handler, requests } = createFetchRecorder((req) => {
        if (req.url === "/api/documents?scope=recent&limit=30")
            return okEnvelopeResponse({ items: [doc], nextCursor: null });
        if (req.url === "/api/documents/report") return okEnvelopeResponse(doc);
        if (req.url === "/api/ai/artifacts")
            return okEnvelopeResponse({ receiptId: "write", documentId: "report", version: 9 });
        if (req.url === "/api/ai/artifacts/undo")
            return jsonResponse({ status: false, message: "已变更" }, 409);
    });
    await withMockFetch(handler, () =>
        withMounted(async (ctx) => {
            const { SaveToNoteDialog } = await import("./SaveToNoteDialog.tsx");
            const { EscapeLayerProvider } =
                await import("../../components/ui/escape-layer-stack.tsx");
            const opened: string[] = [];
            await ctx.render(
                <EscapeLayerProvider>
                    <SaveToNoteDialog
                        open
                        messageId="reply"
                        content="修订"
                        onOpenChange={() => {}}
                        onOpenDocument={(id) => opened.push(id)}
                    />
                </EscapeLayerProvider>,
            );
            await clickButton(ctx, "更新正文", '[role="tab"]');
            await ctx.actFlush(
                () => ctx.mustQuery<HTMLElement>('[role="radio"]').click(),
                30,
            );
            await clickButton(ctx, "接受并更新");
            await clickButton(ctx, "撤销写入");
            assertEquals(requests.at(-1), {
                url: "/api/ai/artifacts/undo",
                method: "POST",
                body: { receiptId: "write", expectedVersion: 9 },
            });
            assertStringIncludes(
                ctx.mustQuery('[role="alert"]').textContent ?? "",
                "已被修改",
            );
            await clickButton(ctx, "打开文档");
            assertEquals(opened, ["report"]);
        }),
    );
});

test("可写目标搜索跳过整页代码片段并保留后续游标", async () => {
    const doc = makeDocumentDto({ id: "doc", displayTitle: "资料" });
    const { handler, requests } = createFetchRecorder((req) =>
        okEnvelopeResponse(req.url.endsWith("&cursor=a%2Fb")
            ? { items: [doc], nextCursor: "more" }
            : { items: Array.from({ length: 30 }, (_, id) => ({ ...doc, id, kind: "snippet" })), nextCursor: "a/b" }),
    );
    await withMockFetch(handler, async () => {
        const page = await fetchRecentNotes("资料", new AbortController().signal, null);
        assertEquals(page.items.map((row) => row.id), ["doc"]);
        assertEquals(page.nextCursor, "more");
        assertEquals(requests[1].url, requests[0].url + "&cursor=a%2Fb");
        const recent = await fetchRecentNotes("", new AbortController().signal);
        assertEquals(recent.map((row) => row.id), ["doc"]);
    });
});

test.each(["reopen", "submit"])("撤权后清除目标正文并保留草稿: %s", async (stage) => {
    const doc = makeDocumentDto({ id: "d", body: "旧文档私密内容" });
    let locked = false;
    const { handler, requests } = createFetchRecorder((req) => {
        if (req.url.includes("scope=recent"))
            return okEnvelopeResponse({ items: locked ? [] : [{ ...doc, snippet: "私密摘要" }], nextCursor: null });
        if (locked) return jsonResponse({ status: false, message: "已锁定" }, 423);
        return okEnvelopeResponse(doc);
    });
    await withMockFetch(handler, () => withMounted(async (ctx) => {
        const { SaveToNoteDialog } = await import("./SaveToNoteDialog.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        const render = (open: boolean) => ctx.render(
            <EscapeLayerProvider>
                <SaveToNoteDialog open={open} messageId="m" content="原回答"
                    onOpenChange={() => {}} onOpenDocument={() => {}} />
            </EscapeLayerProvider>,
        );
        await render(true);
        await ctx.actFlush(() => {
            const body = ctx.mustQuery<HTMLTextAreaElement>("textarea");
            Object.getOwnPropertyDescriptor(Object.getPrototypeOf(body), "value")!.set!.call(body, "用户草稿");
            body.dispatchEvent(new Event("input", { bubbles: true }));
        });
        await clickButton(ctx, "追加到文档", '[role="tab"]');
        await ctx.actFlush(() => ctx.mustQuery('[role="radio"]').click());
        assertStringIncludes(ctx.document.body.textContent ?? "", "旧文档私密内容");
        assertStringIncludes(ctx.document.body.textContent ?? "", "私密摘要");
        locked = true;
        if (stage === "reopen") {
            await render(false);
            await render(true);
            assertEquals(requests.filter((r) => r.url === "/api/documents/d").length, 2);
        } else await clickButton(ctx, "追加", 'button[type="submit"]');
        assertEquals(ctx.document.body.textContent?.includes("旧文档私密内容"), false);
        assertEquals(ctx.document.body.textContent?.includes("私密摘要"), false);
        assertEquals(ctx.mustQuery<HTMLTextAreaElement>("textarea").value, "用户草稿");
        assertEquals(ctx.mustQuery<HTMLButtonElement>('button[type="submit"]').disabled, true);
    }));
});

test("改写等待期间编辑后可以重选，按 LF 坐标发送和写回", async () => {
    const first = Promise.withResolvers<Response>();
    let loading = true;
    let sent = "";
    await withMockFetch(async (url, init) => {
        if (requestPath(url) === "/api/ai/models") {
            if (loading) return first.promise;
            return okEnvelopeResponse([{ id: "m", modelId: "m", displayName: "模型", providerId: "p",
                configurationId: "v", enabled: true, visibleToUsers: true, supportsText: true }]);
        }
        if (requestPath(url) === "/api/ai/chat/stream") {
            sent = (await new Response(init?.body).json()).message;
            return sseResponse([{ event: "token", data: "XYZ" }, { event: "done", data: {} }]);
        }
        return okEnvelopeResponse({});
    }, () => withMounted(async (ctx) => {
        const { SaveToNoteDialog } = await import("./SaveToNoteDialog.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        await import("../documents/EditorAiAssist.tsx");
        await ctx.render(<EscapeLayerProvider>
            <SaveToNoteDialog open messageId="m" content={"甲\r\nabcdef"}
                onOpenChange={() => {}} onOpenDocument={() => {}} />
        </EscapeLayerProvider>);
        const body = ctx.mustQuery<HTMLTextAreaElement>("textarea");
        const select = () => ctx.actFlush(() => {
            body.focus();
            body.setSelectionRange(loading ? 0 : 3, loading ? 1 : 6);
            ctx.document.dispatchEvent(new Event("selectionchange"));
        });
        await select();
        await clickButton(ctx, "改写选区");
        await ctx.actFlush(() => {
            Object.getOwnPropertyDescriptor(Object.getPrototypeOf(body), "value")!.set!.call(body, "手动编辑");
            body.dispatchEvent(new Event("input", { bubbles: true }));
        });
        await clickButton(ctx, "恢复原回答");
        loading = false;
        first.resolve(okEnvelopeResponse([]));
        await select();
        await clickButton(ctx, "改写选区");
        await ctx.actFlush(async () => { await import("../documents/EditorAiAssist.tsx"); });
        await clickButton(ctx, "润色");
        await ctx.actFlush(() => ctx.mustQuery("[data-editor-ai-confirm]").click());
        assertStringIncludes(sent, "bcd");
        await clickButton(ctx, "替换选区");
        assertEquals(body.value, "甲\naXYZef");
    }));
});
