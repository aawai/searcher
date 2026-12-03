import { assertEquals, assertExists, assertStringIncludes } from "@std/assert";
import { Window } from "happy-dom";
import { act } from "react";
import type { DocumentDto, DocumentSummaryDto } from "@shared/documents.ts";
import { ApiError } from "../../lib/api.ts";
import {
    appendToNoteMarkdown,
    buildNoteMarkdown,
    deriveSuggestedNoteTitle,
    formatSaveToNoteError,
} from "./save-to-note.ts";
import type { SourceCitation } from "./types.ts";

function setupDom() {
    const win = new Window();
    const props = [
        "window",
        "document",
        "navigator",
        "open",
        "HTMLElement",
        "SVGElement",
        "HTMLDivElement",
        "HTMLButtonElement",
        "HTMLInputElement",
        "HTMLFormElement",
        "DocumentFragment",
        "Element",
        "Node",
        "Event",
        "CustomEvent",
        "MouseEvent",
        "KeyboardEvent",
        "PointerEvent",
        "FocusEvent",
        "InputEvent",
        "getComputedStyle",
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "ResizeObserver",
        "MutationObserver",
    ] as const;
    const originals = new Map<string, PropertyDescriptor | undefined>();
    for (const key of props) {
        originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, {
            value: (win as unknown as Record<string, unknown>)[
                key === "window" ? "self" : key
            ],
            configurable: true,
            writable: true,
        });
    }
    const originalAct =
        (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    return {
        document: win.document as unknown as Document,
        win,
        restore() {
            for (const [key, desc] of originals) {
                if (desc) {
                    Object.defineProperty(globalThis, key, desc);
                } else {
                    delete (globalThis as Record<string, unknown>)[key];
                }
            }
            if (originalAct !== undefined) {
                (globalThis as Record<string, unknown>)
                    .IS_REACT_ACT_ENVIRONMENT = originalAct;
            } else {
                delete (globalThis as Record<string, unknown>)
                    .IS_REACT_ACT_ENVIRONMENT;
            }
            win.close();
        },
    };
}

interface RecordedRequest {
    url: string;
    method: string;
    body: unknown;
}

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });
}

async function flushMicrotasks(rounds = 6): Promise<void> {
    for (let i = 0; i < rounds; i++) {
        await Promise.resolve();
    }
}

Deno.test("save-to-note helpers: deriveSuggestedNoteTitle prefers explicit title, then first markdown line, then fallback", () => {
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
    assertEquals(
        deriveSuggestedNoteTitle("   \n---\n   "),
        "AI 问答笔记",
    );
});

Deno.test("save-to-note helpers: buildNoteMarkdown appends deduplicated references with notes before web links", () => {
    const sources: SourceCitation[] = [
        { type: "web", title: "Deno Docs [v2]", url: "https://docs.deno.com" },
        { type: "document", documentId: "doc-1", title: "本地架构笔记" },
        {
            type: "web",
            title: "Deno Docs duplicate",
            url: "https://docs.deno.com",
        },
    ];
    const markdown = buildNoteMarkdown("核心结论如下。\n\n", sources);
    assertEquals(
        markdown,
        [
            "核心结论如下。",
            "",
            "## 参考来源",
            "",
            "- 笔记：本地架构笔记",
            "- [Deno Docs \\[v2\\]](https://docs.deno.com)",
        ].join("\n"),
    );
    assertEquals(buildNoteMarkdown("纯正文  \n", []), "纯正文");
});

Deno.test("save-to-note helpers: appendToNoteMarkdown joins with horizontal rule and handles empty target", () => {
    assertEquals(
        appendToNoteMarkdown("已有正文\n\n", "新增内容"),
        "已有正文\n\n---\n\n新增内容",
    );
    assertEquals(
        appendToNoteMarkdown("   \n  ", "新增内容"),
        "新增内容",
    );
});

Deno.test("save-to-note helpers: formatSaveToNoteError maps 409 conflict clearly", () => {
    const conflictMsg = formatSaveToNoteError(
        new ApiError(409, "Version conflict"),
        "append",
    );
    assertStringIncludes(conflictMsg, "版本冲突");
});

