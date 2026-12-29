import { test } from "vitest";
import { assertEquals } from "@std/assert";
import type { DocumentPageDto } from "@shared/documents.ts";
import { makeDocumentDto } from "../../testing/helpers.ts";
import { withMounted } from "../../testing/react.ts";
import type {
    MentionedNoteItem,
    NoteMentionFetcher,
} from "./NoteMentionPicker.tsx";
import { setInputValue } from "./test-helpers.ts";

function makeSummary(id: string, title: string, snippet = "") {
    const { body: _b, ...summary } = makeDocumentDto({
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
        const { EscapeLayerProvider } =
            await import("../../components/ui/escape-layer-stack.tsx");
        const requested: string[] = [];
        const fetcher: NoteMentionFetcher = <T,>(path: string) => {
            requested.push(path);
            const page: DocumentPageDto = {
                items: [
                    makeSummary("n1", "周报草稿", "本周完成了…"),
                    makeSummary("n2", "设计文档", "架构图说明"),
                    { ...makeSummary("n3", "私密文档"), isLocked: true, locked: false },
                    { ...makeSummary("n4", "锁定文档"), locked: true },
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
        assertEquals(toggled, [
            {
                id: "n1",
                displayTitle: "周报草稿",
                version: 1,
                snippet: "本周完成了…",
            },
        ]);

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
