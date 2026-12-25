import { test } from "vitest";
import { assertEquals, assertStringIncludes } from "@std/assert";
import type { DocumentPageDto } from "@shared/documents.ts";
import { makeDocumentDto } from "../../testing/helpers.ts";
import { withMounted } from "../../testing/react.ts";
import type {
    MentionedNoteItem,
    NoteMentionFetcher,
} from "./NoteMentionPicker.tsx";
import { setInputValue } from "./test-helpers.ts";

function makeSummary(id: string, title: string, snippet = "") {
    const { body: _b, version: _v, ...summary } = makeDocumentDto({
        id,
        title,
        displayTitle: title,
        snippet,
        createdAt: 1,
        updatedAt: 2,
    });
    return summary;
}

test("NoteMentionPicker: renders trigger button, loads recent notes, toggles and searches", async () => {
    await withMounted(async (ctx) => {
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

        const toggled: MentionedNoteItem[] = [];
        await ctx.render(
            <EscapeLayerProvider>
                <NoteMentionPicker
                    selectedNotes={[]}
                    onToggleNote={(note) => toggled.push(note)}
                    defaultOpen
                    fetcher={fetcher}
                />
            </EscapeLayerProvider>,
        );
        await ctx.actFlush(() => {}, 30);

        ctx.mustQuery('button[aria-label="引用文档"]', ctx.host);
        assertEquals(
            requested.includes("/api/documents?scope=recent&limit=8"),
            true,
        );

        const options = ctx.document.querySelectorAll('[role="option"]');
        assertEquals(options.length, 2);

        await ctx.actFlush(() => {
            (options[0] as unknown as HTMLButtonElement).click();
        });
        assertEquals(toggled, [{
            id: "n1",
            displayTitle: "周报草稿",
            snippet: "本周完成了…",
        }]);

        const searchInput = ctx.mustQuery<HTMLInputElement>(
            'input[type="search"]',
        );
        await ctx.actFlush(() => {
            setInputValue(searchInput, "架构", ctx.env.win);
            searchInput.dispatchEvent(
                new ctx.env.win.KeyboardEvent("keyup", {
                    bubbles: true,
                    key: "构",
                }) as unknown as Event,
            );
        });
        await ctx.actFlush(() => {}, 260);

        assertEquals(
            requested.some((url) => url.startsWith("/api/documents/search?q=")),
            true,
        );
    });
});

test("NoteMentionPicker helpers: truncate, format structured context, and fetch capped bodies", async () => {
    const {
        fetchMentionedNoteBodies,
        formatMentionedNotesMessage,
        MAX_MENTION_NOTE_CHARS,
        MAX_MENTIONED_NOTES,
        truncateNoteBody,
    } = await import("./NoteMentionPicker.tsx");

    assertEquals(truncateNoteBody("短正文", 10), {
        text: "短正文",
        truncated: false,
    });
    const long = truncateNoteBody("A".repeat(MAX_MENTION_NOTE_CHARS + 500));
    assertEquals(long.text.length, MAX_MENTION_NOTE_CHARS);
    assertEquals(long.truncated, true);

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
    for (
        const fragment of [
            "<referenced_notes>",
            "[引用笔记 1] 架构笔记",
            "第一段内容",
            "[引用笔记 2] 长文笔记",
            `[内容已截断，仅包含前 ${MAX_MENTION_NOTE_CHARS} 字符]`,
            "</referenced_notes>\n\n请对比这两篇笔记",
        ]
    ) {
        assertStringIncludes(formatted, fragment);
    }

    const requestedPaths: string[] = [];
    const fetcher: NoteMentionFetcher = <T,>(path: string) => {
        requestedPaths.push(path);
        const id = path.split("/").pop() ?? "";
        return Promise.resolve(
            makeDocumentDto({
                id,
                title: `标题-${id}`,
                displayTitle: `标题-${id}`,
                body: id === "doc-2" ? "X".repeat(200) : `正文-${id}`,
            }) as T,
        );
    };
    const resolved = await fetchMentionedNoteBodies(
        [
            { id: "doc-1", displayTitle: "一" },
            { id: "doc-2", displayTitle: "二" },
            { id: "doc-3", displayTitle: "三" },
            { id: "doc-4", displayTitle: "四" },
        ],
        fetcher,
        50,
    );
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
