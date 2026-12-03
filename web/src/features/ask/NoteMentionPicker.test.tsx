import { assertEquals, assertStringIncludes } from "@std/assert";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { DocumentDto, DocumentPageDto } from "@shared/documents.ts";
import type {
    MentionedNoteItem,
    NoteMentionFetcher,
} from "./NoteMentionPicker.tsx";

function setupDom() {
    const win = new Window();
    const props = [
        "window",
        "document",
        "navigator",
        "HTMLElement",
        "SVGElement",
        "HTMLDivElement",
        "HTMLButtonElement",
        "HTMLInputElement",
        "DocumentFragment",
        "Element",
        "Node",
        "Event",
        "CustomEvent",
        "MouseEvent",
        "KeyboardEvent",
        "PointerEvent",
        "ResizeObserver",
        "MutationObserver",
        "getComputedStyle",
        "requestAnimationFrame",
        "cancelAnimationFrame",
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
        window: win,
        document: win.document,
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
            void win.close();
        },
    };
}

function makeSummary(id: string, title: string, snippet = "") {
    return {
        id,
        title,
        displayTitle: title,
        snippet,
        notebookId: null,
        isFavorite: false,
        isHomeFixed: false,
        homeSortOrder: 0,
        createdAt: 1,
        updatedAt: 2,
    };
}

Deno.test("NoteMentionPicker: renders trigger button, loads recent notes, toggles and searches", async () => {
    const dom = setupDom();
    const { NoteMentionPicker } = await import("./NoteMentionPicker.tsx");
    const { EscapeLayerProvider } = await import(
        "../../components/ui/escape-layer-stack.tsx"
    );
    const requested: string[] = [];
    const fetcher: NoteMentionFetcher = <T,>(path: string) => {
        requested.push(path);
        const page: DocumentPageDto = {
            items: [
                makeSummary("n1", "周报草稿", "本周完成了…"),
                makeSummary("n2", "设计文档", "架构图说明"),
            ],
            nextCursor: null,
        };
        return Promise.resolve(page as T);
    };

    try {
        const container = dom.document.createElement("div");
        dom.document.body.appendChild(container);
        const root = createRoot(container as unknown as Element);

        const toggled: MentionedNoteItem[] = [];
        await act(() => {
            root.render(
                <EscapeLayerProvider>
                    <NoteMentionPicker
                        selectedNotes={[]}
                        onToggleNote={(note) => toggled.push(note)}
                        defaultOpen
                        fetcher={fetcher}
                    />
                </EscapeLayerProvider>,
            );
        });
        await act(async () => {
            await new Promise((r) => setTimeout(r, 30));
        });

        try {
            const trigger = container.querySelector(
                'button[aria-label="引用笔记"]',
            ) as HTMLButtonElement | null;
            assertEquals(trigger !== null, true);

            assertEquals(
                requested.includes("/api/documents?scope=recent&limit=8"),
                true,
            );

            const options = dom.document.querySelectorAll('[role="option"]');
            assertEquals(options.length, 2);

            await act(() => {
                (options[0] as unknown as HTMLButtonElement).click();
            });
            assertEquals(toggled.length, 1);
            assertEquals(toggled[0].id, "n1");
            assertEquals(toggled[0].displayTitle, "周报草稿");

            // Test search endpoint when typing a query
            const searchInput = dom.document.querySelector(
                'input[type="search"]',
            ) as unknown as HTMLInputElement | null;
            assertEquals(searchInput !== null, true);

            await act(() => {
                const setter = Object.getOwnPropertyDescriptor(
                    dom.window.HTMLInputElement.prototype,
                    "value",
                )?.set;
                setter?.call(searchInput, "架构");
                searchInput!.dispatchEvent(
                    new dom.window.Event("input", {
                        bubbles: true,
                    }) as unknown as Event,
                );
                searchInput!.dispatchEvent(
                    new dom.window.KeyboardEvent("keyup", {
                        bubbles: true,
                        key: "构",
                    }) as unknown as Event,
                );
            });
            await act(async () => {
                await new Promise((r) => setTimeout(r, 260));
            });

            assertEquals(
                requested.some((url) =>
                    url.startsWith("/api/documents/search?q=")
                ),
                true,
            );
        } finally {
            await act(() => {
                root.unmount();
            });
        }
    } finally {
        dom.restore();
    }
});

Deno.test("NoteMentionPicker helpers: truncateNoteBody caps at MAX_MENTION_NOTE_CHARS", async () => {
    const { MAX_MENTION_NOTE_CHARS, truncateNoteBody } = await import(
        "./NoteMentionPicker.tsx"
    );
    const short = truncateNoteBody("短正文", 10);
    assertEquals(short, { text: "短正文", truncated: false });

    const long = truncateNoteBody("A".repeat(MAX_MENTION_NOTE_CHARS + 500));
    assertEquals(long.text.length, MAX_MENTION_NOTE_CHARS);
    assertEquals(long.truncated, true);
});

Deno.test("NoteMentionPicker helpers: formatMentionedNotesMessage wraps structured context", async () => {
    const { formatMentionedNotesMessage, MAX_MENTION_NOTE_CHARS } =
        await import("./NoteMentionPicker.tsx");
    assertEquals(formatMentionedNotesMessage([], "  你好  "), "你好");

    const formatted = formatMentionedNotesMessage(
        [
            {
                id: "n1",
                title: "架构笔记",
                body: "第一段内容",
                truncated: false,
            },
            {
                id: "n2",
                title: "长文笔记",
                body: "部分正文",
                truncated: true,
            },
        ],
        "请对比这两篇笔记",
    );

    assertStringIncludes(formatted, "<referenced_notes>");
    assertStringIncludes(formatted, "[引用笔记 1] 架构笔记");
    assertStringIncludes(formatted, "第一段内容");
    assertStringIncludes(formatted, "[引用笔记 2] 长文笔记");
    assertStringIncludes(
        formatted,
        `[内容已截断，仅包含前 ${MAX_MENTION_NOTE_CHARS} 字符]`,
    );
    assertStringIncludes(formatted, "</referenced_notes>\n\n请对比这两篇笔记");
});

Deno.test("NoteMentionPicker helpers: fetchMentionedNoteBodies caps at 3 notes and truncates", async () => {
    const { fetchMentionedNoteBodies, MAX_MENTIONED_NOTES } = await import(
        "./NoteMentionPicker.tsx"
    );
    const requestedPaths: string[] = [];
    const fetcher: NoteMentionFetcher = <T,>(path: string) => {
        requestedPaths.push(path);
        const id = path.split("/").pop() ?? "";
        const doc: DocumentDto = {
            ...makeSummary(id, `标题-${id}`),
            body: id === "doc-2" ? "X".repeat(200) : `正文-${id}`,
            version: 1,
        };
        return Promise.resolve(doc as T);
    };

    const fourNotes: MentionedNoteItem[] = [
        { id: "doc-1", displayTitle: "一" },
        { id: "doc-2", displayTitle: "二" },
        { id: "doc-3", displayTitle: "三" },
        { id: "doc-4", displayTitle: "四" },
    ];

    const resolved = await fetchMentionedNoteBodies(fourNotes, fetcher, 50);
    assertEquals(resolved.length, MAX_MENTIONED_NOTES);
    assertEquals(requestedPaths, [
        "/api/documents/doc-1",
        "/api/documents/doc-2",
        "/api/documents/doc-3",
    ]);
    assertEquals(resolved[0].truncated, false);
    assertEquals(resolved[1].truncated, true);
    assertEquals(resolved[1].body.length, 50);
});
