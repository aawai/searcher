import { readFile } from "node:fs/promises";
import { test } from "vitest";
import { assertEquals, assertExists, assertRejects } from "@std/assert";
import { createPortal } from "react-dom";
import { withMounted } from "../../testing/react.ts";
import {
    captureDockFocusTarget,
    findDockFocusable,
    LazyChunkLoader,
    moveArrayItem,
} from "./dock-dnd-loader.ts";
import type { WorkspaceDockDndPrimitives } from "./WorkspaceDockDnd.tsx";

test("WorkspaceDock source has zero static @dnd-kit or drag-motion/drag-accessibility imports", async () => {
    const source = await readFile(
        new URL("./WorkspaceDock.tsx", import.meta.url), "utf8");
    const forbidden = [
        "@dnd-kit/core",
        "@dnd-kit/sortable",
        "@dnd-kit/utilities",
        "drag-motion.ts",
        "drag-accessibility.ts",
    ];
    for (const token of forbidden) {
        assertEquals(
            source.includes(token),
            false,
            `WorkspaceDock.tsx must not reference ${token}`,
        );
    }
    assertEquals(
        source.includes('import("./WorkspaceDockDnd.tsx")'),
        true,
        "WorkspaceDock.tsx must dynamically import WorkspaceDockDnd.tsx",
    );
    for (
        const trigger of [
            "onPointerEnter",
            "onFocusCapture",
            "onTouchStartCapture",
            "requestIdleCallback",
        ] as const
    ) {
        assertEquals(
            source.includes(trigger),
            true,
            `WorkspaceDock.tsx must wire ${trigger} lazy DnD trigger`,
        );
    }
});

test("moveArrayItem reorders immutably forward and backward", () => {
    const items = ["a", "b", "c", "d"] as const;
    assertEquals(moveArrayItem(items, 0, 2), ["b", "c", "a", "d"]);
    assertEquals(moveArrayItem(items, 3, 1), ["a", "d", "b", "c"]);
    assertEquals(items, ["a", "b", "c", "d"]);
});

test("LazyChunkLoader deduplicates in-flight loads, caches success, and clears rejected promise for retry", async () => {
    let calls = 0;
    const first = Promise.withResolvers<WorkspaceDockDndPrimitives>();
    const fakePrimitives = {} as WorkspaceDockDndPrimitives;
    const loader = new LazyChunkLoader(() => {
        calls++;
        if (calls === 1) return first.promise;
        return Promise.resolve(fakePrimitives);
    });

    assertEquals(loader.getCached(), null);
    const p1 = loader.load();
    const p2 = loader.load();
    assertEquals(calls, 1);

    first.reject(new Error("chunk failed"));
    await assertRejects(() => p1, Error, "chunk failed");
    await assertRejects(() => p2, Error, "chunk failed");
    assertEquals(loader.getCached(), null);

    const resolved = await loader.load();
    assertEquals(calls, 2);
    assertEquals(resolved, fakePrimitives);
    assertEquals(loader.getCached(), fakePrimitives);

    const cached = await loader.load();
    assertEquals(calls, 2);
    assertEquals(cached, fakePrimitives);
});

test("captureDockFocusTarget and findDockFocusable preserve focus across dock nav remounts", () =>
    withMounted((ctx) => {
        const buildNav = () => {
            const nav = ctx.document.createElement("nav");
            nav.innerHTML = [
                '<button data-dock-id="home">首页</button>',
                '<button data-dock-app-id="app&quot;1">App</button>',
                '<button data-dock-action="menu">菜单</button>',
                '<button class="dock-item--error">错误</button>',
            ].join("");
            return nav;
        };

        const initialNav = buildNav();
        ctx.host.appendChild(initialNav);
        const outsideBtn = ctx.document.createElement("button");
        ctx.host.appendChild(outsideBtn);

        assertEquals(captureDockFocusTarget(initialNav, outsideBtn), null);

        const appBtn = ctx.mustQuery<HTMLButtonElement>(
            "button[data-dock-app-id]",
            initialNav,
        );
        const target = captureDockFocusTarget(initialNav, appBtn);
        assertEquals(target, {
            kind: "attr",
            attr: "data-dock-app-id",
            value: 'app"1',
        });

        const remountedNav = buildNav();
        initialNav.replaceWith(remountedNav);
        const restored = findDockFocusable(remountedNav, target);
        assertExists(restored);
        assertEquals(restored.getAttribute("data-dock-app-id"), 'app"1');

        const errBtn = ctx.mustQuery<HTMLButtonElement>(
            "button.dock-item--error",
            remountedNav,
        );
        const errTarget = captureDockFocusTarget(remountedNav, errBtn);
        assertEquals(errTarget, { kind: "error" });
        assertEquals(findDockFocusable(remountedNav, errTarget), errBtn);
    }));

