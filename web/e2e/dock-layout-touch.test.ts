import { runE2eStep } from "./helpers/step.ts";
import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import type {
    BrowserContext,
    BrowserContextOptions,
    CDPSession,
    Locator,
    Page,
} from "playwright";
import {
    collapseDockViaMenu,
    dockAppButton,
    dockItem,
    dockNav,
    dockOptionsMenu,
    expandBall,
    setDockEdgeViaManagement,
} from "./helpers/dock.ts";
import {
    createWebApp,
    openAuthenticatedPage,
    openE2eHarness,
} from "./helpers/production-app.ts";

const DEFAULT_SYSTEM_ORDER = [
    "home",
    "apps",
    "notes",
    "ai",
    "settings",
    "trash",
] as const;

const DESKTOP_1280: BrowserContextOptions = {
    viewport: { width: 1280, height: 800 },
};

const MOBILE_TOUCH: BrowserContextOptions = {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
};

function waitForDockEdge(page: Page, edge: string) {
    return page.locator(
        `.app-shell[data-dock-edge="${edge}"], .dock-container[data-edge="${edge}"]`,
    ).first().waitFor();
}

function waitForDockOrder(
    page: Page,
    attr: "data-dock-id" | "data-dock-app-id",
    expected: readonly string[],
) {
    return page.waitForFunction(
        ([selector, target, sliceLen]) =>
            Array.from(
                document.querySelectorAll<HTMLElement>(selector),
                (item) => item.getAttribute(selector.slice(1, -1)),
            ).slice(0, sliceLen ?? undefined).join(",") === target,
        [
            `[${attr}]`,
            expected.join(","),
            attr === "data-dock-app-id" ? expected.length : null,
        ] as const,
    );
}

function waitForAppUnpinned(page: Page, id: string) {
    return page.waitForFunction(async (appId) => {
        const res = await fetch("/api/preferences");
        return !(await res.json()).data.dock.appIds.includes(appId);
    }, id);
}

function waitForClientState(page: Page, needles: readonly string[]) {
    return page.waitForFunction(async (expected) => {
        const opened = Promise.withResolvers<IDBDatabase>();
        const openReq = indexedDB.open("searcher-client", 1);
        openReq.onsuccess = () => opened.resolve(openReq.result);
        openReq.onerror = () => opened.reject(openReq.error);
        const db = await opened.promise;
        const loaded = Promise.withResolvers<unknown[]>();
        const req = db.transaction("state").objectStore("state").getAll();
        req.onsuccess = () => loaded.resolve(req.result);
        req.onerror = () => loaded.reject(req.error);
        const values = await loaded.promise;
        db.close();
        return values.some((value) => {
            const json = JSON.stringify(value) ?? "";
            return expected.every((needle) => json.includes(needle));
        });
    }, [...needles]);
}

function dispatchTouch(
    session: CDPSession,
    type: "touchStart" | "touchMove" | "touchEnd",
    point?: { x: number; y: number },
) {
    return session.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: point ? [{ x: point.x, y: point.y, id: 1 }] : [],
    });
}

