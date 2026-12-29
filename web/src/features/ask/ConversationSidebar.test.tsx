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
        new URL("./ask-workspace.css", import.meta.url),
        "utf8",
    );
    const coarseBlock = /@media \(pointer: coarse\) \{([\s\S]*?)\n\}/.exec(css);
    assertEquals(Boolean(coarseBlock), true);
    const menuRule =
        /\.ask-sidebar__item :is\(\[data-slot="button"\], \[data-slot="menu-trigger"\]\)\.ask-sidebar__item-menu-btn \{([^}]*)\}/.exec(
            coarseBlock?.[1] ?? "",
        );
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
        new URL("./ask-workspace.css", import.meta.url),
        "utf8",
    );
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
                searchInput.dispatchEvent(
                    new Event("input", { bubbles: true }),
                );
            }, 10);
            assertEquals(
                ctx.host
                    .querySelector(".ask-history-hits")
                    ?.getAttribute("aria-busy"),
                "true",
            );
            await ctx.actFlush(() => dispatchKey(searchInput, "Escape"), 10);
            assertEquals(searchInput.value, "");
            assertEquals(titles().length, 3);
        } finally {
            globalThis.matchMedia = origMatchMedia;
        }
    });
});

test("历史抽屉按归属、归档和最近关闭分组，正文命中只请求定位", async () => {
    const { createAgent } = await import("@ui-sdk/react/agent");
    await withMounted(async (ctx) => {
        const locations: string[][] = [];
        const old = globalThis.fetch;
        const calls: string[] = [];
        globalThis.fetch = (url) => {
            calls.push(String(url));
            return Promise.resolve(
                Response.json({
                    status: true,
                    data: {
                        total: 1,
                        items: [
                            {
                                conversationId: "old",
                                messageId: "branch",
                                title: "归档标题",
                                snippet: "查找交接正文",
                                role: "assistant",
                                createdAt: 1,
                            },
                        ],
                        nextCursor: null,
                    },
                }),
            );
        };
        try {
            const agent = createAgent();
            await ctx.render(
                <EscapeLayerProvider>
                    <TooltipProvider>
                        <ConversationSidebar
                            history={[
                                {
                                    ...makeConversation("old", "归档标题"),
                                    archivedAt: 1,
                                    closedAt: 8,
                                },
                                {
                                    ...makeConversation("new", "最近标题"),
                                    pinnedAt: 4,
                                    spaceId: "s",
                                },
                                {
                                    ...makeConversation("gone", "已删标题"),
                                    deletedAt: 3,
                                    closedAt: 9,
                                },
                            ]}
                            spaceNames={new Map([["s", "工作区"]])}
                            activeId={null}
                            drawerOpen={false}
                            onDrawerOpenChange={() => {}}
                            onSelectConversation={(id) => locations.push([id])}
                            onLocateMessage={(id, message) =>
                                locations.push([id, message])
                            }
                            onNewConversation={() => {}}
                            onRenameConversation={async () => {}}
                            onDeleteConversation={async () => {}}
                        />
                    </TooltipProvider>
                </EscapeLayerProvider>,
            );
            assertEquals(ctx.host.textContent?.includes("工作区"), true);
            assertEquals(ctx.host.textContent?.includes("归档标题"), false);
            const select = ctx.host.querySelector<HTMLSelectElement>(
                '[aria-label="历史分类"]',
            )!;
            await ctx.actFlush(() => {
                select.value = "closed";
                select.dispatchEvent(new Event("change", { bubbles: true }));
            });
            assertEquals(ctx.host.textContent?.includes("归档标题"), true);
            assertEquals(ctx.host.textContent?.includes("已删标题"), false);
            assertEquals(
                agent
                    .snapshot()
                    .some((entry) => entry.label === "搜索历史对话"),
                true,
            );
            let operation!: Promise<{
                ok: boolean;
                error?: { message: string };
            }>;
            await ctx.actFlush(() => {
                operation = agent.act({
                    steps: [
                        {
                            ref: agent
                                .snapshot()
                                .find(
                                    (entry) =>
                                        entry.label === "搜索历史对话" &&
                                        entry.component === "input",
                                )!.ref,
                            action: "setValue",
                            args: ["交接"],
                        },
                    ],
                });
            });
            const result = await operation;
            assertEquals(result.ok, true, result.error?.message);
            await ctx.actFlush(() => {}, 240);
            assertEquals(calls.length, 1);
            assertStringIncludes(calls[0], "view=closed");
            const hit =
                ctx.host.querySelector<HTMLButtonElement>(".ask-history-hit")!;
            assertEquals(hit.querySelector("mark")?.textContent, "交接");
            await ctx.actFlush(() => hit.click());
            assertEquals(locations, [["old", "branch"]]);
        } finally {
            globalThis.fetch = old;
        }
    });
});

test("长历史：直接进入旧对话仍可定位，键盘跨页不跳过、不重复、不切换分支", () =>
    withMounted(async (ctx) => {
        const now = Date.now();
        const rows = Array.from({ length: 127 }, (_, index) =>
            makeConversation("c-" + index, "Line " + index, now - index),
        );
        const opened: string[] = [];
        await ctx.render(
            <EscapeLayerProvider>
                <TooltipProvider>
                    <ConversationSidebar
                        history={rows}
                        activeId="c-110"
                        drawerOpen={false}
                        onDrawerOpenChange={() => {}}
                        onSelectConversation={(id) => opened.push(id)}
                        onNewConversation={() => {}}
                        onRenameConversation={async () => {}}
                        onDeleteConversation={async () => {}}
                    />
                </TooltipProvider>
            </EscapeLayerProvider>,
        );
        const items = () =>
            Array.from(
                ctx.host.querySelectorAll<HTMLButtonElement>(
                    ".ask-sidebar [data-ask-conversation]",
                ),
            );
        const active = () =>
            ctx.env.win.document.activeElement?.getAttribute(
                "data-ask-conversation",
            );
        async function move(key: string) {
            await ctx.actFlush(() => {
                ctx.env.win.document.activeElement!.dispatchEvent(
                    new ctx.env.win.KeyboardEvent("keydown", {
                        key,
                        bubbles: true,
                        cancelable: true,
                    }),
                );
            });
        }
        const category = ctx.host.querySelector<HTMLSelectElement>(
            '.ask-sidebar [aria-label="历史分类"]',
        )!;
        category.focus();
        for (const key of ["ArrowDown", "ArrowUp", "Home", "End"]) {
            const event = new ctx.env.win.KeyboardEvent("keydown", {
                key,
                cancelable: true,
                bubbles: true,
            });
            await ctx.actFlush(() => {
                category.dispatchEvent(event as unknown as Event);
            });
            assertEquals(event.defaultPrevented, false);
            assertEquals(category.ownerDocument.activeElement === category, true);
        }
        const initial = items().find(
            (el) => el.getAttribute("aria-current") === "page",
        )!;
        initial.focus();
        assertEquals(active(), "c-110");
        await move("Home");
        assertEquals(active(), "c-0");
        const first = items();
        const boundary = first.length;
        assertEquals(boundary < rows.length, true);
        first.at(-1)!.focus();
        await move("ArrowDown");
        assertEquals(active(), "c-" + boundary);
        await move("ArrowUp");
        assertEquals(active(), "c-" + (boundary - 1));
        await move("End");
        assertEquals(active(), "c-126");
        assertEquals(opened, []);
        await ctx.actFlush(() => items().at(-1)!.click());
        assertEquals(opened, ["c-126"]);
    }));
