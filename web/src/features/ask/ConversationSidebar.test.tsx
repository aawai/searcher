import { readFile } from "node:fs/promises";
import { test } from "vitest";
import { assertEquals, assertStringIncludes } from "@std/assert";
import ReactDOMServer from "react-dom/server";
import { TooltipProvider } from "../../components/ui/tooltip.tsx";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { withMounted } from "../../testing/react.ts";
import { ConversationSidebar } from "./ConversationSidebar.tsx";
import type { AiConversationDto } from "./types.ts";

function makeConversation(
    id: string,
    title: string,
    updatedAt = Date.now(),
): AiConversationDto {
    return {
        id,
        userId: "u-1",
        title,
        historyEnabled: true,
        systemInstruction: null,
        activeLeafMessageId: null,
        createdAt: updatedAt,
        updatedAt,
    };
}

test("ConversationSidebar: renders both context-menu row trigger and accessible dropdown trigger", () => {
    const html = ReactDOMServer.renderToString(
        <TooltipProvider>
            <ConversationSidebar
                history={[makeConversation("c-1", "系统架构讨论")]}
                activeId="c-1"
                drawerOpen={false}
                onDrawerOpenChange={() => {}}
                onSelectConversation={() => {}}
                onNewConversation={() => {}}
                onRenameConversation={() => Promise.resolve()}
                onDeleteConversation={() => Promise.resolve()}
            />
        </TooltipProvider>,
    );

    assertStringIncludes(html, 'data-slot="menu-context-trigger"');
    assertStringIncludes(html, "ask-sidebar__item is-active");
    assertStringIncludes(html, 'aria-label="操作 系统架构讨论"');
    assertStringIncludes(html, "ask-sidebar__item-menu-btn");
    assertStringIncludes(html, "select-none");
});

test("ConversationSidebar: renders streaming pulse indicator for active background stream", () => {
    const html = ReactDOMServer.renderToString(
        <TooltipProvider>
            <ConversationSidebar
                history={[
                    makeConversation("c-1", "生成中会话"),
                    makeConversation("c-2", "空闲会话"),
                ]}
                activeId="c-2"
                streamingConversationId="c-1"
                drawerOpen={false}
                onDrawerOpenChange={() => {}}
                onSelectConversation={() => {}}
                onNewConversation={() => {}}
                onRenameConversation={() => Promise.resolve()}
                onDeleteConversation={() => Promise.resolve()}
            />
        </TooltipProvider>,
    );

    assertStringIncludes(html, 'data-streaming="true"');
    assertStringIncludes(html, "ask-sidebar__streaming-dot");
    assertStringIncludes(html, 'aria-label="正在生成"');
});

test("ConversationSidebar: coarse pointer hides permanent row menu button", async () => {
    const css = await readFile(
        new URL("./ask-workspace.css", import.meta.url), "utf8");
    const coarseBlock = /@media \(pointer: coarse\) \{([\s\S]*?)\n\}/.exec(css);
    assertEquals(Boolean(coarseBlock), true);
    const menuRule =
        /\.ask-sidebar__item :is\(\[data-slot="button"\], \[data-slot="menu-trigger"\]\)\.ask-sidebar__item-menu-btn \{([^}]*)\}/
            .exec(coarseBlock?.[1] ?? "");
    assertEquals(Boolean(menuRule), true);
    assertStringIncludes(menuRule?.[1] ?? "", "opacity: 0;");
});

test("ConversationSidebar: filters out temporary conversations from history list", () => {
    const temp: AiConversationDto = {
        ...makeConversation("c-temp", "临时会话"),
        historyEnabled: false,
    };
    const html = ReactDOMServer.renderToString(
        <TooltipProvider>
            <ConversationSidebar
                history={[temp]}
                activeId={null}
                drawerOpen={false}
                onDrawerOpenChange={() => {}}
                onSelectConversation={() => {}}
                onNewConversation={() => {}}
                onRenameConversation={() => Promise.resolve()}
                onDeleteConversation={() => Promise.resolve()}
            />
        </TooltipProvider>,
    );

    assertEquals(html.includes("临时会话"), false);
    assertStringIncludes(html, "暂无对话");
});

