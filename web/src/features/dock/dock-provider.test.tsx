import { assertEquals } from "@std/assert";
import { act, useEffect } from "react";
import {
    type DockContextValue,
    DockProviderSession,
    useDock,
} from "./DockProvider.tsx";
import { DOCK_SYSTEM_ITEMS, moveDockItem } from "./DockOrderList.tsx";
import type { PreferencesDto } from "@shared/contracts.ts";
import { DEFAULT_DOCK_PREFERENCES } from "@shared/dock.ts";
import { deleteLocal, getLocal, setLocal } from "../../lib/local.ts";
import { setupMockIndexedDB } from "../../lib/test-mock-idb.ts";
import {
    flushMicrotasks,
    okEnvelopeResponse,
    withMockFetch,
} from "../../testing/helpers.ts";
import { type MountedDomContext, withMounted } from "../../testing/react.ts";

function Harness({ onDock }: { onDock: (dock: DockContextValue) => void }) {
    const dock = useDock();
    useEffect(() => {
        onDock(dock);
    });
    return <div id="dock-harness">{dock.preferences.appIds.join(",")}</div>;
}

function defaultDockResponse() {
    return okEnvelopeResponse({ dock: { ...DEFAULT_DOCK_PREFERENCES } });
}

interface DockMountHandle {
    ctx: MountedDomContext;
    dock: () => DockContextValue;
    renderUser: (userId: string) => Promise<void>;
}

async function withDockSession(
    userId: string,
    fetchHandler: typeof globalThis.fetch,
    fn: (handle: DockMountHandle) => Promise<void>,
): Promise<void> {
    await withMockFetch(fetchHandler, async () => {
        await withMounted(async (ctx) => {
            let latestDock: DockContextValue | null = null;
            const renderUser = async (nextUserId: string) => {
                await act(async () => {
                    ctx.root.render(
                        <DockProviderSession userId={nextUserId}>
                            <Harness
                                onDock={(dock) => {
                                    latestDock = dock;
                                }}
                            />
                        </DockProviderSession>,
                    );
                    await flushMicrotasks(6);
                });
            };
            await renderUser(userId);
            await fn({
                ctx,
                dock: () => {
                    if (!latestDock) {
                        throw new Error("Dock context was not mounted");
                    }
                    return latestDock;
                },
                renderUser,
            });
        });
    });
}

Deno.test("DockProvider: synchronous consecutive setPinned and setSystemVisible calls chain without dropping earlier items", async () => {
    const sentPatches: Array<{ dock: PreferencesDto["dock"] }> = [];
    const fetchMock: typeof fetch = (input, init) => {
        const url = String(input);
        if (init?.method === "PATCH") {
            const body = JSON.parse(String(init.body)) as {
                dock: PreferencesDto["dock"];
            };
            sentPatches.push(body);
            return Promise.resolve(okEnvelopeResponse({ dock: body.dock }));
        }
        return Promise.resolve(
            url.includes("/api/webapps")
                ? okEnvelopeResponse([])
                : defaultDockResponse(),
        );
    };

    await withDockSession("test-user-sync", fetchMock, async ({ dock }) => {
        await act(async () => {
            await Promise.all([
                dock().setPinned("app-1", true),
                dock().setPinned("app-2", true),
            ]);
        });
        assertEquals(sentPatches.map((p) => p.dock.appIds), [
            ["app-1"],
            ["app-1", "app-2"],
        ]);
        assertEquals(dock().preferences.appIds, ["app-1", "app-2"]);

        await act(async () => {
            await Promise.all([
                dock().setSystemVisible("home", false),
                dock().setSystemVisible("ai", false),
            ]);
        });
        assertEquals(sentPatches.slice(2).map((p) => p.dock.hiddenSystemIds), [
            ["home"],
            ["home", "ai"],
        ]);
        assertEquals(dock().preferences.hiddenSystemIds, ["home", "ai"]);

        await act(async () => {
            await dock().setSystemVisible("home", true);
        });
        assertEquals(dock().preferences.hiddenSystemIds, ["ai"]);
    });
});

