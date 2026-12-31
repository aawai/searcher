import { readFile } from "node:fs/promises";
import { test, vi } from "vitest";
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
                streamingConversationIds={new Set()}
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
                    makeConversation("c-2", "生成中会话二"),
                ]}
                activeId="c-2"
                streamingConversationIds={new Set(["c-1", "c-2"])}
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
    assertEquals(html.match(/aria-label="正在生成"/g)?.length, 2);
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
                streamingConversationIds={new Set()}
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
                            streamingConversationIds={new Set()}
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
            if (String(url).includes("/facets"))
                return Promise.resolve(Response.json({ status: true, data: { models: [], documents: [] } }));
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
            const gallery = vi.fn();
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
                            onOpenGallery={gallery}
                            activeId={null}
                            streamingConversationIds={new Set()}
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
            await ctx.actFlush(() => ctx.mustQuery<HTMLButtonElement>(".ask-sidebar__top .ask-sidebar__nav-item").click());
            assertEquals(gallery.mock.calls.length, 1);
            const trigger = ctx.mustQuery<HTMLButtonElement>('[aria-label="筛选历史对话"]');
            await ctx.actFlush(() => trigger.click());
            const select = ctx.document.querySelector<HTMLSelectElement>(
                '[aria-label="历史分类"]',
            )!;
            await ctx.actFlush(() => {
                select.focus();
                for (const key of ["ArrowDown", "ArrowUp", "Home", "End"]) {
                    const event = new ctx.env.win.KeyboardEvent("keydown", { key, cancelable: true, bubbles: true });
                    select.dispatchEvent(event as unknown as Event);
                    assertEquals(event.defaultPrevented, false);
                    assertEquals(select.ownerDocument.activeElement === select, true);
                }
                select.value = "closed";
                select.dispatchEvent(new Event("change", { bubbles: true }));
            });
            assertEquals(trigger.getAttribute("aria-expanded"), "true");
            await ctx.actFlush(() => trigger.click());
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
            assertEquals(hit.querySelector("[data-ask-history-snippet]")?.textContent, "查找交接正文");
            assertStringIncludes(hit.textContent ?? "", new Date(1).toLocaleString("zh-CN"));
            await ctx.actFlush(() => hit.click());
            assertEquals(locations, [["old", "branch"]]);
        } finally {
            globalThis.fetch = old;
        }
    });
});

test("仅同名可见会话显示不受标题渐隐影响的本地时间，分批和置顶不改变辨识", () =>
    withMounted(async (ctx) => {
        const now = new Date(2026, 5, 2, 9, 15, 4).getTime();
        const title = "海岸调研".repeat(20);
        const rows = [
            { ...makeConversation("first", title, now), pinnedAt: now },
            makeConversation("only", "可见", now),
            { ...makeConversation("hidden", "可见", now), archivedAt: now },
            ...Array.from({ length: 42 }, (_, i) => makeConversation(String(i), "材料" + i, now - i)),
            makeConversation("last", title, now - 1000),
        ];
        await ctx.render(
            <EscapeLayerProvider>
                <TooltipProvider>
                    <ConversationSidebar history={rows} activeId={null} streamingConversationIds={new Set()}
                        drawerOpen={false} onDrawerOpenChange={vi.fn()} onSelectConversation={vi.fn()}
                        onNewConversation={vi.fn()} onRenameConversation={vi.fn()} onDeleteConversation={vi.fn()} />
                </TooltipProvider>
            </EscapeLayerProvider>,
        );
        assertEquals(ctx.host.querySelector('[data-ask-conversation="last"]'), null);
        const times = ctx.host.querySelectorAll("time");
        assertEquals(times.length, 1);
        assertEquals(times[0].parentElement?.getAttribute("data-ask-conversation"), "first");
        assertEquals(times[0].getAttribute("datetime"), new Date(now).toISOString());
        assertStringIncludes(times[0].textContent ?? "", "09:15:04");
        assertEquals(ctx.host.textContent?.includes("first"), false);
    }));

test("长历史：直接进入旧对话仍可定位，触底追加后键盘可连续遍历、不切换分支", ({ onTestFinished }) =>
    withMounted(async (ctx) => {
        const now = Date.now();
        const rows = Array.from({ length: 167 }, (_, index) =>
            makeConversation("c-" + index, "Line " + index, now - index),
        );
        const opened: string[] = [];
        let intersect!: () => void;
        onTestFinished(() => { vi.unstubAllGlobals(); });
        vi.stubGlobal("IntersectionObserver", class {
            private callback: IntersectionObserverCallback;
            constructor(callback: IntersectionObserverCallback) {
                this.callback = callback;
            }
            observe(target: Element) {
                intersect = () => this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
            }
            disconnect() {}
        });
        const renderSidebar = (activeId: string, drawerOpen = false) => ctx.render(
            <EscapeLayerProvider>
                <TooltipProvider>
                    <ConversationSidebar
                        history={rows}
                        activeId={activeId}
                        streamingConversationIds={new Set()}
                        drawerOpen={drawerOpen}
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
        await renderSidebar("c-111");
        const list = ctx.host.querySelector<HTMLElement>(".ask-sidebar__list")!;
        const search = ctx.host.querySelector<HTMLInputElement>("input")!;
        search.focus();
        list.getBoundingClientRect = () => ({ top: 10, bottom: 210 } as DOMRect);
        items()[110].getBoundingClientRect = () => ({ top: 610, bottom: 640 } as DOMRect);
        await renderSidebar("c-110");
        assertEquals(list.scrollTop, 430);
        assertEquals(search.ownerDocument.activeElement === search, true);
        const initial = items().find(
            (el) => el.getAttribute("aria-current") === "page",
        )!;
        initial.focus();
        assertEquals(active(), "c-110");
        await move("Home");
        assertEquals(active(), "c-0");
        const first = items();
        const boundary = first.length;
        assertEquals(boundary, 121);
        await move("End");
        assertEquals(active(), "c-120");
        await move("ArrowDown");
        assertEquals(active(), "c-" + boundary);
        await ctx.actFlush(() => intersect());
        assertEquals(items().length, rows.length);
        await move("ArrowUp");
        assertEquals(active(), "c-" + (boundary - 1));
        await move("End");
        assertEquals(active(), "c-166");
        assertEquals(opened, []);
        await ctx.actFlush(() => items().at(-1)!.click());
        assertEquals(opened, ["c-166"]);
        await renderSidebar("c-110", true);
        const drawer = ctx.document.querySelector<HTMLElement>("[data-ask-drawer]")!;
        const selected = drawer.querySelector<HTMLElement>('[data-ask-conversation][aria-current="page"]')!;
        assertEquals(ctx.document.activeElement === selected, true);
        const drawerList = drawer.querySelector<HTMLElement>(".ask-sidebar__list")!;
        drawerList.getBoundingClientRect = () => ({ top: 10, bottom: 210 } as DOMRect);
        drawer.querySelector<HTMLElement>('[data-ask-conversation="c-109"]')!.getBoundingClientRect =
            () => ({ top: 580, bottom: 610 } as DOMRect);
        await renderSidebar("c-109", true);
        assertEquals(drawerList.scrollTop, 400);
        assertEquals(opened, ["c-166"]);
    }));
