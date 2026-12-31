import { appendToNoteMarkdown } from "@shared/ai/artifacts.ts";
import type { MessageContext } from "@shared/ai/context.ts";
import { test, vi } from "vitest";
import * as local from "../../lib/local.ts";
import * as appState from "../../app/state.tsx";
import { createDeferred } from "../../lib/deferred.ts";
import { enterDocumentReadOnly, exitDocumentReadOnly, runDocumentWrite } from "../documents/document-readonly.ts";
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
    useArtifactSave,
    useArtifactSession,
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
        formatSaveToNoteError(new ApiError(409, "本次提交已过期，不能重复使用"), "create"),
        "已过期",
    );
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
            const input = requests[0].body;
            const requestId = input && typeof input === "object" && "requestId" in input
                ? input.requestId : undefined;
            assertExists(requestId);
            assertEquals(requests, [
                {
                    url: "/api/ai/artifacts",
                    method: "POST",
                    body: {
                        messageId: "answer-id",
                        requestId,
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
    let failRead = false;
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

    const { requests, handler } = createFetchRecorder((req) => {
        if (
            req.url === "/api/documents?scope=recent&limit=30" &&
            req.method === "GET"
        ) {
            return okEnvelopeResponse({ items: recentNotes, nextCursor: null });
        }
        if (req.url === "/api/documents/doc-recent-1" && req.method === "GET") {
            if (failRead) {
                failRead = false;
                return jsonResponse({ status: false, message: "断网" }, 503);
            }
            return okEnvelopeResponse(latestDoc);
        }
        if (req.url === "/api/ai/artifacts" && req.method === "POST") {
            if (shouldConflict) {
                shouldConflict = false;
                failRead = true;
                latestDoc.version = 5;
                latestDoc.body = "长文段落\n".repeat(650) + "其他设备修改的内容";
                return jsonResponse(
                    { status: false, message: "版本冲突" },
                    409,
                );
            }
            return okEnvelopeResponse({
                documentId: latestDoc.id,
                version: latestDoc.version + 1,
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

            const editBody = (value: string) => ctx.actFlush(() =>
                setInputValue(ctx.mustQuery<HTMLTextAreaElement>("textarea"), value, ctx.env.win),
            );
            await editBody("本机编辑");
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

            const conflict = '[data-ask-document-conflict="doc-recent-1"]';
            const refresh = conflict + ' [data-ask-action="refresh-document"]';
            assertExists(ctx.query(conflict + ' [role="alert"]'));
            assertEquals(ctx.query('button[type="submit"]'), null);
            await ctx.actFlush(() => ctx.mustQuery(refresh).click());
            assertExists(ctx.query(refresh));
            assertEquals(ctx.query('button[type="submit"]'), null);
            assertStringIncludes(ctx.mustQuery(".artifact-diff").textContent!, "本机编辑");
            await clickButton(ctx, "编辑", '[role="tab"]');
            assertEquals(ctx.mustQuery<HTMLTextAreaElement>("textarea").value, "本机编辑");
            await editBody("本机再次编辑");
            await ctx.actFlush(() => ctx.mustQuery(refresh).click());
            assertEquals(ctx.query(conflict), null);
            assertEquals(ctx.query('[role="alert"]'), null);
            assertEquals(requests.filter((r) => r.method === "POST").length, 1);
            assertEquals(ctx.mustQuery('[data-ask-document-version="5"] ins').textContent, "\n\n---\n\n本机再次编辑");
            assertEquals(ctx.query(".artifact-diff del"), null);
            assertStringIncludes(
                ctx.mustQuery(".artifact-diff").textContent ?? "",
                "其他设备修改的内容",
            );
            assertStringIncludes(
                ctx.mustQuery(".artifact-diff").textContent ?? "",
                "本机再次编辑",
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
            assertExists(writes[0].requestId);
            assertExists(writes[1].requestId);
            assertEquals(writes[0].requestId === writes[1].requestId, false);
            assertEquals(writes[1].body, "本机再次编辑");
            assertStringIncludes(
                ctx.mustQuery('[role="status"]').textContent ?? "",
                "已追加到文档",
            );


            await clickButton(ctx, "打开文档");
            assertEquals(openedIds, ["doc-recent-1"]);
        }),
    );
});

test.each(["changed", "revoked"])("原选区冲突后不套用旧位置，也不自动改写全文：%s", async (outcome) => {
    const doc = makeDocumentDto({ id: "draft-target", version: 1, body: "原来可以访问的文档" });
    const { requests, handler } = createFetchRecorder(({ url }) => {
        if (url.includes("scope=recent")) return okEnvelopeResponse({ items: [doc], nextCursor: null });
        if (url === "/api/documents/" + doc.id) {
            if (doc.version === 2 && outcome === "revoked")
                return jsonResponse({ status: false, message: "不存在" }, 404);
            return okEnvelopeResponse(doc);
        }
        if (url === "/api/ai/artifacts") {
            doc.version = 2;
            doc.body = "来自其他设备的新正文";
            return jsonResponse({ status: false, message: "版本冲突" }, 409);
        }
    });
    await withMockFetch(handler, () => withMounted(async (ctx) => {
        const { SaveToNoteDialog } = await import("./SaveToNoteDialog.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        await ctx.render(<EscapeLayerProvider>
            <SaveToNoteDialog open messageId="selection-conflict" content="回答"
                context={{ mode: "normal", references: [{
                    type: "document", id: doc.id, version: 1, title: "目标", origin: "selection", start: 1, end: 3,
                }] } as MessageContext}
                onOpenChange={() => {}} onOpenDocument={() => {}} />
        </EscapeLayerProvider>);
        await ctx.actFlush(() => setInputValue(ctx.mustQuery<HTMLTextAreaElement>("textarea"), "手改的选区内容", ctx.env.win));
        await clickButton(ctx, "更新正文", '[role="tab"]');
        await ctx.actFlush(() => ctx.mustQuery('[role="radio"]').click(), 30);
        await clickButton(ctx, "仅替换原选区");
        await clickButton(ctx, "接受并更新");
        await clickButton(ctx, "加载新版并比较");
        assertEquals(ctx.query("[data-ask-document-conflict]"), null);
        assertEquals(ctx.document.body.textContent?.includes("原来可以访问的文档"), false);
        const submit = ctx.mustQuery<HTMLButtonElement>('button[type="submit"]');
        assertEquals(submit.disabled, true);
        await ctx.actFlush(() => submit.click());
        assertEquals(requests.filter((r) => r.method === "POST").length, 1);
        if (outcome === "changed") {
            assertStringIncludes(ctx.mustQuery(".artifact-diff").textContent!, doc.body);
            assertEquals(ctx.query(".artifact-diff del"), null);
            await clickButton(ctx, "编辑", '[role="tab"]');
        } else {
            assertEquals(ctx.query(".artifact-diff"), null);
        }
        assertEquals(ctx.mustQuery<HTMLTextAreaElement>("textarea").value, "手改的选区内容");
    }));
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
    const { requests, handler } = createFetchRecorder(() => okEnvelopeResponse({ receiptId: "edited", documentId: "d", version: 1 }));
    await withMockFetch(handler, () =>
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
            await clickButton(ctx, "创建");
            assertEquals((requests.at(-1)?.body as { source: string } | undefined)?.source, "mixed");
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
    let recipient = "";
    const userId = "rewrite-owner";
    const account = vi.spyOn(appState, "useOptionalAppState").mockReturnValue({
        authSession: { userId, generation: 1, draftEpoch: null, isCurrent: () => true },
        authConfirmed: true, user: { id: userId },
    } as appState.AuthState & appState.AppearanceState);
    await withMockFetch(async (url, init) => {
        if (requestPath(url) === "/api/ai/models") {
            if (loading) return first.promise;
            return okEnvelopeResponse(["first", "preferred"].map(id => ({ id, modelId: id, displayName: id, providerId: "p",
                configurationId: "v", enabled: true, visibleToUsers: true, supportsText: true, supportsStreaming: true })));
        }
        if (requestPath(url) === "/api/ai/capabilities") return okEnvelopeResponse({ defaults: { chat: "preferred" } });
        if (requestPath(url) === "/api/ai/chat/stream") {
            const payload = await new Response(init?.body).json();
            sent = payload.message;
            recipient = payload.modelId;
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
        assertEquals(recipient, "preferred");
        await clickButton(ctx, "替换选区");
        assertEquals(body.value, "甲\naXYZef");
    })).finally(() => account.mockRestore());
});


// The DOM harness has neither Web Locks nor IndexedDB. Execute the same
// synchronous critical section against its shared Storage implementation.
function journalLock() {
    return vi.spyOn(local, "mutateLocal").mockImplementation(async (_key, change) => {
        change(undefined);
    });
}

test.each(["snippet", "todo"] as const)("%s 的首发需保存身份，未知结果复用该键，成功后允许主动另建", async (kind) => {
    const mutex = journalLock();
    const userId = "quick-owner";
    const account = vi.spyOn(appState, "useOptionalAppState").mockReturnValue({
        authSession: { userId, generation: 1, draftEpoch: null, isCurrent: () => true },
        authConfirmed: true, user: { id: userId },
    } as ReturnType<typeof appState.useOptionalAppState>);
    const writes: string[] = [];
    let save!: () => Promise<unknown>;
    function QuickSave() {
        const session = useArtifactSession();
        const { saveAnswer } = useArtifactSave(session!, "reply", kind);
        save = () => saveAnswer({
            target: { mode: "create", title: "整理", kind: kind === "todo" ? "doc" : "snippet", isHomeFixed: kind === "todo" },
            body: "手改内容", source: "mixed",
        });
        return null;
    }
    try {
        await withMockFetch(async (_input, init) => {
            writes.push(JSON.parse(String(init?.body)).requestId);
            if (writes.length === 1) throw new Error("响应丢失");
            return okEnvelopeResponse({ documentId: "saved", version: 1, receiptId: "receipt" });
        }, () => withMounted(async (ctx) => {
            await ctx.render(<QuickSave />);
            mutex.mockRejectedValueOnce(new Error("本机存储不可用"));
            await ctx.actFlush(async () => {
                const reason = await save().catch((err: Error) => err.message);
                assertStringIncludes(String(reason), "尚未提交");
            });
            assertEquals(writes, []);
            await ctx.actFlush(async () => { await save().catch(() => undefined); });
            await ctx.render(null);
            await ctx.render(<QuickSave />);
            await ctx.actFlush(async () => { await save(); });
            await ctx.actFlush(async () => { await save(); });
            assertExists(writes[0]);
            assertEquals(writes[1], writes[0]);
            assertEquals(writes[2] === writes[0], false);
        }));
    } finally {
        mutex.mockRestore();
        account.mockRestore();
    }
});

test.each([
    ["todo", false], ["todo", true], ["snippet", false], ["snippet", true],
] as const)("手改%s新建丢响应后独立核对，再次编辑：%s", async (kind, changed) => {
    const mutex = journalLock();
    const userId = "quick-check";
    const account = vi.spyOn(appState, "useOptionalAppState").mockReturnValue({
        authSession: { userId, generation: 1, draftEpoch: null, isCurrent: () => true },
        authConfirmed: true, user: { id: userId },
    } as ReturnType<typeof appState.useOptionalAppState>);
    const requests: { path: string; body: { requestId: string; body?: string; source?: string } }[] = [];
    try {
        await withMockFetch(async (input, init) => {
            requests.push({ path: requestPath(input), body: JSON.parse(String(init?.body)) });
            if (requests.length === 1) throw new Error("响应丢失");
            return okEnvelopeResponse({ documentId: "quick", version: 1, receiptId: "made" });
        }, () => withMounted(async (ctx) => {
            const { WorkbenchAnswerActions } = await import("./WorkbenchActions.tsx");
            const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
            const { PageHostProvider } = await import("../../app/page-host.tsx");
            const { Link } = await import("react-router-dom");
            const render = () => ctx.render(<PageHostProvider host={{
                location: { pathname: "/", hash: "", search: "", state: null, key: "test" },
                navigate: () => { throw new Error("不能自动跳转"); },
                active: true, narrow: false, Link,
            }}><EscapeLayerProvider>
                <WorkbenchAnswerActions conversationId="thread" messageId="reply" text="初稿" initialAction={kind} />
            </EscapeLayerProvider></PageHostProvider>);
            const edit = (text: string) => ctx.actFlush(() => setInputValue(
                ctx.mustQuery<HTMLTextAreaElement>("textarea"), text, ctx.env.win,
            ));
            await render();
            await edit("第一次编辑");
            await clickButton(ctx, "保存");
            assertEquals(requests[0].body.source, "mixed");
            if (!changed) {
                await clickButton(ctx, "核对上次提交");
                assertStringIncludes(ctx.document.body.textContent!, "已核对上次提交");
                assertStringIncludes(ctx.document.body.textContent!, kind === "todo" ? "打开待办文档" : "打开片段");
                assertEquals(ctx.query("textarea"), null);
                assertEquals(requests.map((item) => item.path), ["/api/ai/artifacts", "/api/ai/artifacts/receipt"]);
                return;
            }
            await ctx.render(null);
            await render();
            await edit("第二次编辑");
            await clickButton(ctx, "核对上次提交");
            assertEquals(requests[1].path, "/api/ai/artifacts/receipt");
            assertEquals(requests[1].body, { requestId: requests[0].body.requestId });
            assertStringIncludes(ctx.document.body.textContent!, "当前草稿未提交");
            assertEquals(ctx.mustQuery<HTMLTextAreaElement>("textarea").value, "第二次编辑");
            await clickButton(ctx, "保存");
            assertStringIncludes(requests[2].body.body ?? "", "第二次编辑");
            assertEquals(requests[2].body.requestId === requests[0].body.requestId, false);
        }));
    } finally {
        mutex.mockRestore();
        account.mockRestore();
    }
});

test.each(["storage", "stale", "dirty", "pending", "restricted"])("成果保存和撤销保护：%s", async (scenario) => {
    const userId = "artifact-owner";
    const id = "guarded";
    const mutex = journalLock();
    const draft = vi.spyOn(local, "getLocal").mockImplementation(async (key) =>
        scenario === "dirty" && key === `text:document:draft:${userId}:${id}` ? { body: "另一窗口的更改" } : undefined);
    let restrict: (event: { documentId: string; restricted: boolean }) => void;
    const documentEvents = {
        subscribeAll(handler: typeof restrict) { restrict = handler; return () => {}; },
        subscribeLock() { return () => {}; },
    };
    const account = vi.spyOn(appState, "useOptionalAppState").mockReturnValue({
        authSession: { userId, generation: 1, draftEpoch: null, isCurrent: () => true, documentEvents },
        authConfirmed: true, user: { id: userId },
    } as unknown as ReturnType<typeof appState.useOptionalAppState>);
    const pending = createDeferred<void>();
    const undo = createDeferred<Response>();
    const calls: string[] = [];
    const doc = makeDocumentDto({ id, version: 3, body: "不能回填的旧明文" });
    const receipt = { documentId: id, version: 4, receiptId: "receipt" };
    let requestId = "";
    try {
        await withMockFetch(async (input, init) => {
            const path = requestPath(input);
            calls.push(path);
            if (path.includes("scope=recent")) return okEnvelopeResponse({ items: [doc], nextCursor: null });
            if (path === "/api/documents/" + id) return okEnvelopeResponse(doc);
            if (path === "/api/ai/artifacts/undo") return undo.promise;
            if (path === "/api/ai/artifacts/receipt") {
                assertEquals(JSON.parse(String(init?.body)), { requestId });
                return okEnvelopeResponse(receipt);
            }
            if (scenario === "stale") {
                requestId = JSON.parse(String(init?.body)).requestId;
                throw new Error("断网");
            }
            return okEnvelopeResponse(receipt);
        }, () => withMounted(async (ctx) => {
            const { SaveToNoteDialog } = await import("./SaveToNoteDialog.tsx");
            const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
            await ctx.render(<EscapeLayerProvider>
                <SaveToNoteDialog open messageId={scenario} content="原回答"
                    onOpenChange={() => {}} onOpenDocument={() => {}} />
            </EscapeLayerProvider>);
            const storage = window.localStorage;
            if (scenario === "storage") {
                const reject = vi.spyOn(Object.getPrototypeOf(storage), "setItem").mockImplementation(() => {
                    throw new DOMException("Full", "QuotaExceededError");
                });
                try {
                    await clickButton(ctx, "创建");
                    assertEquals(calls, []);
                    assertStringIncludes(ctx.mustQuery('[role="alert"]').textContent!, "尚未提交");
                } finally { reject.mockRestore(); }
                return;
            }
            if (scenario === "restricted") {
                await clickButton(ctx, "追加到文档", '[role="tab"]');
                await ctx.actFlush(() => ctx.mustQuery('[role="radio"]').click(), 30);
                await clickButton(ctx, "接受并追加");
                await clickButton(ctx, "撤销写入");
                assertEquals(calls.at(-1), "/api/ai/artifacts/undo");
                await ctx.actFlush(() => restrict({ documentId: id, restricted: true }));
                await ctx.actFlush(() => undo.resolve(okEnvelopeResponse({ ...doc, version: 5 })));
                assertEquals(ctx.document.body.textContent?.includes(doc.body), false);
                assertEquals(ctx.query(".artifact-diff"), null);
                assertEquals(ctx.mustQuery<HTMLTextAreaElement>("textarea").value, "原回答");
                return;
            }
            await clickButton(ctx, "创建");
            if (scenario === "stale") {
                const key = Array.from({ length: storage.length }, (_, n) => storage.key(n)!)
                    .find((key) => storage.getItem(key)?.includes(requestId))!;
                const next = JSON.stringify({ ...JSON.parse(storage.getItem(key)!), requestId: "another-window" });
                storage.setItem(key, next);
                assertEquals(ctx.query('button[type="submit"]'), null);
                await clickButton(ctx, "核对上次提交");
                assertEquals(calls, ["/api/ai/artifacts", "/api/ai/artifacts/receipt"]);
                assertStringIncludes(ctx.document.body.textContent!, "已核对上次提交");
                assertEquals(storage.getItem(key), next);
                return;
            }
            if (scenario === "pending") void runDocumentWrite(userId, id, () => pending.promise);
            await clickButton(ctx, "撤销创建");
            assertEquals(calls, ["/api/ai/artifacts"]);
            assertStringIncludes(ctx.mustQuery('[role="alert"]').textContent!, "本机修改");
        }));
    } finally {
        pending.resolve();
        account.mockRestore();
        draft.mockRestore();
        mutex.mockRestore();
    }
});

test.each(["create", "append", "replace", "edited-create", "edited-append", "same-create", "same-append", "same-replace", "pending-create"])("结果未知时重开沿用原成果请求，成功后同内容可另建：%s", async (scenario) => {
    const edited = scenario.startsWith("edited-");
    const same = scenario.startsWith("same-");
    const mode = scenario.replace(/^(edited|same|pending)-/, "");
    const delayed = createDeferred<void>();
    const mutex = journalLock();
    const userId = "answer-owner";
    let current = true;
    const session = { userId, generation: 1, draftEpoch: null, isCurrent: () => current };
    const account = vi.spyOn(appState, "useOptionalAppState").mockReturnValue({
        authSession: session, authConfirmed: true, user: { id: userId },
    } as ReturnType<typeof appState.useOptionalAppState>);
    const writes: string[] = [];
    const owners: (string | null)[] = [];
    const id = "receipt-target";
    const doc = makeDocumentDto({ id, body: "原文不可记录", version: 3 });
    const calls: string[] = [];
    try {
        await withMockFetch(async (input, init) => {
            const path = requestPath(input);
            calls.push(path);
            if (path.includes("scope=recent")) return okEnvelopeResponse({ items: [doc], nextCursor: null });
            if (path === "/api/documents/" + id) return okEnvelopeResponse(doc);
            if (path === "/api/ai/artifacts" || path === "/api/ai/artifacts/receipt") {
                owners.push(new Headers(init?.headers).get("X-Expected-User-Id"));
                writes.push(String(init?.body));
                if (writes.length === 1) {
                    doc.version++;
                    doc.body = JSON.parse(writes[0]).body;
                    throw new DOMException("timeout", "TimeoutError");
                }
                if (scenario === "pending-create") await delayed.promise;
                return okEnvelopeResponse({ receiptId: "receipt", documentId: id, version: 4 });
            }
            return jsonResponse({ status: false, message: "unexpected" }, 500);
        }, () => withMounted(async (ctx) => {
            const { SaveToNoteDialog } = await import("./SaveToNoteDialog.tsx");
            const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
            const render = (open = true) => ctx.render(
                <EscapeLayerProvider>
                    <SaveToNoteDialog open={open} messageId={"retry-" + mode} content="回答不可记录"
                        context={mode === "replace" ? { mode: "normal", references: [{
                            type: "document", id, title: "原稿", version: 3, origin: "selection", start: 2, end: 4,
                        }] } as MessageContext : undefined}
                        onOpenChange={() => {}} onOpenDocument={() => {}} />
                </EscapeLayerProvider>,
            );
            const submit = async (label: string) => {
                const count = writes.length;
                await clickButton(ctx, label, label === "核对上次提交" ? "button" : 'button[type="submit"]');
                await ctx.actFlush(async () => {
                    await vi.waitFor(() => assertEquals(writes.length, count + 1));
                });
            };
            await render();
            const editBody = async (value: string) => {
                await ctx.actFlush(() => setInputValue(ctx.mustQuery<HTMLTextAreaElement>("textarea"), value, ctx.env.win));
            };
            if (edited || same) await editBody("首次手改不可记录");
            if (mode !== "create") {
                await clickButton(ctx, mode === "replace" ? "更新正文" : "追加到文档", '[role="tab"]');
                await ctx.actFlush(() => ctx.mustQuery('[role="radio"]').click(), 30);
                await ctx.actFlush(async () => { await enterDocumentReadOnly(userId, id, async () => true); });
                assertEquals(ctx.mustQuery<HTMLButtonElement>('button[type="submit"]').disabled, true);
                await ctx.actFlush(() => exitDocumentReadOnly(userId, id));
            }
            if (mode === "replace") await clickButton(ctx, "仅替换原选区");
            await submit(mode === "append" ? "接受并追加" : mode === "replace" ? "接受并更新" : "创建");
            if (mode === "replace") assertStringIncludes(JSON.parse(writes[0]).body, same ? "原文首次手改不可记录记录" : "原文回答不可记录记录");
            assertStringIncludes(ctx.document.body.textContent ?? "", "结果待核实");
            const storage = window.localStorage;
            const { requestId } = JSON.parse(writes[0]);
            assertExists(requestId);
            const stored = () => Array.from({ length: storage.length }, (_, index) =>
                storage.getItem(storage.key(index)!)!,
            ).some((value) => value.includes(requestId));
            assertEquals(stored(), true);
            for (let index = 0; index < storage.length; index++) {
                const value = storage.getItem(storage.key(index)!)!;
                assertEquals(value.includes("不可记录"), false);
            }
            if (scenario === "pending-create") {
                await editBody("核对后不能丢失");
                await clickButton(ctx, "恢复原回答");
                await submit("核对上次提交");
                const undo = Array.from(ctx.document.querySelectorAll("button"))
                    .find((button) => button.textContent === "撤销改写");
                assertExists(undo);
                assertEquals(undo.disabled, true);
                await ctx.actFlush(() => undo.click());
                assertEquals(ctx.mustQuery<HTMLTextAreaElement>("textarea").value, "回答不可记录");
                await ctx.actFlush(() => delayed.resolve());
                assertExists(ctx.query('[data-ask-action="undo-document"]'));
                assertEquals(calls.filter((path) => path === "/api/ai/artifacts").length, 1);
                return;
            }
            if (same) {
                if (mode !== "create") {
                    // Keep this editor mounted, but reload the now-advanced target.
                    await render(false);
                    await render();
                    assertStringIncludes(ctx.document.body.textContent!, "目标版本已变化");
                }
                await submit("核对上次提交");
                assertEquals(JSON.parse(writes[1]), { requestId });
                assertEquals(stored(), false);
                assertExists(ctx.query('[data-ask-action="undo-document"]'));
                assertEquals(ctx.query("textarea"), null);
                assertEquals(ctx.document.body.textContent?.includes("当前草稿未提交"), false);
                assertEquals(calls.filter((path) => path === "/api/ai/artifacts").length, 1);
                return;
            }
            await clickButton(ctx, "返回对话");
            await ctx.render(null);
            account.mockReturnValue({ authSession: { ...session, generation: 2 }, authConfirmed: true, user: { id: userId } } as ReturnType<typeof appState.useOptionalAppState>);
            await render();
            if (edited) {
                if (mode === "append") await clickButton(ctx, "编辑", '[role="tab"]');
                await editBody("核对期间的新输入");
                await submit("核对上次提交");
                assertEquals(JSON.parse(writes[1]), { requestId });
                assertEquals(stored(), false);
                assertStringIncludes(ctx.document.body.textContent!, "当前草稿未提交");
                assertEquals(ctx.mustQuery<HTMLTextAreaElement>("textarea").value, "核对期间的新输入");
                assertEquals(ctx.query('[data-ask-action="undo-document"]'), null);
                await clickButton(ctx, "返回对话");
                await render();
                assertEquals(ctx.mustQuery<HTMLTextAreaElement>("textarea").value, "核对期间的新输入");
                return;
            }
            assertEquals(ctx.query('button[type="submit"]'), null);
            await submit("核对上次提交");
            assertEquals(owners, [userId, userId]);
            assertEquals(JSON.parse(writes[1]), { requestId });
            assertEquals(calls.filter((path) => path === "/api/ai/artifacts").length, 1);
            assertEquals(stored(), false);
            assertStringIncludes(ctx.document.body.textContent ?? "", "已核对上次提交");
            await ctx.actFlush(async () => { await enterDocumentReadOnly(userId, id, async () => true); });
            const undo = ctx.mustQuery<HTMLButtonElement>('[data-ask-action="undo-document"]');
            assertEquals(undo.disabled, true);
            await ctx.actFlush(() => undo.click());
            assertEquals(calls.at(-1), "/api/ai/artifacts/receipt");
            await ctx.actFlush(() => exitDocumentReadOnly(userId, id));
            await clickButton(ctx, "关闭");
            await ctx.render(null);
            await render();
            if (mode === "create") {
                await submit("创建");
                assertEquals(JSON.parse(writes[2]).requestId === JSON.parse(writes[0]).requestId, false);
            }
            await ctx.render(null);
            await render();
            current = false;
            await clickButton(ctx, "创建");
            assertEquals(writes.length, mode === "create" ? 3 : 2);
        }));
    } finally {
        exitDocumentReadOnly(userId, id);
        mutex.mockRestore();
        account.mockRestore();
    }
});