test("ConversationSidebar: .ask-sidebar__item-text fills row width so hover mask never clips short titles", async () => {
    const css = await readFile(
        new URL("./ask-workspace.css", import.meta.url), "utf8");
    const match = /\.ask-sidebar__item-text\s*\{([^}]*)\}/.exec(css);
    assertEquals(Boolean(match), true);
    assertStringIncludes(match?.[1] ?? "", "flex: 1;");
    assertStringIncludes(match?.[1] ?? "", "width: 100%;");
});

test("ConversationSidebar: supports Arrow/Home/End focus nav, F2 rename with Escape focus restore, and Escape clearing search", async () => {
    const now = Date.now();
    const history = [
        makeConversation("c-1", "Alpha", now),
        makeConversation("c-2", "Beta", now - 1000),
        makeConversation("c-3", "Gamma", now - 2000),
    ];

    await withMounted(async (ctx) => {
        const origMatchMedia = globalThis.matchMedia;
        globalThis.matchMedia = ((query: string) => ({
            matches: false,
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
                    <TooltipProvider>
                        <ConversationSidebar
                            history={history}
                            activeId="c-1"
                            drawerOpen={false}
                            onDrawerOpenChange={() => {}}
                            onSelectConversation={() => {}}
                            onNewConversation={() => {}}
                            onRenameConversation={() => Promise.resolve()}
                            onDeleteConversation={() => Promise.resolve()}
                        />
                    </TooltipProvider>
                </EscapeLayerProvider>,
            );
            await ctx.actFlush(() => {}, 10);

            const titles = () =>
                Array.from(
                    ctx.host.querySelectorAll<HTMLButtonElement>(
                        ".ask-sidebar .ask-sidebar__item-title",
                    ),
                );
            const dispatchKey = (el: EventTarget, key: string) => {
                el.dispatchEvent(
                    new ctx.env.win.KeyboardEvent("keydown", {
                        key,
                        bubbles: true,
                        cancelable: true,
                    }) as unknown as Event,
                );
            };

            const buttons = titles();
            assertEquals(buttons.length, 3);
            await ctx.actFlush(() => buttons[0].focus());
            assertEquals(document.activeElement === buttons[0], true);

            await ctx.actFlush(() => dispatchKey(buttons[0], "ArrowDown"));
            assertEquals(document.activeElement === buttons[1], true);

            await ctx.actFlush(() => dispatchKey(buttons[1], "End"));
            assertEquals(document.activeElement === buttons[2], true);

            await ctx.actFlush(() => dispatchKey(buttons[2], "ArrowUp"));
            assertEquals(document.activeElement === buttons[1], true);

            await ctx.actFlush(() => dispatchKey(buttons[1], "Home"));
            assertEquals(document.activeElement === buttons[0], true);

            // F2 enters inline rename on row 1; Escape exits and restores focus to its title button.
            await ctx.actFlush(() => dispatchKey(buttons[1], "F2"), 30);
            const renameInput = ctx.host.querySelector<HTMLInputElement>(
                ".ask-sidebar [data-inline-rename-input]",
            );
            assertEquals(Boolean(renameInput), true);
            await ctx.actFlush(() => dispatchKey(renameInput!, "Escape"), 40);
            assertEquals(
                ctx.host.querySelector(
                    ".ask-sidebar [data-inline-rename-input]",
                ),
                null,
            );
            assertEquals(document.activeElement === titles()[1], true);

            // Non-empty search input clears on Escape.
            const searchInput = ctx.mustQuery<HTMLInputElement>(
                '.ask-sidebar input[data-variant="search"]',
                ctx.host,
            );
            await ctx.actFlush(() => {
                const setter = Object.getOwnPropertyDescriptor(
                    ctx.env.win.HTMLInputElement.prototype,
                    "value",
                )?.set;
                setter?.call(searchInput, "Alp");
                searchInput.dispatchEvent(new Event("input", { bubbles: true }));
            }, 10);
            assertEquals(titles().length, 1);
            await ctx.actFlush(() => dispatchKey(searchInput, "Escape"), 10);
            assertEquals(searchInput.value, "");
            assertEquals(titles().length, 3);
        } finally {
            globalThis.matchMedia = origMatchMedia;
        }
    });
});
