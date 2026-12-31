import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { withMounted } from "../../testing/react.ts";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import {
    ConversationMapRail,
    MAP_HOVER_CLOSE_DELAY_MS,
    MAP_HOVER_OPEN_DELAY_MS,
} from "./ConversationMap.tsx";
import type { ConversationMapTurn } from "./conversation-map.ts";

const TURNS: readonly ConversationMapTurn[] = [
    {
        index: 1,
        userMessageId: "u-1",
        assistantMessageId: "a-1",
        preview: "第一轮提问",
        branchCount: 1,
        branchIndex: 1,
        status: "complete",
    },
    {
        index: 2,
        userMessageId: "u-2",
        assistantMessageId: "a-2",
        preview: "第二轮提问",
        branchCount: 1,
        branchIndex: 1,
        status: "complete",
    },
    {
        index: 3,
        userMessageId: "u-3",
        assistantMessageId: "a-3",
        preview: "第三轮提问",
        branchCount: 1,
        branchIndex: 1,
        status: "complete",
    },
    {
        index: 4,
        userMessageId: "u-4",
        assistantMessageId: "a-4",
        preview: "第四轮提问",
        branchCount: 1,
        branchIndex: 1,
        status: "complete",
    },
];

test("短对话不展示目录", () => withMounted(async (ctx) => {
    await ctx.render(
        <EscapeLayerProvider>
            <ConversationMapRail turns={TURNS.slice(0, 2)} activeTurnId="u-2" onSelectTurn={() => {}} />
        </EscapeLayerProvider>,
    );
    assertEquals(ctx.host.querySelector(".ask-map-rail"), null);
}));

test("ConversationMapRail (Scheme A): clicking closed active tick pins open without flash, and clicking inactive tick jumps silently", async () => {
    await withMounted(async (ctx) => {
        const selected: string[] = [];

        await ctx.render(
            <EscapeLayerProvider>
                <ConversationMapRail
                    conversationId="conv-1"
                    turns={TURNS}
                    activeTurnId="u-2"
                    onSelectTurn={(id) => selected.push(id)}
                />
            </EscapeLayerProvider>,
        );
        await ctx.actFlush(() => {}, 10);

        assertEquals(ctx.host.querySelector(".ask-map-popover"), null);

        const ticks = Array.from(
            ctx.host.querySelectorAll<HTMLButtonElement>(".ask-map-rail__tick"),
        );
        assertEquals(ticks.length, TURNS.length);

        // Pointer click on INACTIVE tick while closed: jumps silently, does NOT flash popover open
        await ctx.actFlush(() => {
            ticks[0].dispatchEvent(
                new ctx.env.win.MouseEvent("mousedown", {
                    bubbles: true,
                }) as unknown as Event,
            );
            ticks[0].focus();
            ticks[0].click();
        }, 20);
        assertEquals(selected, ["u-1"]);
        assertEquals(ctx.host.querySelector(".ask-map-popover"), null);

        // Pointer click on ACTIVE tick while closed: opens & pins directory (no flash-close)
        await ctx.actFlush(() => {
            ticks[1].dispatchEvent(
                new ctx.env.win.MouseEvent("mousedown", {
                    bubbles: true,
                }) as unknown as Event,
            );
            ticks[1].focus();
            ticks[1].click();
        }, 20);
        assertEquals(selected, ["u-1"]);
        const popover = ctx.host.querySelector(".ask-map-popover");
        assertEquals(Boolean(popover), true);

        // Clicking multiple items inside directory keeps it open for continuous browsing
        const items = Array.from(
            ctx.host.querySelectorAll<HTMLButtonElement>(".ask-map-item"),
        );
        await ctx.actFlush(() => {
            items[0].click();
            items[2].click();
        }, 20);
        assertEquals(selected, ["u-1", "u-1", "u-3"]);
        assertEquals(Boolean(ctx.host.querySelector(".ask-map-popover")), true);

        await ctx.render(
            <EscapeLayerProvider>
                <ConversationMapRail
                    conversationId="conv-1"
                    turns={TURNS}
                    activeTurnId="u-3"
                    onSelectTurn={(id) => selected.push(id)}
                />
            </EscapeLayerProvider>,
        );
        const back = ctx.mustQuery<HTMLButtonElement>(".ask-map-popover button:not(.ask-map-item)");
        await ctx.actFlush(() => back.click());
        assertEquals(selected.at(-1), "u-2");

        await ctx.render(
            <EscapeLayerProvider>
                <ConversationMapRail
                    conversationId="conv-1"
                    turns={TURNS}
                    activeTurnId="u-2"
                    onSelectTurn={(id) => selected.push(id)}
                />
            </EscapeLayerProvider>,
        );
        // Escape closes pinned directory
        await ctx.actFlush(() => {
            document.dispatchEvent(
                new ctx.env.win.KeyboardEvent("keydown", {
                    key: "Escape",
                    bubbles: true,
                }) as unknown as Event,
            );
        }, 20);
        assertEquals(ctx.host.querySelector(".ask-map-popover"), null);

        // Re-pin by clicking active tick, then close via outside pointerdown
        await ctx.actFlush(() => {
            ticks[1].dispatchEvent(
                new ctx.env.win.MouseEvent("mousedown", {
                    bubbles: true,
                }) as unknown as Event,
            );
            ticks[1].focus();
            ticks[1].click();
        }, 20);
        assertEquals(Boolean(ctx.host.querySelector(".ask-map-popover")), true);

        await ctx.actFlush(() => {
            document.body.dispatchEvent(
                new ctx.env.win.Event("pointerdown", {
                    bubbles: true,
                }) as unknown as Event,
            );
        }, 20);
        assertEquals(ctx.host.querySelector(".ask-map-popover"), null);
    });
});

