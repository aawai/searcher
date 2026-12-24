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
import {
    OFFLINE_SNAPSHOT_KEYS,
    readSnapshot,
    writeSnapshot,
} from "../../lib/offline-snapshot.ts";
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

Deno.test("DockProvider: memoizes context value across parent re-renders and renders IDB snapshots before network settles", async () => {
    if (
        typeof (globalThis as { indexedDB?: unknown }).indexedDB === "undefined"
    ) {
        setupMockIndexedDB();
    }

    const userId = "user-dock-swr";
    const cachedApp = {
        id: "app-cached",
        name: "Cached App",
        url: "https://example.com",
        icon: "",
        sortOrder: 0,
        groupId: null,
        openMode: "global" as const,
        createdAt: 1,
        updatedAt: 1,
    };
    const cachedPrefs = {
        ...DEFAULT_DOCK_PREFERENCES,
        appIds: ["app-cached"],
    };
    await writeSnapshot(userId, OFFLINE_SNAPSHOT_KEYS.WEBAPPS, {
        apps: [cachedApp],
        groups: [],
    });
    await writeSnapshot(userId, "dock-prefs", cachedPrefs);

    const netGate = Promise.withResolvers<void>();
    const fetchMock: typeof fetch = (input) => {
        const url = String(input);
        return netGate.promise.then(() =>
            url.includes("/api/webapps")
                ? okEnvelopeResponse([{ ...cachedApp, name: "Fresh App" }])
                : okEnvelopeResponse({
                    dock: {
                        ...DEFAULT_DOCK_PREFERENCES,
                        appIds: ["app-fresh"],
                    },
                })
        );
    };

    const seenValues: DockContextValue[] = [];
    await withMockFetch(fetchMock, async () => {
        await withMounted(async (ctx) => {
            function Capture() {
                const dock = useDock();
                useEffect(() => {
                    seenValues.push(dock);
                }, [dock]);
                return <div>{dock.apps[0]?.name ?? ""}</div>;
            }
            const renderShell = (tick: number) =>
                act(async () => {
                    ctx.root.render(
                        <div data-tick={tick}>
                            <DockProviderSession userId={userId}>
                                <Capture />
                            </DockProviderSession>
                        </div>,
                    );
                    await flushMicrotasks(8);
                });

            await renderShell(1);
            // SWR: snapshot content is visible and ready before network settles.
            assertEquals(seenValues.at(-1)?.ready, true);
            assertEquals(seenValues.at(-1)?.apps[0]?.name, "Cached App");
            assertEquals(
                seenValues.at(-1)?.preferences.appIds,
                ["app-cached"],
            );

            // Re-rendering parent with unchanged props preserves exact context value identity.
            const before = seenValues.at(-1)!;
            await renderShell(2);
            assertEquals(seenValues.at(-1), before);

            // Network resolves and reconciles + persists updated dock-prefs snapshot.
            netGate.resolve();
            await act(async () => {
                await flushMicrotasks(10);
            });
            assertEquals(seenValues.at(-1)?.apps[0]?.name, "Fresh App");
            assertEquals(
                seenValues.at(-1)?.preferences.appIds,
                ["app-fresh"],
            );
            assertEquals(
                (await readSnapshot<typeof cachedPrefs>(userId, "dock-prefs"))
                    ?.appIds,
                ["app-fresh"],
            );
        });
    });
});

Deno.test("DockProvider: pre-confirm GET does not persist dock-prefs snapshot when session confirmation resolves false", async () => {
    if (
        typeof (globalThis as { indexedDB?: unknown }).indexedDB === "undefined"
    ) {
        setupMockIndexedDB();
    }

    for (const confirmOk of [false, true] as const) {
        const userId = `user-dock-confirm-${confirmOk}`;
        const confirmGate = Promise.withResolvers<boolean>();
        const fetchMock: typeof fetch = (input) =>
            Promise.resolve(
                String(input).includes("/api/webapps")
                    ? okEnvelopeResponse([])
                    : okEnvelopeResponse({
                        dock: {
                            ...DEFAULT_DOCK_PREFERENCES,
                            appIds: ["other-user-app"],
                        },
                    }),
            );

        await withMockFetch(fetchMock, async () => {
            await withMounted(async (ctx) => {
                await act(async () => {
                    ctx.root.render(
                        <DockProviderSession
                            userId={userId}
                            authConfirmed={false}
                            awaitSessionConfirmed={() => confirmGate.promise}
                        >
                            <Harness onDock={() => {}} />
                        </DockProviderSession>,
                    );
                    await flushMicrotasks(8);
                });

                // Before confirmation settles, GET result must not be persisted.
                assertEquals(await readSnapshot(userId, "dock-prefs"), null);

                confirmGate.resolve(confirmOk);
                await act(async () => {
                    await flushMicrotasks(8);
                });
                const saved = await readSnapshot<PreferencesDto["dock"]>(
                    userId,
                    "dock-prefs",
                );
                assertEquals(
                    saved?.appIds ?? null,
                    confirmOk ? ["other-user-app"] : null,
                );
            });
        });
    }
});

