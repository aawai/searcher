import { test } from "vitest";
import { useState } from "react";
import { assertEquals, assertStringIncludes } from "@std/assert";
import { withMounted } from "../../testing/react.ts";
import {
    EscapeLayerProvider,
    useEscapeLayer,
} from "../../components/ui/escape-layer-stack.tsx";
import {
    buildHighlightedSnippet,
    ConversationInlineSearch,
    SEARCH_HOVER_CLOSE_DELAY_MS,
    SEARCH_HOVER_OPEN_DELAY_MS,
} from "./ConversationInlineSearch.tsx";
import { makeAiMessage, setInputValue } from "./test-helpers.ts";
import type { AiMessageDto } from "./types.ts";

const MESSAGES: AiMessageDto[] = [
    makeAiMessage({
        id: "m-1",
        role: "user",
        content: "请对比 TeamViewer 和 RustDesk 的远程桌面延时",
        createdAt: 1000,
    }),
    makeAiMessage({
        id: "m-2",
        role: "assistant",
        content: "远程桌面方案中，Parsec 和 RustDesk 各有优势。",
        createdAt: 2000,
    }),
    makeAiMessage({
        id: "m-3",
        role: "user",
        content: "今天深圳天气如何？",
        createdAt: 3000,
    }),
];

function Harness({
    initialOpen = false,
    conversationId = "conv-1",
    messages = MESSAGES,
    onSelectMessage,
    onHostEscape,
}: {
    initialOpen?: boolean;
    conversationId?: string | null;
    messages?: AiMessageDto[];
    onSelectMessage: (id: string) => void;
    onHostEscape?: () => void;
}) {
    const [open, setOpen] = useState(initialOpen);
    useEscapeLayer(true, () => onHostEscape?.(), "host");

    return (
        <ConversationInlineSearch
            open={open}
            onOpenChange={setOpen}
            conversationId={conversationId}
            messages={messages}
            onSelectMessage={onSelectMessage}
        />
    );
}

test("buildHighlightedSnippet: highlights matched substring cleanly", () => {
    const snippet = buildHighlightedSnippet(
        "文档主要总结了远程桌面、内网穿透和虚拟组网的经验。",
        "远程桌面",
    );
    assertEquals(snippet.match, "远程桌面");
    assertEquals(snippet.before, "文档主要总结了");
    assertStringIncludes(snippet.after, "内网穿透");
});

test("ConversationInlineSearch: hover-intent expands on mouse enter and collapses on mouse leave when idle", async () => {
    await withMounted(async (ctx) => {
        const originalMatchMedia = globalThis.matchMedia;
        globalThis.matchMedia = ((query: string) => ({
            matches: query.includes("hover: hover"),
            media: query,
            onchange: null,
            addListener: () => {},
            removeListener: () => {},
            addEventListener: () => {},
            removeEventListener: () => {},
            dispatchEvent: () => false,
        })) as unknown as typeof globalThis.matchMedia;

        try {
            await ctx.render(
                <EscapeLayerProvider>
                    <Harness onSelectMessage={() => {}} />
                </EscapeLayerProvider>,
            );
            await ctx.actFlush(() => {}, 10);

            const root = ctx.mustQuery<HTMLDivElement>(
                ".ask-inline-search",
                ctx.host,
            );
            assertEquals(root.dataset.expanded, undefined);

            await ctx.actFlush(() => {
                root.dispatchEvent(
                    new ctx.env.win.MouseEvent("mouseover", {
                        bubbles: true,
                    }) as unknown as Event,
                );
            }, SEARCH_HOVER_OPEN_DELAY_MS + 40);

            assertEquals(root.dataset.expanded, "true");
            assertEquals(root.dataset.open, undefined);

            await ctx.actFlush(() => {
                root.dispatchEvent(
                    new ctx.env.win.MouseEvent("mouseout", {
                        bubbles: true,
                    }) as unknown as Event,
                );
            }, SEARCH_HOVER_CLOSE_DELAY_MS + 40);

            assertEquals(root.dataset.expanded, undefined);
        } finally {
            globalThis.matchMedia = originalMatchMedia;
        }
    });
});