async function centerOf(locator: Locator) {
    const box = (await locator.boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function patchDockPrefs(
    context: BrowserContext,
    origin: string,
    dock: {
        systemOrder?: readonly string[];
        hiddenSystemIds?: readonly string[];
        appIds?: readonly string[];
    },
) {
    const res = await context.request.patch(`${origin}/api/preferences`, {
        headers: { Origin: origin },
        data: { dock },
    });
    assert(res.ok(), await res.text());
}

test("workspace dock layout and touch contracts", async () => {
    await using harness = await openE2eHarness();
    const { origin } = harness;

    await runE2eStep(
        "workspace dock: desktop four edges, collapsible floating ball with refresh recovery, Mod+. shortcut, and mobile bottom isolation",
        async () => {
            await using s = await openAuthenticatedPage(harness, {
                username: "dock_layout_user",
                contextOptions: DESKTOP_1280,
            });
            const { page } = s;

            await runE2eStep("desktop four edges placement switching", async () => {
                for (
                    const edge of [
                        "top",
                        "left",
                        "right",
                        "bottom",
                    ] as const
                ) {
                    await setDockEdgeViaManagement(page, edge);
                    await waitForDockEdge(page, edge);
                }
            });

            await runE2eStep(
                "floating ball persists across page reload",
                async () => {
                    await collapseDockViaMenu(page);
                    const ball = expandBall(page);
                    await ball.waitFor({ state: "visible" });
                    assertEquals(
                        await dockNav(page).count(),
                        0,
                        "dock nav unmounted or hidden while collapsed",
                    );
                    const ballStyles = await page.evaluate(() => {
                        const root = document.documentElement;
                        const prevGlass = root.dataset.glass;
                        root.dataset.glass = "clear";
                        const cs = getComputedStyle(
                            document.querySelector<HTMLElement>(".dock-ball")!,
                        );
                        const out = {
                            bgImage: cs.backgroundImage,
                            backdropFilter: cs.backdropFilter,
                            borderRadius: cs.borderRadius,
                        };
                        if (prevGlass === undefined) delete root.dataset.glass;
                        else root.dataset.glass = prevGlass;
                        return out;
                    });
                    assert(
                        ballStyles.bgImage.includes("linear-gradient"),
                        `floating ball must include --material-regular-sheen gradient, got: ${ballStyles.bgImage}`,
                    );
                    assert(
                        ballStyles.backdropFilter.includes("blur(8px)") &&
                            ballStyles.backdropFilter.includes(
                                "saturate(1.75)",
                            ),
                        `floating ball in clear tier must keep Material regular filter, got: ${ballStyles.backdropFilter}`,
                    );
                    assertEquals(ballStyles.borderRadius, "999px");

                    const waitBottomInset = (positive: boolean) =>
                        page.waitForFunction((wantPositive) => {
                            const inset = Number.parseFloat(
                                getComputedStyle(document.documentElement)
                                    .getPropertyValue("--dock-inset-bottom"),
                            );
                            return wantPositive ? inset > 0 : inset === 0;
                        }, positive);
                    await waitBottomInset(false);

                    await page.reload();
                    await ball.waitFor({ state: "visible" });
                    assertEquals(
                        await dockNav(page).count(),
                        0,
                        "dock stays collapsed after reload",
                    );

                    await ball.click();
                    await dockNav(page).waitFor({ state: "visible" });
                    await waitBottomInset(true);
                    assertEquals(
                        await dockItem(page, "home").isVisible(),
                        true,
                    );

                    for (const key of ["Enter", " "] as const) {
                        await collapseDockViaMenu(page);
                        await ball.waitFor({ state: "visible" });
                        await ball.focus();
                        await page.keyboard.press(key);
                        await dockNav(page).waitFor({ state: "visible" });
                        await ball.waitFor({ state: "detached" });
                    }
                },
            );

            await runE2eStep(
                "Mod+. expands and focuses dock without opening any panels",
                async () => {
                    await collapseDockViaMenu(page);
                    await expandBall(page).waitFor({ state: "visible" });
                    await page.locator("#search-query").focus();
                    await page.keyboard.press("Control+.");
                    await dockNav(page).waitFor({ state: "visible" });
                    await page.waitForFunction(() => {
                        const nav = document.querySelector("nav.dock-bar");
                        return Boolean(nav && nav.contains(document.activeElement));
                    });
                    assertEquals(
                        await page.locator("[data-library]").count(),
                        0,
                        "Mod+. must not open workspace panels",
                    );
                    assertEquals(new URL(page.url()).pathname, "/");
                    assertEquals(
                        new URL(page.url()).searchParams.has("view"),
                        false,
                    );
                },
            );

            await runE2eStep(
                "mobile viewport locks dock to bottom without overwriting desktop layout",
                async () => {
                    await setDockEdgeViaManagement(page, "left");
                    await waitForDockEdge(page, "left");
                    await page.setViewportSize({ width: 390, height: 844 });
                    await waitForDockEdge(page, "bottom");
                    await page.setViewportSize({ width: 1280, height: 800 });
                    await waitForDockEdge(page, "left");
                },
            );
        },
    );

    await runE2eStep(
        "workspace dock: four saved edges survive the 767/768 boundary with reachable overflow and matching insets",
        async () => {
            await using s = await openAuthenticatedPage(harness, {
                username: "dock_boundary_user",
                contextOptions: {
                    viewport: { width: 1440, height: 900 },
                    reducedMotion: "reduce",
                },
                beforeGoto: async ({ context }) => {
                    const appIds: string[] = [];
                    for (let i = 1; i <= 16; i++) {
                        const pinned = await createWebApp(context, origin, {
                            name: `Boundary App ${i}`,
                            url: `https://boundary-${i}.example.test/`,
                        });
                        appIds.push(pinned.id);
                    }
                    await patchDockPrefs(context, origin, {
                        systemOrder: [
                            "notes",
                            "home",
                            "apps",
                            "ai",
                            "settings",
                            "trash",
                        ],
                        hiddenSystemIds: ["ai"],
                        appIds,
                    });
                },
            });
            const { page } = s;
            await dockNav(page).waitFor({ state: "visible" });

            for (
                const savedEdge of [
                    "top",
                    "bottom",
                    "left",
                    "right",
                ] as const
            ) {
                await page.setViewportSize({ width: 1440, height: 900 });
                await setDockEdgeViaManagement(page, savedEdge);

                for (const width of [1440, 767, 768]) {
                    await page.setViewportSize({ width, height: 900 });
                    // Verify reload persistence at the narrow boundary once (on "left") instead of all 4 edges.
                    if (width === 767 && savedEdge === "left") {
                        await page.reload();
                    }
                    const edge = width < 768 ? "bottom" : savedEdge;
                    await page.waitForFunction((expectedEdge) => {
                        const dock = document.querySelector<HTMLElement>(
                            ".dock-container",
                        );
                        const shell = document.querySelector<HTMLElement>(
                            ".app-shell",
                        );
                        if (
                            !dock || dock.dataset.edge !== expectedEdge ||
                            shell?.dataset.dockEdge !== expectedEdge
                        ) return false;
                        const r = dock.getBoundingClientRect();
                        const expectedInset = {
                            top: r.bottom,
                            right: innerWidth - r.left,
                            bottom: innerHeight - r.top,
                            left: r.right,
                        }[expectedEdge];
                        const actualInset = Number.parseFloat(
                            getComputedStyle(document.documentElement)
                                .getPropertyValue(
                                    `--dock-inset-${expectedEdge}`,
                                ),
                        );
                        return Math.abs(actualInset - expectedInset) < 1;
                    }, edge);

                    const geometry = await page.evaluate(() => {
                        const dock = document.querySelector<HTMLElement>(
                            ".dock-container",
                        )!;
                        const r = dock.getBoundingClientRect();
                        const root = getComputedStyle(document.documentElement);
                        return {
                            gaps: {
                                top: r.top,
                                right: innerWidth - r.right,
                                bottom: innerHeight - r.bottom,
                                left: r.left,
                            },
                            insets: Object.fromEntries(
                                ["top", "right", "bottom", "left"].map((e) => [
                                    e,
                                    Number.parseFloat(
                                        root.getPropertyValue(
                                            `--dock-inset-${e}`,
                                        ),
                                    ),
                                ]),
                            ),
                            systemIds: Array.from(
                                dock.querySelectorAll<HTMLElement>(
                                    "[data-dock-id]",
                                ),
                                (item) => item.dataset.dockId,
                            ),
                        };
                    });
                    assert(
                        geometry.gaps[edge] >= 0 && geometry.gaps[edge] <= 16,
                        `${width}px ${edge} dock must remain against its edge`,
                    );
                    for (
                        const other of [
                            "top",
                            "right",
                            "bottom",
                            "left",
                        ] as const
                    ) {
                        if (other !== edge) {
                            assertEquals(geometry.insets[other], 0);
                        }
                    }
                    assertEquals(geometry.systemIds, [
                        "notes",
                        "home",
                        "apps",
                        "settings",
                        "trash",
                    ]);

                    const apps = dockNav(page).locator(".dock-group--apps");
                    const vertical = edge === "left" || edge === "right";
                    const overflow = await apps.evaluate((group) => ({
                        width: group.scrollWidth - group.clientWidth,
                        height: group.scrollHeight - group.clientHeight,
                    }));
                    assert(
                        (vertical ? overflow.height : overflow.width) > 0,
                        `${width}px ${edge} pinned apps must overflow on the dock axis`,
                    );
                    await apps.evaluate((group) => {
                        group.scrollLeft = group.scrollWidth;
                        group.scrollTop = group.scrollHeight;
                    });
                    await page.waitForFunction(() => {
                        const group = document.querySelector(
                            ".dock-group--apps",
                        );
                        return group?.hasAttribute("data-overflow-start") &&
                            !group.hasAttribute("data-overflow-end");
                    });
                    const groupBox = (await apps.boundingBox())!;
                    const lastBox =
                        (await apps.locator("[data-dock-app-id]").last()
                            .boundingBox())!;
                    assert(
                        vertical
                            ? lastBox.y + lastBox.height <=
                                groupBox.y + groupBox.height + 1
                            : lastBox.x + lastBox.width <=
                                groupBox.x + groupBox.width + 1,
                        `${width}px ${edge} last pinned app must be reachable`,
                    );
                }
            }
        },
    );

    // 2.1.1 (#370 B5): the collapsed ball's drag has a keyboard path and position menu.
    await runE2eStep(
        "workspace dock: desktop floating ball keyboard movement and position menu persistence",
        async () => {
            await using s = await openAuthenticatedPage(harness, {
                username: "dock_ball_desktop_user",
                contextOptions: {
                    viewport: { width: 1440, height: 900 },
                    reducedMotion: "reduce",
                },
            });
            const { page } = s;
            await collapseDockViaMenu(page);
            const ball = expandBall(page);
            await ball.waitFor({ state: "visible" });
            const place = () =>
                ball.evaluate(async (element) => {
                    await Promise.all(
                        element.getAnimations().map((a) => a.finished),
                    );
                    return {
                        side: element.getAttribute("data-ball-side"),
                        top: Math.round(element.getBoundingClientRect().top),
                    };
                });
            await ball.focus();
            const start = await place();

            await page.keyboard.press("ArrowUp");
            await page.keyboard.press("ArrowUp");
            await page.waitForFunction(
                (top) =>
                    document.querySelector(".dock-ball")!
                        .getBoundingClientRect().top < top,
                start.top,
            );
            const flipped = start.side === "left" ? "right" : "left";
            await page.keyboard.press(
                flipped === "left" ? "ArrowLeft" : "ArrowRight",
            );
            await page.waitForFunction(
                (side) =>
                    document.querySelector(".dock-ball")?.getAttribute(
                        "data-ball-side",
                    ) === side,
                flipped,
            );
            const moved = await place();
            assert(moved.top < start.top, JSON.stringify({ start, moved }));
            assert(await ball.isVisible());

            await waitForClientState(page, [`"ballSide":"${flipped}"`]);
            await page.reload();
            await ball.waitFor({ state: "visible" });
            assertEquals(await place(), moved);

            // Position menu changes side and height and persists.
            const menu = page.locator('[role="menu"]:has([data-ball-side])');
            const openMenu = async () => {
                await ball.click({ button: "right" });
                await menu.waitFor({ state: "visible" });
            };
            const sideRadio = (side: "left" | "right") =>
                menu.locator(`[data-ball-side="${side}"]`);
            const yRadio = (value: "0" | "0.5" | "1") =>
                menu.locator(`[data-ball-y="${value}"]`);
            const ballTop = () =>
                ball.evaluate((el) => el.getBoundingClientRect().top);

            await openMenu();
            assertEquals(
                await sideRadio(flipped as "left" | "right").getAttribute(
                    "aria-checked",
                ),
                "true",
            );
            const targetSide = flipped === "right" ? "left" : "right";
            await sideRadio(targetSide).click();
            assertEquals(await ball.getAttribute("data-ball-side"), targetSide);

            await openMenu();
            assertEquals(
                await sideRadio(targetSide).getAttribute("aria-checked"),
                "true",
            );
            await yRadio("0").click();
            const upper = await ballTop();

            await openMenu();
            assertEquals(
                await yRadio("0").getAttribute("aria-checked"),
                "true",
            );
            await yRadio("1").click();
            const lower = await ballTop();
            assert(lower > upper, JSON.stringify({ upper, lower }));

            await waitForClientState(page, [
                `"ballSide":"${targetSide}"`,
                '"ballY":1',
            ]);
            await page.reload();
            await ball.waitFor({ state: "visible" });
            assertEquals(await ball.getAttribute("data-ball-side"), targetSide);
            assertEquals(await ballTop(), lower);

            await openMenu();
            assertEquals(
                await yRadio("1").getAttribute("aria-checked"),
                "true",
            );
            await yRadio("0.5").click();
            const middle = await ballTop();
            assert(
                middle > upper && middle < lower,
                JSON.stringify({ upper, middle, lower }),
            );
        },
    );

    await runE2eStep(
        "workspace dock: mobile floating ball tap isolation and touch long-press position menu",
        async () => {
            await using s = await openAuthenticatedPage(harness, {
                username: "dock_ball_mobile_user",
                contextOptions: MOBILE_TOUCH,
            });
            const { page, context } = s;
            await collapseDockViaMenu(page);
            const ball = expandBall(page);
            await ball.waitFor({ state: "visible" });
            await page.evaluate(() => {
                const targets: boolean[] = [];
                Object.assign(globalThis, { __ballClickTargets: targets });
                document.addEventListener("click", (event) => {
                    targets.push(
                        event.target instanceof Element &&
                            event.target.closest(".dock-ball") !== null,
                    );
                }, { capture: true });
            });
            await ball.tap();
            await dockNav(page).waitFor({ state: "visible" });
            assertEquals(
                await page.evaluate(() =>
                    (globalThis as unknown as { __ballClickTargets: boolean[] })
                        .__ballClickTargets
                ),
                [true],
            );

            // Re-collapse and test touch long press opening position menu.
            await collapseDockViaMenu(page);
            await ball.waitFor({ state: "visible" });
            const session = await context.newCDPSession(page);
            await dispatchTouch(session, "touchStart", await centerOf(ball));
            await page.waitForTimeout(320);
            await dispatchTouch(session, "touchEnd");
            const menu = page.locator('[role="menu"]:has([data-ball-side])');
            await menu.waitFor({ state: "visible" });
            await menu.locator('[data-ball-side="right"]').tap();
            assertEquals(await ball.getAttribute("data-ball-side"), "right");
            assert(await ball.isVisible());
        },
    );

    await runE2eStep(
        "workspace dock: touch drag, long-press actions, and overflow management",
        async () => {
            let app1!: { id: string; name: string };
            let app2!: { id: string; name: string };
            await using s = await openAuthenticatedPage(harness, {
                username: "dock_touch_drag_user",
                contextOptions: {
                    viewport: { width: 600, height: 844 },
                    hasTouch: true,
                    isMobile: true,
                },
                beforeGoto: async ({ context }) => {
                    app1 = await createWebApp(context, origin, {
                        name: "Touch Alpha",
                        url: "https://touch-alpha.test/",
                    });
                    app2 = await createWebApp(context, origin, {
                        name: "Touch Beta",
                        url: "https://touch-beta.test/",
                    });
                    await patchDockPrefs(context, origin, {
                        systemOrder: DEFAULT_SYSTEM_ORDER,
                        appIds: [app1.id, app2.id],
                    });
                },
            });
            const { page, context: touchContext } = s;
            let unexpectedPopups = 0;
            page.on("popup", () => unexpectedPopups++);

            await dockNav(page).waitFor({ state: "visible" });
            const btn1 = dockAppButton(page, "Touch Alpha");
            const btn2 = dockAppButton(page, "Touch Beta");
            await btn1.waitFor({ state: "visible" });
            await btn2.waitFor({ state: "visible" });
            // Wait for lazy WorkspaceDockDnd portal upgrade so the buttons do
            // not remount between boundingBox() and touchStart and drag
            // listeners are attached.
            await page.locator(
                `nav.dock-bar button[data-dock-app-id="${app1.id}"][aria-roledescription="sortable"]`,
            ).waitFor({ state: "visible" });
            await page.locator(
                `nav.dock-bar button[data-dock-app-id="${app2.id}"][aria-roledescription="sortable"]`,
            ).waitFor({ state: "visible" });

            const session = await touchContext.newCDPSession(page);
            const start = await centerOf(btn1);
            const end = await centerOf(btn2);
            await dispatchTouch(session, "touchStart", start);
            await page.waitForTimeout(320);
            for (let i = 1; i <= 6; i++) {
                await dispatchTouch(session, "touchMove", {
                    x: start.x + ((end.x - start.x) * i) / 6,
                    y: start.y + ((end.y - start.y) * i) / 6,
                });
                await page.waitForTimeout(25);
            }
            await dispatchTouch(session, "touchEnd");

            await waitForDockOrder(page, "data-dock-app-id", [
                app2.id,
                app1.id,
            ]);
            await page.waitForTimeout(300);
            assertEquals(
                await page.locator("[data-dock-item-menu]").count(),
                0,
            );
            assertEquals(unexpectedPopups, 0);

            const returned = await centerOf(btn2);
            await dispatchTouch(session, "touchStart", returned);
            await page.waitForTimeout(320);
            await dispatchTouch(session, "touchMove", {
                x: returned.x + 20,
                y: returned.y,
            });
            await page.waitForTimeout(25);
            await dispatchTouch(session, "touchMove", returned);
            await dispatchTouch(session, "touchEnd");
            await page.waitForTimeout(300);
            assertEquals(
                await page.locator("[data-dock-item-menu]").count(),
                0,
            );
            assertEquals(unexpectedPopups, 0);

            const longPress = async (target: Locator) => {
                await dispatchTouch(
                    session,
                    "touchStart",
                    await centerOf(target),
                );
                await page.waitForTimeout(320);
                await dispatchTouch(session, "touchEnd");
                await page.locator("[data-dock-item-menu]").waitFor({
                    state: "visible",
                });
            };

            await longPress(btn2);
            await page.locator('[data-dock-action="move-next"]').tap();
            await waitForDockOrder(page, "data-dock-app-id", [
                app1.id,
                app2.id,
            ]);

            await longPress(btn2);
            await page.locator('[data-dock-action="unpin"]').tap();
            await btn2.waitFor({ state: "detached" });
            await waitForAppUnpinned(page, app2.id);

            const appsRes = await touchContext.request.get(
                `${origin}/api/webapps`,
            );
            assert(appsRes.ok());
            const allApps = (await appsRes.json()).data as Array<
                { id: string }
            >;
            assert(
                allApps.some((item) => item.id === app2.id),
                "unpinning must not delete the app",
            );
            assertEquals(unexpectedPopups, 0);

            await longPress(dockItem(page, "notes"));
            assertEquals(
                await page.locator('[data-dock-action="unpin"]').count(),
                0,
            );
            await page.locator('[data-dock-action="move-prev"]').tap();
            await waitForDockOrder(page, "data-dock-id", [
                "home",
                "notes",
                "apps",
                "ai",
                "settings",
                "trash",
            ]);

            const extraApps = [];
            for (let i = 0; i < 3; i++) {
                extraApps.push(
                    await createWebApp(touchContext, origin, {
                        name: `Overflow ${i}`,
                        url: `https://overflow-${i}.example.test/`,
                    }),
                );
            }
            await patchDockPrefs(touchContext, origin, {
                appIds: [app1.id, ...extraApps.map((item) => item.id)],
            });
            await page.setViewportSize({ width: 390, height: 844 });
            await page.reload();
            await dockNav(page).waitFor({ state: "visible" });
            assertEquals(
                await dockOptionsMenu(page).count(),
                0,
                "mobile dock must not render persistent more button",
            );
            await page.waitForFunction(() =>
                document.querySelector(".dock-group--apps")?.hasAttribute(
                    "data-overflow-end",
                )
            );
            await page.locator(
                'nav.dock-bar button[data-dock-id="home"][aria-roledescription="sortable"]',
            ).waitFor({ state: "visible" });
            await longPress(dockItem(page, "home"));
            await page.locator('[data-dock-action="open-options"]').tap();
            await page.locator(`[data-dock-overflow-app="${extraApps[2].id}"]`)
                .tap();
            await page.locator('[data-dock-action="unpin"]').tap();
            await waitForAppUnpinned(page, extraApps[2].id);

            // 390x844 mobile overflow: 5 visible system items + 6 pinned apps must guarantee
            // at least 3 full system slots (3 * 44 + 2 * 4 = 140px) and reclaim space for 4 apps.
            const moreApps = [];
            for (let i = 0; i < 3; i++) {
                moreApps.push(
                    await createWebApp(touchContext, origin, {
                        name: `Overflow Extra ${i}`,
                        url: `https://overflow-extra-${i}.example.test/`,
                    }),
                );
            }
            await patchDockPrefs(touchContext, origin, {
                hiddenSystemIds: ["trash"],
                appIds: [
                    app1.id,
                    extraApps[0].id,
                    extraApps[1].id,
                    ...moreApps.map((item) => item.id),
                ],
            });
            await page.setViewportSize({ width: 390, height: 844 });
            await page.reload();
            await dockNav(page).waitFor({ state: "visible" });
            await page.waitForFunction(() =>
                document.querySelector(".dock-group--system")?.hasAttribute(
                    "data-overflow-end",
                )
            );
            const snapped = await page.evaluate(() => {
                const sys = document.querySelector<HTMLElement>(
                    ".dock-group--system",
                )!;
                const apps = document.querySelector<HTMLElement>(
                    ".dock-group--apps",
                )!;
                const firstSys = sys.querySelector<HTMLElement>(
                    ".dock-item--system",
                )!;
                const itemSize = firstSys.offsetWidth;
                const gap = parseFloat(getComputedStyle(sys).columnGap) ||
                    parseFloat(getComputedStyle(sys).gap) || 4;
                return {
                    sysWidth: Math.round(sys.getBoundingClientRect().width),
                    appsWidth: Math.round(apps.getBoundingClientRect().width),
                    itemSize,
                    gap,
                    sysOverflowEnd: sys.hasAttribute("data-overflow-end"),
                    appsOverflowEnd: apps.hasAttribute("data-overflow-end"),
                };
            });
            assertEquals(
                snapped.sysWidth,
                3 * snapped.itemSize + 2 * snapped.gap,
                `expected 3 whole-slot system width, got ${
                    JSON.stringify(snapped)
                }`,
            );
            assert(
                snapped.appsWidth >= 4 * snapped.itemSize + 3 * snapped.gap,
                `reclaimed space without more button should fit 4 pinned apps, got ${
                    JSON.stringify(snapped)
                }`,
            );
            assert(snapped.sysOverflowEnd);
            assert(snapped.appsOverflowEnd);

            // Activating an overflowed 5th system entry scrolls it into the visible system group.
            await page.goto(`${origin}/settings/general`);
            await dockNav(page).waitFor({ state: "visible" });
            await page.waitForFunction(() => {
                const sys = document.querySelector<HTMLElement>(
                    ".dock-group--system",
                );
                const settingsBtn = sys?.querySelector<HTMLElement>(
                    '[data-dock-id="settings"]',
                );
                if (!sys || !settingsBtn) return false;
                const sr = sys.getBoundingClientRect();
                const br = settingsBtn.getBoundingClientRect();
                return br.left >= sr.left - 1 && br.right <= sr.right + 1;
            });
        },
    );
});