Deno.test("DockProvider: deviceLocalOverride keeps dock changes local, skips server overwrite on refresh, and restores cloud when turned off", async () => {
    if (
        typeof (globalThis as { indexedDB?: unknown }).indexedDB === "undefined"
    ) {
        setupMockIndexedDB();
    }
    const userId = "user-dock-device-local";
    const patchBodies: string[] = [];
    const cloudDock = {
        ...DEFAULT_DOCK_PREFERENCES,
        appIds: ["cloud-app"],
    };
    const fetchMock: typeof fetch = (input, init) => {
        const url = String(input);
        if (url.includes("/api/preferences") && init?.method === "PATCH") {
            patchBodies.push(String(init.body ?? ""));
            return Promise.resolve(okEnvelopeResponse({ dock: cloudDock }));
        }
        if (url.includes("/api/webapps")) {
            return Promise.resolve(okEnvelopeResponse([]));
        }
        return Promise.resolve(okEnvelopeResponse({ dock: cloudDock }));
    };

    await withMockFetch(fetchMock, async () => {
        await withMounted(async (ctx) => {
            let latest: DockContextValue | null = null;
            const renderWithOverride = (deviceLocalOverride: boolean) =>
                act(async () => {
                    ctx.root.render(
                        <DockProviderSession
                            userId={userId}
                            deviceLocalOverride={deviceLocalOverride}
                        >
                            <Harness onDock={(d) => {
                                latest = d;
                            }} />
                        </DockProviderSession>,
                    );
                    await flushMicrotasks(10);
                });

            await renderWithOverride(true);
            // Server dock must not overwrite local dock while override is active.
            assertEquals(latest!.preferences.appIds, []);

            // Local pin persists to local snapshot with zero PATCH calls.
            await act(async () => {
                await latest!.setPinned("local-app", true);
                await flushMicrotasks(8);
            });
            assertEquals(latest!.preferences.appIds, ["local-app"]);
            assertEquals(patchBodies.length, 0);
            assertEquals(
                (await readSnapshot<PreferencesDto["dock"]>(
                    userId,
                    "dock-prefs",
                ))?.appIds,
                ["local-app"],
            );

            // Disabling override pulls cloud dock and restores local snapshot.
            await renderWithOverride(false);
            await act(async () => {
                await flushMicrotasks(10);
            });
            assertEquals(latest!.preferences.appIds, ["cloud-app"]);
            assertEquals(patchBodies.length, 0);
            assertEquals(
                (await readSnapshot<PreferencesDto["dock"]>(
                    userId,
                    "dock-prefs",
                ))?.appIds,
                ["cloud-app"],
            );
        });
    });
});

Deno.test("DockProvider: in-flight cloud PATCH resolving after enabling deviceLocalOverride does not clobber local dock edits", async () => {
    if (
        typeof (globalThis as { indexedDB?: unknown }).indexedDB === "undefined"
    ) {
        setupMockIndexedDB();
    }
    const userId = "user-dock-inflight-race";
    const initialDock = { ...DEFAULT_DOCK_PREFERENCES, appIds: [] };
    const staleServerDock = {
        ...DEFAULT_DOCK_PREFERENCES,
        appIds: ["stale-server-app"],
    };
    const delayedPatch = Promise.withResolvers<Response>();
    let patchCount = 0;
    const fetchMock: typeof fetch = (input, init) => {
        const url = String(input);
        if (url.includes("/api/preferences") && init?.method === "PATCH") {
            patchCount++;
            return delayedPatch.promise;
        }
        if (url.includes("/api/webapps")) {
            return Promise.resolve(okEnvelopeResponse([]));
        }
        return Promise.resolve(okEnvelopeResponse({ dock: initialDock }));
    };

    await withMockFetch(fetchMock, async () => {
        await withMounted(async (ctx) => {
            let latest: DockContextValue | null = null;
            const renderWithOverride = (deviceLocalOverride: boolean) =>
                act(async () => {
                    ctx.root.render(
                        <DockProviderSession
                            userId={userId}
                            deviceLocalOverride={deviceLocalOverride}
                        >
                            <Harness onDock={(d) => {
                                latest = d;
                            }} />
                        </DockProviderSession>,
                    );
                    await flushMicrotasks(10);
                });

            await renderWithOverride(false);

            // Start a cloud PATCH that stays in flight.
            let inflight: Promise<void> | null = null;
            await act(async () => {
                inflight = latest!.setPinned("stale-server-app", true);
                await flushMicrotasks(4);
            });
            assertEquals(patchCount, 1);

            // Flip deviceLocalOverride on and make a local edit before PATCH resolves.
            await renderWithOverride(true);
            await act(async () => {
                await latest!.setPinned("local-override-app", true);
                await flushMicrotasks(6);
            });
            assertEquals(latest!.preferences.appIds, [
                "stale-server-app",
                "local-override-app",
            ]);
            assertEquals(patchCount, 1);

            // Now resolve the stale PATCH; local state & snapshot must remain intact.
            await act(async () => {
                delayedPatch.resolve(
                    okEnvelopeResponse({ dock: staleServerDock }),
                );
                await inflight;
                await flushMicrotasks(8);
            });
            assertEquals(latest!.preferences.appIds, [
                "stale-server-app",
                "local-override-app",
            ]);
            assertEquals(
                (await readSnapshot<PreferencesDto["dock"]>(
                    userId,
                    "dock-prefs",
                ))?.appIds,
                ["stale-server-app", "local-override-app"],
            );
        });
    });
});