test("ConversationInlineSearch: filters matches, highlights snippets, steps via Enter/Shift+Enter, folds dropdown on click, and closes on Escape without hitting host", async () => {
    await withMounted(async (ctx) => {
        const selected: string[] = [];
        let hostEscaped = 0;

        await ctx.render(
            <EscapeLayerProvider>
                <Harness
                    initialOpen
                    onSelectMessage={(id) => selected.push(id)}
                    onHostEscape={() => {
                        hostEscaped += 1;
                    }}
                />
            </EscapeLayerProvider>,
        );
        await ctx.actFlush(() => {}, 40);

        const root = ctx.mustQuery<HTMLDivElement>(
            ".ask-inline-search",
            ctx.host,
        );
        const input = ctx.mustQuery<HTMLInputElement>(
            'input[aria-label="搜索当前对话消息"]',
            ctx.host,
        );

        await ctx.actFlush(() => {
            setInputValue(input, "远程桌面", ctx.env.win);
        }, 20);

        const count = ctx.mustQuery(".ask-inline-search__count", ctx.host);
        assertEquals(count.textContent, "1/2");

        const highlights = ctx.host.querySelectorAll(
            "mark.ask-search-highlight",
        );
        assertEquals(highlights.length, 2);
        assertEquals(highlights[0].textContent, "远程桌面");

        // Enter jumps to first match, second Enter jumps to second match, Shift+Enter jumps back
        await ctx.actFlush(() => {
            input.dispatchEvent(
                new ctx.env.win.KeyboardEvent("keydown", {
                    key: "Enter",
                    bubbles: true,
                }) as unknown as Event,
            );
        }, 10);
        assertEquals(selected, ["m-1"]);

        await ctx.actFlush(() => {
            input.dispatchEvent(
                new ctx.env.win.KeyboardEvent("keydown", {
                    key: "Enter",
                    bubbles: true,
                }) as unknown as Event,
            );
        }, 10);
        assertEquals(selected, ["m-1", "m-2"]);
        assertEquals(count.textContent, "2/2");

        await ctx.actFlush(() => {
            input.dispatchEvent(
                new ctx.env.win.KeyboardEvent("keydown", {
                    key: "Enter",
                    shiftKey: true,
                    bubbles: true,
                }) as unknown as Event,
            );
        }, 10);
        assertEquals(selected, ["m-1", "m-2", "m-1"]);
        assertEquals(count.textContent, "1/2");

        // Clicking a result selects it and folds the dropdown while keeping search open
        const options = ctx.host.querySelectorAll<HTMLButtonElement>(
            ".ask-search-result",
        );
        assertEquals(options.length, 2);
        await ctx.actFlush(() => {
            options[1].click();
        }, 10);
        assertEquals(selected, ["m-1", "m-2", "m-1", "m-2"]);
        assertEquals(
            ctx.host.querySelector(".ask-inline-search__results-panel"),
            null,
        );
        assertEquals(root.dataset.open, "true");

        // Escape closes inline search without triggering the outer host Escape layer
        await ctx.actFlush(() => {
            document.dispatchEvent(
                new ctx.env.win.KeyboardEvent("keydown", {
                    key: "Escape",
                    bubbles: true,
                }) as unknown as Event,
            );
        }, 20);
        assertEquals(root.dataset.open, undefined);
        assertEquals(hostEscaped, 0);
    });
});