Deno.test("SaveToNoteDialog: creates a new note with sources, registers escape layer, and opens saved note", async () => {
    const env = setupDom();
    const originalFetch = globalThis.fetch;
    const requests: RecordedRequest[] = [];

    const createdDoc: DocumentDto = {
        id: "doc-new-1",
        title: "自定义标题",
        displayTitle: "自定义标题",
        snippet: "答案正文",
        notebookId: null,
        isFavorite: false,
        isHomeFixed: false,
        homeSortOrder: 0,
        createdAt: 1000,
        updatedAt: 1000,
        body: "答案正文\n\n## 参考来源\n\n- [Example](https://example.com)",
        version: 1,
    };

    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string"
            ? input
            : input instanceof URL
            ? input.toString()
            : input.url;
        const method = init?.method ?? "GET";
        const body = typeof init?.body === "string"
            ? JSON.parse(init.body)
            : undefined;
        requests.push({ url, method, body });
        if (url === "/api/documents" && method === "POST") {
            return Promise.resolve(
                jsonResponse({ status: true, data: createdDoc }),
            );
        }
        return Promise.resolve(
            jsonResponse({ status: false, message: "unexpected" }, 500),
        );
    }) as typeof fetch;

    const { createRoot } = await import("react-dom/client");
    const { SaveToNoteDialog } = await import("./SaveToNoteDialog.tsx");
    const { EscapeLayerProvider, useEscapeLayerActive } = await import(
        "../../components/ui/escape-layer-stack.tsx"
    );

    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createRoot(container);

    let layerActive = false;
    let openState = true;
    const openedIds: string[] = [];

    const sampleMarkdown = "## 回答标题\n\n答案正文";

    function Harness() {
        layerActive = useEscapeLayerActive("overlay");
        return (
            <SaveToNoteDialog
                open={openState}
                onOpenChange={(next) => {
                    openState = next;
                }}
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

    try {
        await act(async () => {
            root.render(
                <EscapeLayerProvider>
                    <Harness />
                </EscapeLayerProvider>,
            );
            await flushMicrotasks();
        });

        assertEquals(layerActive, true);

        const titleInput = env.document.querySelector<HTMLInputElement>(
            'input[placeholder="输入笔记标题…"]',
        );
        assertExists(titleInput);
        assertEquals(titleInput.value, "回答标题");

        // Edit title via prototype value setter so React's value tracker detects the change
        await act(async () => {
            titleInput.focus();
            const proto = Object.getPrototypeOf(titleInput) as object;
            const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
            if (setter) {
                setter.call(titleInput, "自定义标题");
            } else {
                titleInput.value = "自定义标题";
            }
            titleInput.dispatchEvent(
                new env.win.Event("input", {
                    bubbles: true,
                }) as unknown as Event,
            );
            titleInput.dispatchEvent(
                new env.win.Event("change", {
                    bubbles: true,
                }) as unknown as Event,
            );
            await flushMicrotasks();
        });
        assertEquals(titleInput.value, "自定义标题");

        const submitButton = Array.from(
            env.document.querySelectorAll<HTMLButtonElement>("button"),
        ).find((btn) => btn.textContent?.includes("存为新笔记"));
        assertExists(submitButton);

        await act(async () => {
            submitButton.click();
            await flushMicrotasks();
        });

        assertEquals(requests.length, 1);
        assertEquals(requests[0].url, "/api/documents");
        assertEquals(requests[0].method, "POST");
        assertEquals(requests[0].body, {
            title: "自定义标题",
            body:
                "## 回答标题\n\n答案正文\n\n## 参考来源\n\n- [Example](https://example.com)",
            isHomeFixed: false,
            isFavorite: false,
        });

        const statusNode = env.document.querySelector('[role="status"]');
        assertExists(statusNode);
        assertStringIncludes(statusNode.textContent ?? "", "已存为新笔记");

        const openNoteBtn = Array.from(
            env.document.querySelectorAll<HTMLButtonElement>("button"),
        ).find((btn) => btn.textContent?.includes("打开笔记"));
        assertExists(openNoteBtn);

        await act(async () => {
            openNoteBtn.click();
            await flushMicrotasks();
        });

        assertEquals(openedIds, ["doc-new-1"]);
        assertEquals(openState, false);
    } finally {
        await act(() => {
            root.unmount();
        });
        globalThis.fetch = originalFetch;
        env.restore();
    }
});