test("ConversationMapRail: keyboard focus opens popover, hover uses intent delay, and conversationId switch resets open state", async () => {
    await withMounted(async (ctx) => {
        await ctx.render(
            <EscapeLayerProvider>
                <ConversationMapRail
                    conversationId="conv-1"
                    turns={TURNS}
                    activeTurnId="u-2"
                    onSelectTurn={() => {}}
                />
            </EscapeLayerProvider>,
        );
        await ctx.actFlush(() => {}, 10);

        const nav = ctx.mustQuery<HTMLElement>(".ask-map-rail", ctx.host);
        const firstTick = ctx.mustQuery<HTMLButtonElement>(
            ".ask-map-rail__tick",
            ctx.host,
        );

        // Keyboard focus (without prior pointerdown) opens directory immediately
        await ctx.actFlush(() => {
            firstTick.focus();
        }, 20);
        assertEquals(Boolean(ctx.host.querySelector(".ask-map-popover")), true);

        // Blur outside nav closes keyboard-opened directory
        await ctx.actFlush(() => {
            firstTick.blur();
        }, 20);
        assertEquals(ctx.host.querySelector(".ask-map-popover"), null);

        // Hover intent: does NOT open immediately at 20ms, opens after MAP_HOVER_OPEN_DELAY_MS
        await ctx.actFlush(() => {
            nav.dispatchEvent(
                new ctx.env.win.MouseEvent("mouseover", {
                    bubbles: true,
                }) as unknown as Event,
            );
        }, 20);
        assertEquals(ctx.host.querySelector(".ask-map-popover"), null);

        await ctx.actFlush(() => {}, MAP_HOVER_OPEN_DELAY_MS + 40);
        assertEquals(Boolean(ctx.host.querySelector(".ask-map-popover")), true);

        // Switching conversation resets open state immediately
        await ctx.render(
            <EscapeLayerProvider>
                <ConversationMapRail
                    conversationId="conv-2"
                    turns={TURNS}
                    activeTurnId="u-1"
                    onSelectTurn={() => {}}
                />
            </EscapeLayerProvider>,
        );
        await ctx.actFlush(() => {}, 20);
        assertEquals(ctx.host.querySelector(".ask-map-popover"), null);

        // Hover open again, then mouse leave closes after MAP_HOVER_CLOSE_DELAY_MS
        await ctx.actFlush(() => {
            nav.dispatchEvent(
                new ctx.env.win.MouseEvent("mouseover", {
                    bubbles: true,
                }) as unknown as Event,
            );
        }, MAP_HOVER_OPEN_DELAY_MS + 40);
        assertEquals(Boolean(ctx.host.querySelector(".ask-map-popover")), true);

        await ctx.actFlush(() => {
            nav.dispatchEvent(
                new ctx.env.win.MouseEvent("mouseout", {
                    bubbles: true,
                }) as unknown as Event,
            );
        }, MAP_HOVER_CLOSE_DELAY_MS + 40);
        assertEquals(ctx.host.querySelector(".ask-map-popover"), null);
    });
});

test("地图标出收藏轮次并提供回答摘要", async () => {
    await withMounted(async (ctx) => {
        await ctx.render(
            <EscapeLayerProvider>
                <ConversationMapRail
                    turns={[
                        { ...TURNS[0], favorite: true, conclusion: "已批准" },
                        ...TURNS.slice(1),
                    ]}
                    activeTurnId="u-1"
                    onSelectTurn={() => {}}
                />
            </EscapeLayerProvider>,
        );
        const tick = ctx.host.querySelector<HTMLButtonElement>(
            ".ask-map-rail__tick[data-favorite]",
        )!;
        await ctx.actFlush(() => tick.click());
        const option = ctx.host.querySelector('[data-turn-id="u-1"]')!;
        assertEquals(
            option.querySelector('[aria-label="已收藏"]') !== null,
            true,
        );
        assertEquals(
            option.querySelector(".ask-map-conclusion")?.textContent,
            "已批准",
        );
    });
});