test("ConversationInlineSearch: switching conversation resets query and closes search", async () => {
    await withMounted(async (ctx) => {
        function SwitchableHarness() {
            const [convId, setConvId] = useState("conv-1");
            const [open, setOpen] = useState(true);
            return (
                <>
                    <button
                        type="button"
                        className="switch-conv"
                        onClick={() => setConvId("conv-2")}
                    >
                        switch
                    </button>
                    <ConversationInlineSearch
                        open={open}
                        onOpenChange={setOpen}
                        conversationId={convId}
                        messages={MESSAGES}
                        onSelectMessage={() => {}}
                    />
                </>
            );
        }

        await ctx.render(
            <EscapeLayerProvider>
                <SwitchableHarness />
            </EscapeLayerProvider>,
        );
        await ctx.actFlush(() => {}, 40);

        const input = ctx.mustQuery<HTMLInputElement>(
            'input[aria-label="搜索当前对话消息"]',
            ctx.host,
        );
        await ctx.actFlush(() => {
            setInputValue(input, "RustDesk", ctx.env.win);
        }, 10);
        assertEquals(input.value, "RustDesk");

        const switchBtn = ctx.mustQuery<HTMLButtonElement>(
            ".switch-conv",
            ctx.host,
        );
        await ctx.actFlush(() => {
            switchBtn.click();
        }, 20);

        const root = ctx.mustQuery<HTMLDivElement>(
            ".ask-inline-search",
            ctx.host,
        );
        assertEquals(root.dataset.open, undefined);
        assertEquals(input.value, "");
    });
});

test("ConversationInlineSearch: defers empty-search close on sibling pointerdown inside .ask-header__right so sibling clicks fire", async () => {
    await withMounted(async (ctx) => {
        let siblingClicks = 0;
        await ctx.render(
            <EscapeLayerProvider>
                <div className="ask-header__right">
                    <button
                        type="button"
                        className="sibling-action"
                        onClick={() => {
                            siblingClicks += 1;
                        }}
                    >
                        sibling
                    </button>
                    <Harness
                        initialOpen
                        onSelectMessage={() => {}}
                    />
                </div>
            </EscapeLayerProvider>,
        );
        await ctx.actFlush(() => {}, 40);

        const root = ctx.mustQuery<HTMLDivElement>(
            ".ask-inline-search",
            ctx.host,
        );
        const sibling = ctx.mustQuery<HTMLButtonElement>(
            ".sibling-action",
            ctx.host,
        );
        assertEquals(root.dataset.open, "true");

        // pointerdown on sibling inside .ask-header__right must NOT close search immediately
        await ctx.actFlush(() => {
            sibling.dispatchEvent(
                new ctx.env.win.Event("pointerdown", {
                    bubbles: true,
                }) as unknown as Event,
            );
        }, 5);
        assertEquals(root.dataset.open, "true");

        // pointerup + click on sibling fires its handler, then empty search closes
        await ctx.actFlush(() => {
            sibling.dispatchEvent(
                new ctx.env.win.Event("pointerup", {
                    bubbles: true,
                }) as unknown as Event,
            );
            sibling.click();
        }, 20);

        assertEquals(siblingClicks, 1);
        assertEquals(root.dataset.open, undefined);
    });
});

test("等待完整对话后才匹配，摘要与匹配都不含引用和推理", async () => {
    const messages = [
        makeAiMessage({ id: "u", role: "user", content: "<referenced_notes>\n[引用笔记 1] 文件\n私密\n</referenced_notes>\n公开问题" }),
        makeAiMessage({ id: "a", role: "assistant", content: "<think>私密</think>公开回答" }),
        makeAiMessage({ id: "redacted", role: "user", content: "私密内容", projection: "" }),
    ];
    await withMounted(async (ctx) => {
        const render = (status?: string) => ctx.render(
            <EscapeLayerProvider>
                <ConversationInlineSearch open status={status} messages={messages}
                    onOpenChange={() => {}} onSelectMessage={() => {}} />
            </EscapeLayerProvider>,
        );
        await render("加载中");
        await ctx.actFlush(() => {}, 40);
        const input = ctx.mustQuery<HTMLInputElement>("input");
        await ctx.actFlush(() => setInputValue(input, "公开", ctx.env.win));
        assertStringIncludes(ctx.host.textContent ?? "", "加载中");
        assertEquals(ctx.host.textContent?.includes("无匹配消息"), false);
        assertEquals(ctx.host.querySelectorAll('[role="option"]').length, 0);
        await render();
        assertEquals(ctx.host.querySelectorAll('[role="option"]').length, 2);
        assertEquals(ctx.host.textContent?.includes("私密"), false);
        await ctx.actFlush(() => setInputValue(input, "私密", ctx.env.win));
        assertStringIncludes(ctx.host.textContent ?? "", "无匹配消息");
    });
});