Deno.test("SaveToNoteDialog: appends to an existing recent note with separator and handles 409 conflict", async () => {
    const env = setupDom();
    const originalFetch = globalThis.fetch;
    const requests: RecordedRequest[] = [];
    let shouldConflict = true;

    const recentNotes: DocumentSummaryDto[] = [
        {
            id: "doc-recent-1",
            title: "周报草稿",
            displayTitle: "周报草稿",
            snippet: "本周进展",
            notebookId: null,
            isFavorite: false,
            isHomeFixed: false,
            homeSortOrder: 0,
            createdAt: 1000,
            updatedAt: 2000,
        },
    ];

    const latestDoc: DocumentDto = {
        ...recentNotes[0],
        body: "已有内容",
        version: 4,
    };

    const updatedDoc: DocumentDto = {
        ...latestDoc,
        body: "已有内容\n\n---\n\n追加的 AI 回复",
        version: 5,
    };

    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string"
            ? input
            : input instanceof URL
            ? input.toString()
            : input.url;
        const method = init?.method ?? "GET";
        const body = typeof init?.body === "string"
            ? JSON.parse(init.body)
            : undefined;
        requests.push({ url, method, body });

        if (
            url === "/api/documents?scope=recent&limit=30" && method === "GET"
        ) {
            return Promise.resolve(
                jsonResponse({
                    status: true,
                    data: { items: recentNotes, nextCursor: null },
                }),
            );
        }
        if (url === "/api/documents/doc-recent-1" && method === "GET") {
            return Promise.resolve(
                jsonResponse({ status: true, data: latestDoc }),
            );
        }
        if (url === "/api/documents/doc-recent-1" && method === "PATCH") {
            if (shouldConflict) {
                shouldConflict = false;
                return Promise.resolve(
                    jsonResponse(
                        { status: false, message: "版本冲突" },
                        409,
                    ),
                );
            }
            return Promise.resolve(
                jsonResponse({ status: true, data: updatedDoc }),
            );
        }
        return Promise.resolve(
            jsonResponse({ status: false, message: "unexpected" }, 500),
        );
    }) as typeof fetch;

    const { createRoot } = await import("react-dom/client");
    const { SaveToNoteDialog } = await import("./SaveToNoteDialog.tsx");
    const { EscapeLayerProvider } = await import(
        "../../components/ui/escape-layer-stack.tsx"
    );

    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createRoot(container);

    const openedIds: string[] = [];

    try {
        await act(async () => {
            root.render(
                <EscapeLayerProvider>
                    <SaveToNoteDialog
                        open
                        onOpenChange={() => {}}
                        content="追加的 AI 回复"
                        onOpenDocument={(id) => openedIds.push(id)}
                    />
                </EscapeLayerProvider>,
            );
            await flushMicrotasks();
        });

        // Switch to "追加到已有笔记" tab
        const appendTab = Array.from(
            env.document.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
        ).find((tab) => tab.textContent?.includes("追加到已有笔记"));
        assertExists(appendTab);

        await act(async () => {
            appendTab.click();
            await flushMicrotasks();
        });

        // Recent notes should be fetched and rendered
        assertEquals(requests[0].url, "/api/documents?scope=recent&limit=30");
        assertStringIncludes(env.document.body.textContent ?? "", "周报草稿");

        // First submit triggers 409 conflict
        const appendSubmit = Array.from(
            env.document.querySelectorAll<HTMLButtonElement>("button"),
        ).find((btn) => btn.textContent?.includes("追加到笔记"));
        assertExists(appendSubmit);

        await act(async () => {
            appendSubmit.click();
            await flushMicrotasks();
        });

        const alertEl = env.document.querySelector('[role="alert"]');
        assertExists(alertEl);
        assertStringIncludes(alertEl.textContent ?? "", "版本冲突");

        // Retry submit succeeds with latest version & separator
        await act(async () => {
            appendSubmit.click();
            await flushMicrotasks();
        });

        const patchRequests = requests.filter((r) => r.method === "PATCH");
        assertEquals(patchRequests.length, 2);
        assertEquals(patchRequests[1].body, {
            version: 4,
            body: "已有内容\n\n---\n\n追加的 AI 回复",
            origin: "manual",
        });

        const statusNode = env.document.querySelector('[role="status"]');
        assertExists(statusNode);
        assertStringIncludes(statusNode.textContent ?? "", "已追加到笔记");

        const openNoteBtn = Array.from(
            env.document.querySelectorAll<HTMLButtonElement>("button"),
        ).find((btn) => btn.textContent?.includes("打开笔记"));
        assertExists(openNoteBtn);

        await act(async () => {
            openNoteBtn.click();
            await flushMicrotasks();
        });
        assertEquals(openedIds, ["doc-recent-1"]);
    } finally {
        await act(() => {
            root.unmount();
        });
        globalThis.fetch = originalFetch;
        env.restore();
    }
});
