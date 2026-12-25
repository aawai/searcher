import { test } from "vitest";
import { assertEquals, assertExists, assertStringIncludes } from "@std/assert";
import type { DocumentSummaryDto } from "@shared/documents.ts";
import { ApiError } from "../../lib/api.ts";
import {
    flushMicrotasks,
    jsonResponse,
    makeDocumentDto,
    okEnvelopeResponse,
    withMockFetch,
} from "../../testing/helpers.ts";
import { type MountedDomContext, withMounted } from "../../testing/react.ts";
import {
    appendToNoteMarkdown,
    buildNoteMarkdown,
    deriveSuggestedNoteTitle,
    formatSaveToNoteError,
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
        const url = typeof input === "string"
            ? input
            : input instanceof URL
            ? input.toString()
            : input.url;
        const req: RecordedRequest = {
            url,
            method: init?.method ?? "GET",
            body: typeof init?.body === "string"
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
        "核心结论如下。\n\n## 参考来源\n\n- 文档：本地架构笔记\n- [Deno Docs \\[v2\\]](https://docs.deno.com)",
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
        req.url === "/api/documents" && req.method === "POST"
            ? okEnvelopeResponse(createdDoc)
            : undefined
    );

    await withMockFetch(handler, () =>
        withMounted(async (ctx) => {
            const { SaveToNoteDialog } = await import("./SaveToNoteDialog.tsx");
            const { EscapeLayerProvider, useEscapeLayerActive } = await import(
                "../../components/ui/escape-layer-stack.tsx"
            );

            let layerActive = false;
            let openState = true;
            const openedIds: string[] = [];
            const sampleMarkdown = "## 回答标题\n\n答案正文";

            function Harness() {
                layerActive = useEscapeLayerActive("overlay");
                return (
                    <SaveToNoteDialog
                        open={openState}
                        onOpenChange={(next) => openState = next}
                        content={sampleMarkdown}
                        sources={[{
                            type: "web",
                            title: "Example",
                            url: "https://example.com",
                        }]}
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
            assertEquals(requests, [{
                url: "/api/documents",
                method: "POST",
                body: {
                    title: "自定义标题",
                    body:
                        "## 回答标题\n\n答案正文\n\n## 参考来源\n\n- [Example](https://example.com)",
                    isHomeFixed: false,
                    isFavorite: false,
                },
            }]);
            assertStringIncludes(
                ctx.mustQuery('[role="status"]').textContent ?? "",
                "已存为新文档",
            );

            await clickButton(ctx, "打开文档");
            assertEquals(openedIds, ["doc-new-1"]);
            assertEquals(openState, false);
        }));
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
        if (
            req.url === "/api/documents/doc-recent-1" && req.method === "PATCH"
        ) {
            if (shouldConflict) {
                shouldConflict = false;
                return jsonResponse(
                    { status: false, message: "版本冲突" },
                    409,
                );
            }
            return okEnvelopeResponse(updatedDoc);
        }
        return undefined;
    });

    await withMockFetch(handler, () =>
        withMounted(async (ctx) => {
            const { SaveToNoteDialog } = await import("./SaveToNoteDialog.tsx");
            const { EscapeLayerProvider } = await import(
                "../../components/ui/escape-layer-stack.tsx"
            );
            const openedIds: string[] = [];

            await ctx.render(
                <EscapeLayerProvider>
                    <SaveToNoteDialog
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

            await clickButton(ctx, "追加", 'button[type="submit"]');
            assertStringIncludes(
                ctx.mustQuery('[role="alert"]').textContent ?? "",
                "已被修改",
            );

            await clickButton(ctx, "追加", 'button[type="submit"]');
            const patches = requests.filter((r) => r.method === "PATCH");
            assertEquals(patches.length, 2);
            assertEquals(patches[1].body, {
                version: 4,
                body: "已有内容\n\n---\n\n追加的 AI 回复",
                origin: "manual",
            });
            assertStringIncludes(
                ctx.mustQuery('[role="status"]').textContent ?? "",
                "已追加到文档",
            );

            await clickButton(ctx, "打开文档");
            assertEquals(openedIds, ["doc-recent-1"]);
        }));
});