Deno.test("DockProvider: unmount prevents queued second mutation task from sending requests after session unmounted", async () => {
    const patchRequests: string[] = [];
    const firstPatchStarted = Promise.withResolvers<void>();
    const firstPatchGate = Promise.withResolvers<void>();
    const fetchMock: typeof fetch = (input, init) => {
        const url = String(input);
        if (init?.method === "PATCH") {
            patchRequests.push(String(init.body));
            firstPatchStarted.resolve();
            return firstPatchGate.promise.then(defaultDockResponse);
        }
        return Promise.resolve(
            url.includes("/api/webapps")
                ? okEnvelopeResponse([])
                : defaultDockResponse(),
        );
    };

    await withDockSession(
        "user-before-unmount",
        fetchMock,
        async ({ ctx, dock }) => {
            let p1: Promise<void> | undefined;
            let p2: Promise<void> | undefined;
            act(() => {
                p1 = dock().setPinned("app-1", true);
                p2 = dock().setPinned("app-2", true);
            });
            await firstPatchStarted.promise;

            await act(async () => {
                ctx.root.unmount();
                await Promise.resolve();
            });
            await act(async () => {
                firstPatchGate.resolve();
                await Promise.allSettled([p1, p2]);
            });

            assertEquals(patchRequests.length, 1);
            assertEquals(patchRequests[0].includes("app-1"), true);
            assertEquals(
                patchRequests.some((p) => p.includes("app-2")),
                false,
            );
        },
    );
});

Deno.test("DockProvider: refreshApps does not overwrite pending in-flight optimistic mutation", async () => {
    const patchStarted = Promise.withResolvers<void>();
    const patchGate = Promise.withResolvers<void>();
    const systemOrder = ["home", "apps", "notes", "ai", "settings", "trash"];
    const fetchMock: typeof fetch = (input, init) => {
        const url = String(input);
        if (init?.method === "PATCH") {
            patchStarted.resolve();
            return patchGate.promise.then(() =>
                okEnvelopeResponse({
                    dock: { systemOrder, appIds: ["app-in-flight"] },
                })
            );
        }
        return Promise.resolve(
            url.includes("/api/webapps")
                ? okEnvelopeResponse([])
                : okEnvelopeResponse({ dock: { systemOrder, appIds: [] } }),
        );
    };

    await withDockSession("user-in-flight", fetchMock, async ({ dock }) => {
        let pinPromise: Promise<void> | undefined;
        act(() => {
            pinPromise = dock().setPinned("app-in-flight", true);
        });
        await patchStarted.promise;
        assertEquals(dock().preferences.appIds, ["app-in-flight"]);

        await act(async () => {
            await dock().refreshApps();
        });
        assertEquals(dock().preferences.appIds, ["app-in-flight"]);

        await act(async () => {
            patchGate.resolve();
            await pinPromise;
        });
    });
});

Deno.test("moveDockItem: reorders within bounds without mutating source and returns null out of bounds", () => {
    const source = [
        "home",
        "apps",
        "notes",
        "ai",
        "settings",
        "trash",
    ] as const;
    assertEquals(moveDockItem(source, 0, -1), null);
    assertEquals(moveDockItem(source, 5, 1), null);
    assertEquals(moveDockItem(source, 4, 1), [
        "home",
        "apps",
        "notes",
        "ai",
        "trash",
        "settings",
    ]);
    assertEquals(moveDockItem(source, 1, -1), [
        "apps",
        "home",
        "notes",
        "ai",
        "settings",
        "trash",
    ]);
    assertEquals(source, ["home", "apps", "notes", "ai", "settings", "trash"]);
    assertEquals(Object.keys(DOCK_SYSTEM_ITEMS), [
        "home",
        "apps",
        "notes",
        "ai",
        "settings",
        "trash",
    ]);
});