test("WorkspaceDockDnd renders sortable dock items with preserved DOM attributes and accessibility", () =>
    withMounted(async (ctx) => {
        const { dockDndPrimitives } = await import("./WorkspaceDockDnd.tsx");
        const { DndWrapper, SortableGroup, SortableItem } = dockDndPrimitives;
        let endedDetail: unknown = null;

        await ctx.render(
            <DndWrapper
                touchHoldMs={250}
                touchTolerance={8}
                onDragStart={() => {}}
                onDragMove={() => {}}
                onDragCancel={() => {}}
                onDragEnd={(detail) => {
                    endedDetail = detail;
                }}
            >
                <nav className="dock-bar" aria-label="任务栏">
                    <SortableGroup
                        items={["system:home", "system:notes"]}
                        vertical={false}
                    >
                        <SortableItem
                            sortableId="system:home"
                            className="dock-item dock-item--system"
                            tooltipText="首页"
                            tooltipSide="top"
                            buttonProps={{
                                "data-dock-id": "home",
                                "data-active": "true",
                                "aria-current": "page",
                                "aria-label": "首页",
                            }}
                        >
                            <span className="sr-only">首页</span>
                        </SortableItem>
                        <SortableItem
                            sortableId="system:notes"
                            className="dock-item dock-item--system"
                            tooltipText="文档"
                            tooltipSide="top"
                            buttonProps={{
                                "data-dock-id": "notes",
                                "aria-label": "文档",
                            }}
                        >
                            <span className="sr-only">文档</span>
                        </SortableItem>
                    </SortableGroup>
                </nav>
            </DndWrapper>,
        );

        const nav = ctx.mustQuery("nav.dock-bar[aria-label='任务栏']");
        const homeBtn = ctx.mustQuery<HTMLButtonElement>(
            "button[data-dock-id='home']",
            nav,
        );
        const notesBtn = ctx.mustQuery<HTMLButtonElement>(
            "button[data-dock-id='notes']",
            nav,
        );
        assertEquals(homeBtn.getAttribute("aria-current"), "page");
        assertEquals(homeBtn.getAttribute("aria-label"), "首页");
        assertEquals(homeBtn.getAttribute("aria-roledescription"), "sortable");
        assertEquals(notesBtn.getAttribute("aria-roledescription"), "sortable");
        assertEquals(homeBtn.getAttribute("type"), "button");
        assertEquals(endedDetail, null);
    }));

test("WorkspaceDockDnd works cleanly when portalled into a persistent group container", () =>
    withMounted(async (ctx) => {
        const { dockDndPrimitives } = await import("./WorkspaceDockDnd.tsx");
        const { DndWrapper, SortableGroup, SortableItem } = dockDndPrimitives;

        const nav = ctx.document.createElement("nav");
        nav.className = "dock-bar";
        const systemGroup = ctx.document.createElement("div");
        systemGroup.className = "dock-group dock-group--system";
        nav.appendChild(systemGroup);
        ctx.document.body.appendChild(nav);

        try {
            await ctx.render(
                <DndWrapper
                    touchHoldMs={250}
                    touchTolerance={8}
                    onDragStart={() => {}}
                    onDragMove={() => {}}
                    onDragCancel={() => {}}
                    onDragEnd={() => {}}
                >
                    {createPortal(
                        <SortableGroup
                            items={["system:home"]}
                            vertical={false}
                        >
                            <SortableItem
                                sortableId="system:home"
                                className="dock-item dock-item--system"
                                tooltipText="首页"
                                tooltipSide="top"
                                buttonProps={{
                                    "data-dock-id": "home",
                                    "aria-label": "首页",
                                }}
                            >
                                <span className="sr-only">首页</span>
                            </SortableItem>
                        </SortableGroup>,
                        systemGroup,
                    )}
                </DndWrapper>,
            );

            assertEquals(systemGroup.isConnected, true);
            assertEquals(nav.isConnected, true);
            const btn = ctx.mustQuery<HTMLButtonElement>(
                "button[data-dock-id='home']",
                systemGroup,
            );
            assertEquals(btn.getAttribute("aria-roledescription"), "sortable");
        } finally {
            nav.remove();
        }
    }));

test("WorkspaceDock uses createPortal so nav and group containers stay mounted across DnD upgrade", async () => {
    const source = await readFile(
        new URL("./WorkspaceDock.tsx", import.meta.url), "utf8");
    assertEquals(source.includes("createPortal("), true);
    assertEquals(source.includes("itemHoldTimerRef"), true);
});