Deno.test("DockProvider: migrates legacy fixed/collapsible layouts and isolates manual collapse per account", async () => {
    if (
        typeof (globalThis as { indexedDB?: unknown }).indexedDB === "undefined"
    ) {
        setupMockIndexedDB();
    }

    const keys = [
        "dock_layout:user-legacy-fixed",
        "dock_layout:user-legacy-collapsible",
        "dock_layout:user-fresh",
    ] as const;
    await setLocal(keys[0], {
        edge: "left",
        mode: "fixed",
        collapsed: true,
        ballSide: "right",
        ballY: 0.3,
    });
    await setLocal(keys[1], {
        edge: "right",
        mode: "collapsible",
        collapsed: true,
        ballSide: "right",
        ballY: 0.8,
    });

    const fetchMock: typeof fetch = (input) =>
        Promise.resolve(
            String(input).includes("/api/webapps")
                ? okEnvelopeResponse([])
                : defaultDockResponse(),
        );

    try {
        await withDockSession(
            "user-fresh",
            fetchMock,
            async ({ dock, renderUser }) => {
                assertEquals(dock().layout, {
                    edge: "bottom",
                    collapsed: false,
                    ballSide: "left",
                    ballY: 0.5,
                    autoHide: false,
                });

                await act(async () => {
                    dock().setLayout({
                        collapsed: true,
                        edge: "top",
                        autoHide: true,
                    });
                    await flushMicrotasks(6);
                });
                const expectedFresh = {
                    edge: "top",
                    collapsed: true,
                    ballSide: "left",
                    ballY: 0.5,
                    autoHide: true,
                };
                assertEquals(dock().layout, expectedFresh);
                assertEquals(await getLocal(keys[2]), expectedFresh);

                await renderUser("user-legacy-fixed");
                assertEquals(dock().layout, {
                    edge: "left",
                    collapsed: false,
                    ballSide: "right",
                    ballY: 0.3,
                    autoHide: false,
                });

                await renderUser("user-legacy-collapsible");
                assertEquals(dock().layout, {
                    edge: "right",
                    collapsed: true,
                    ballSide: "right",
                    ballY: 0.8,
                    autoHide: false,
                });
                assertEquals(await getLocal(keys[2]), expectedFresh);
            },
        );
    } finally {
        await Promise.all(keys.map((key) => deleteLocal(key)));
    }
});

Deno.test("DockProvider: window.focus respects 30s cooldown while manual refreshApps bypasses it", async () => {
    const NativeEvent = globalThis.Event;
    const originalDateNow = Date.now;
    let now = 1_000_000;
    Date.now = () => now;

    let prefsRequests = 0;
    let webappsRequests = 0;
    const fetchMock: typeof fetch = (input) => {
        if (String(input).includes("/api/webapps")) {
            webappsRequests++;
            return Promise.resolve(okEnvelopeResponse([]));
        }
        prefsRequests++;
        return Promise.resolve(defaultDockResponse());
    };

    const fireFocus = () =>
        act(async () => {
            globalThis.dispatchEvent(new NativeEvent("focus"));
            await Promise.resolve();
        });

    try {
        await withDockSession("user-cooldown", fetchMock, async ({ dock }) => {
            assertEquals([prefsRequests, webappsRequests], [1, 1]);

            now += 15_000;
            await fireFocus();
            assertEquals([prefsRequests, webappsRequests], [1, 1]);

            await act(async () => {
                await dock().refreshApps();
            });
            assertEquals([prefsRequests, webappsRequests], [2, 2]);

            now += 10_000;
            await fireFocus();
            assertEquals([prefsRequests, webappsRequests], [2, 2]);

            now += 25_000;
            await fireFocus();
            assertEquals([prefsRequests, webappsRequests], [3, 3]);
        });
    } finally {
        Date.now = originalDateNow;
    }
});
