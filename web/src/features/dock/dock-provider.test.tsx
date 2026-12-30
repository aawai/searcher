import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { act, useEffect } from "react";
import {
    type DockContextValue,
    DockProvider,
    DockProviderSession,
    useDock,
} from "./DockProvider.tsx";
import { AppState, useAppState } from "../../app/state.tsx";
import { writeFirstFrameOwner, writeFirstFrameUser } from "../../app/appearance-first-frame.ts";
import { DOCK_SYSTEM_ITEMS, moveDockItem } from "./DockOrderList.tsx";
import type { PreferencesDto } from "@shared/contracts.ts";
import { DEFAULT_DOCK_PREFERENCES } from "@shared/dock.ts";
import { deleteLocal, getLocal, setLocal } from "../../lib/local.ts";
import {
    clearAllSnapshots,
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

test("DockProvider: synchronous consecutive setPinned and setSystemVisible calls chain without dropping earlier items", async () => {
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
        assertEquals(
            sentPatches.map((p) => p.dock.appIds),
            [["app-1"], ["app-1", "app-2"]],
        );
        assertEquals(dock().preferences.appIds, ["app-1", "app-2"]);

        await act(async () => {
            await Promise.all([
                dock().setSystemVisible("home", false),
                dock().setSystemVisible("ai", false),
            ]);
        });
        assertEquals(
            sentPatches.slice(2).map((p) => p.dock.hiddenSystemIds),
            [["home"], ["home", "ai"]],
        );
        assertEquals(dock().preferences.hiddenSystemIds, ["home", "ai"]);

        await act(async () => {
            await dock().setSystemVisible("home", true);
        });
        assertEquals(dock().preferences.hiddenSystemIds, ["ai"]);
    });
});

test("DockProvider: unmount prevents queued second mutation task from sending requests after session unmounted", async () => {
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

for (const local of [true, false]) {
    test("同账号首次登录确认保留排队的任务栏偏好，本机覆盖=" + local, async () => {
        const original = globalThis.indexedDB;
        setupMockIndexedDB();
        const user = { id: "dock-first-" + local, username: "alice", displayName: "Alice", role: "user" as const };
        const session = Promise.withResolvers<Response>();
        const patches: string[][] = [];
        try {
            await withMockFetch(async (input, init) => {
                if (requestUrl(input) === "/api/auth/session") return session.promise;
                if (requestUrl(input) === "/api/webapps") return okEnvelopeResponse([]);
                if (init?.method === "PATCH" && typeof init.body === "string") {
                    const { dock } = JSON.parse(init.body) as Pick<PreferencesDto, "dock">;
                    patches.push(dock.appIds);
                    return okEnvelopeResponse({ dock });
                }
                return defaultDockResponse();
            }, () => withMounted(async (ctx) => {
                writeFirstFrameOwner(localStorage, user.id);
                writeFirstFrameUser(localStorage, user);
                let state!: ReturnType<typeof useAppState>;
                let dock!: DockContextValue;
                function Probe() {
                    state = useAppState();
                    dock = useDock();
                    return null;
                }
                await ctx.render(<AppState><DockProvider><Probe /></DockProvider></AppState>);
                const submitted = Promise.withResolvers<{ user: typeof user }>();
                let login!: Promise<void>;
                await ctx.actFlush(() => { login = state.login(() => submitted.promise); });
                if (local) await ctx.actFlush(() => state.setDeviceLocalAppearanceOverride(true));
                let writes!: Promise<void[]>;
                await ctx.actFlush(() => {
                    writes = Promise.all([dock.setPinned("first", true), dock.setPinned("second", true)]);
                });
                assertEquals(patches, []);
                await ctx.actFlush(async () => {
                    submitted.resolve({ user });
                    await Promise.all([login, writes]);
                    session.resolve(okEnvelopeResponse({ user: null }));
                });
                const expected = ["first", "second"];
                assertEquals(dock.preferences.appIds, expected);
                if (local) {
                    assertEquals(patches, []);
                    const saved = await getLocal<PreferencesDto["dock"]>("dock_local_prefs:" + user.id);
                    assertEquals(saved?.appIds, expected);
                } else {
                    assertEquals(patches, [["first"], expected]);
                    assertEquals((await state.loadPreferences())?.dock.appIds, expected);
                }
            }));
        } finally {
            globalThis.indexedDB = original;
        }
    });
}

test("同账号重新登录后，旧任务栏请求不能覆盖新偏好或继续发送排队写入", async () => {
    const oldPatch = Promise.withResolvers<Response>();
    const sent = Promise.withResolvers<void>();
    let patches = 0;
    let epoch = 1;
    await withMockFetch(async (_input, init) => {
        if (init?.method === "PATCH") {
            patches++;
            sent.resolve();
            return oldPatch.promise;
        }
        return defaultDockResponse();
    }, () => withMounted(async ({ render, actFlush, host }) => {
        let dock!: DockContextValue;
        const session = (generation: number) => (
            <DockProviderSession
                userId="same-account"
                isSessionCurrent={() => epoch === generation}
                loadPreferences={async () => ({
                    dock: { ...DEFAULT_DOCK_PREFERENCES, appIds: ["session-" + generation] },
                } as PreferencesDto)}
                loadWebApps={async () => []}
            >
                <Harness onDock={(value) => { dock = value; }} />
            </DockProviderSession>
        );
        await render(session(1));
        let writes!: Promise<void[]>;
        await actFlush(() => {
            writes = Promise.all([dock.setPinned("old", true), dock.setPinned("queued", true)]);
        });
        await sent.promise;
        epoch = 2;
        await render(session(2));
        await actFlush(async () => {
            oldPatch.resolve(defaultDockResponse());
            await writes;
        });
        assertEquals(patches, 1);
        assertEquals(host.textContent, "session-2");
    }));
});

test("DockProvider: refreshApps does not overwrite pending in-flight optimistic mutation", async () => {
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
                }),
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

test("moveDockItem: reorders within bounds without mutating source and returns null out of bounds", () => {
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

test("DockProvider: migrates legacy fixed/collapsible layouts and isolates manual collapse per account", async () => {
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

test("DockProvider: window.focus respects 30s cooldown while manual refreshApps bypasses it", async () => {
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
            globalThis.dispatchEvent(new Event("focus"));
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

test("DockProvider: memoizes context value across parent re-renders and renders IDB snapshots before network settles", async () => {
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
        const url = requestUrl(input);
        return netGate.promise.then(() =>
            url.includes("/api/webapps")
                ? okEnvelopeResponse([{ ...cachedApp, name: "Fresh App" }])
                : okEnvelopeResponse({
                      dock: {
                          ...DEFAULT_DOCK_PREFERENCES,
                          appIds: ["app-fresh"],
                      },
                  }),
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
            assertEquals(seenValues.at(-1)?.preferences.appIds, ["app-cached"]);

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
            assertEquals(seenValues.at(-1)?.preferences.appIds, ["app-fresh"]);
            assertEquals(
                (await readSnapshot<typeof cachedPrefs>(userId, "dock-prefs"))
                    ?.appIds,
                ["app-fresh"],
            );
        });
    });
});

test("DockProvider: pre-confirm GET does not persist dock-prefs snapshot when session confirmation resolves false", async () => {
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

test("DockProvider: deviceLocalOverride keeps dock changes local, skips server overwrite on refresh, and restores cloud when turned off", async () => {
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
                            <Harness
                                onDock={(d) => {
                                    latest = d;
                                }}
                            />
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
                (
                    await readSnapshot<PreferencesDto["dock"]>(
                        userId,
                        "dock-prefs",
                    )
                )?.appIds,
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
                (
                    await readSnapshot<PreferencesDto["dock"]>(
                        userId,
                        "dock-prefs",
                    )
                )?.appIds,
                ["cloud-app"],
            );
        });
    });
});

test("DockProvider: in-flight cloud PATCH resolving after enabling deviceLocalOverride does not clobber local dock edits", async () => {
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
                            <Harness
                                onDock={(d) => {
                                    latest = d;
                                }}
                            />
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
                (
                    await readSnapshot<PreferencesDto["dock"]>(
                        userId,
                        "dock-prefs",
                    )
                )?.appIds,
                ["stale-server-app", "local-override-app"],
            );
        });
    });
});

function requestUrl(input: RequestInfo | URL): string {
    if (typeof input === "string") return input;
    if (input instanceof URL) return input.href;
    return input.url;
}

test("DockProvider: deviceLocalOverride hydrates local dock-prefs even when network settles before IDB snapshot read", async () => {
    if (
        typeof (globalThis as { indexedDB?: unknown }).indexedDB === "undefined"
    ) {
        setupMockIndexedDB();
    }
    const userId = "user-dock-local-race";
    const localPrefsKey = `dock_local_prefs:${userId}`;
    const localApp = {
        id: "local-app-1",
        name: "Local App 1",
        url: "https://example.com",
        icon: "",
        sortOrder: 0,
        groupId: null,
        openMode: "global" as const,
        createdAt: 1,
        updatedAt: 1,
    };
    await writeSnapshot(userId, "dock-prefs", {
        ...DEFAULT_DOCK_PREFERENCES,
        appIds: ["local-app-1"],
    });
    const fetchMock: typeof fetch = (input) => {
        const url = requestUrl(input);
        if (url.includes("/api/webapps")) {
            return Promise.resolve(okEnvelopeResponse([localApp]));
        }
        return Promise.resolve(
            okEnvelopeResponse({
                dock: { ...DEFAULT_DOCK_PREFERENCES, appIds: ["cloud-app"] },
            }),
        );
    };

    try {
        await withMockFetch(fetchMock, async () => {
            await withMounted(async (ctx) => {
                let latest: DockContextValue | null = null;
                await act(async () => {
                    ctx.root.render(
                        <DockProviderSession
                            userId={userId}
                            deviceLocalOverride
                        >
                            <Harness
                                onDock={(d) => {
                                    latest = d;
                                }}
                            />
                        </DockProviderSession>,
                    );
                    await flushMicrotasks(12);
                });
                assertEquals(latest!.ready, true);
                assertEquals(latest!.preferences.appIds, ["local-app-1"]);
            });
        });
    } finally {
        await deleteLocal(localPrefsKey);
    }
});

test("DockProvider: deviceLocalOverride forced refreshApps before initial local read finishes still hydrates local dock-prefs", async () => {
    if (
        typeof (globalThis as { indexedDB?: unknown }).indexedDB === "undefined"
    ) {
        setupMockIndexedDB();
    }
    const userId = "user-dock-local-force-race";
    const localPrefsKey = `dock_local_prefs:${userId}`;
    await writeSnapshot(userId, "dock-prefs", {
        ...DEFAULT_DOCK_PREFERENCES,
        appIds: ["local-app-2"],
    });
    const firstNetGate = Promise.withResolvers<void>();
    let prefsCalls = 0;
    const fetchMock: typeof fetch = (input) => {
        const url = requestUrl(input);
        const isWebApps = url.includes("/api/webapps");
        const isFirstWave = isWebApps ? prefsCalls === 1 : ++prefsCalls === 1;
        const respond = () =>
            isWebApps
                ? okEnvelopeResponse([])
                : okEnvelopeResponse({
                      dock: {
                          ...DEFAULT_DOCK_PREFERENCES,
                          appIds: ["cloud-app"],
                      },
                  });
        return isFirstWave
            ? firstNetGate.promise.then(respond)
            : Promise.resolve(respond());
    };

    try {
        await withMockFetch(fetchMock, async () => {
            await withMounted(async (ctx) => {
                let latest: DockContextValue | null = null;
                await act(async () => {
                    ctx.root.render(
                        <DockProviderSession
                            userId={userId}
                            deviceLocalOverride
                        >
                            <Harness
                                onDock={(d) => {
                                    latest = d;
                                }}
                            />
                        </DockProviderSession>,
                    );
                });
                // Initial network is still gated while we trigger a forced refresh.
                assertEquals(prefsCalls, 1);
                await act(async () => {
                    const refreshed = latest!.refreshApps();
                    firstNetGate.resolve();
                    await refreshed;
                    await flushMicrotasks(12);
                });
                assertEquals(latest!.preferences.appIds, ["local-app-2"]);
            });
        });
    } finally {
        await deleteLocal(localPrefsKey);
    }
});

test("DockProvider: offline fallback restores both webapps and dock-prefs when network fails faster than IDB", async () => {
    if (
        typeof (globalThis as { indexedDB?: unknown }).indexedDB === "undefined"
    ) {
        setupMockIndexedDB();
    }
    const userId = "user-dock-offline-prefs";
    const cachedApp = {
        id: "cached-app-1",
        name: "Cached Offline App",
        url: "https://example.com",
        icon: "",
        sortOrder: 0,
        groupId: null,
        openMode: "global" as const,
        createdAt: 1,
        updatedAt: 1,
    };
    await writeSnapshot(userId, OFFLINE_SNAPSHOT_KEYS.WEBAPPS, {
        apps: [cachedApp],
        groups: [],
    });
    await writeSnapshot(userId, "dock-prefs", {
        ...DEFAULT_DOCK_PREFERENCES,
        appIds: ["cached-app-1"],
    });
    const fetchMock: typeof fetch = () =>
        Promise.reject(new TypeError("Failed to fetch"));

    await withMockFetch(fetchMock, async () => {
        await withMounted(async (ctx) => {
            let latest: DockContextValue | null = null;
            await act(async () => {
                ctx.root.render(
                    <DockProviderSession
                        userId={userId}
                        deviceLocalOverride={false}
                    >
                        <Harness
                            onDock={(d) => {
                                latest = d;
                            }}
                        />
                    </DockProviderSession>,
                );
                await flushMicrotasks(12);
            });
            assertEquals(latest!.ready, true);
            assertEquals(latest!.apps.length, 1);
            assertEquals(latest!.preferences.appIds, ["cached-app-1"]);
        });
    });
});

test("DockProvider: enabling deviceLocalOverride snapshots loaded cloud dock locally and survives clearAllSnapshots across remount, disabling clears local override key", async () => {
    if (
        typeof (globalThis as { indexedDB?: unknown }).indexedDB === "undefined"
    ) {
        setupMockIndexedDB();
    }
    const userId = "user-dock-override-persist";
    const localPrefsKey = `dock_local_prefs:${userId}`;
    let serverAppIds = ["cloud-pin-1"];
    const fetchMock: typeof fetch = (input) => {
        const url = requestUrl(input);
        if (url.includes("/api/webapps")) {
            return Promise.resolve(okEnvelopeResponse([]));
        }
        return Promise.resolve(
            okEnvelopeResponse({
                dock: { ...DEFAULT_DOCK_PREFERENCES, appIds: serverAppIds },
            }),
        );
    };

    try {
        await withMockFetch(fetchMock, async () => {
            await withMounted(async (ctx) => {
                let latest: DockContextValue | null = null;
                const renderWith = (
                    deviceLocalOverride: boolean,
                    mountKey: number,
                ) =>
                    act(async () => {
                        ctx.root.render(
                            <DockProviderSession
                                key={mountKey}
                                userId={userId}
                                deviceLocalOverride={deviceLocalOverride}
                            >
                                <Harness
                                    onDock={(d) => {
                                        latest = d;
                                    }}
                                />
                            </DockProviderSession>,
                        );
                        await flushMicrotasks(12);
                    });

                await renderWith(false, 1);
                assertEquals(latest!.preferences.appIds, ["cloud-pin-1"]);

                await renderWith(true, 1);
                await clearAllSnapshots();
                serverAppIds = ["other-cloud"];

                await renderWith(true, 2);
                assertEquals(latest!.preferences.appIds, ["cloud-pin-1"]);

                await renderWith(false, 2);
                assertEquals(latest!.preferences.appIds, ["other-cloud"]);
                assertEquals(await getLocal(localPrefsKey), undefined);
            });
        });
    } finally {
        await deleteLocal(localPrefsKey);
    }
});

test("DockProvider: SWR does not mark ready with empty appIds when WEBAPPS snapshot exists without dock-prefs while network is pending", async () => {
    if (
        typeof (globalThis as { indexedDB?: unknown }).indexedDB === "undefined"
    ) {
        setupMockIndexedDB();
    }
    const userId = "user-dock-swr-no-prefs";
    const cachedApp = {
        id: "server-pin",
        name: "Server Pinned App",
        url: "https://example.com",
        icon: "",
        sortOrder: 0,
        groupId: null,
        openMode: "global" as const,
        createdAt: 1,
        updatedAt: 1,
    };
    await writeSnapshot(userId, OFFLINE_SNAPSHOT_KEYS.WEBAPPS, {
        apps: [cachedApp],
        groups: [],
    });
    const netGate = Promise.withResolvers<void>();
    const fetchMock: typeof fetch = (input) => {
        const url = requestUrl(input);
        return netGate.promise.then(() =>
            url.includes("/api/webapps")
                ? okEnvelopeResponse([cachedApp])
                : okEnvelopeResponse({
                      dock: {
                          ...DEFAULT_DOCK_PREFERENCES,
                          appIds: ["server-pin"],
                      },
                  }),
        );
    };

    await withMockFetch(fetchMock, async () => {
        await withMounted(async (ctx) => {
            let latest: DockContextValue | null = null;
            await act(async () => {
                ctx.root.render(
                    <DockProviderSession
                        userId={userId}
                        deviceLocalOverride={false}
                    >
                        <Harness
                            onDock={(d) => {
                                latest = d;
                            }}
                        />
                    </DockProviderSession>,
                );
                await flushMicrotasks(8);
            });
            assertEquals(latest!.ready, false);

            netGate.resolve();
            await act(async () => {
                await flushMicrotasks(10);
            });
            assertEquals(latest!.ready, true);
            assertEquals(latest!.preferences.appIds, ["server-pin"]);
        });
    });
});

test("DockProvider: userId transition from null to user with deviceLocalOverride enabled preserves existing dock_local_prefs", async () => {
    if (
        typeof (globalThis as { indexedDB?: unknown }).indexedDB === "undefined"
    ) {
        setupMockIndexedDB();
    }
    const userId = "user-dock-login-override";
    const localPrefsKey = `dock_local_prefs:${userId}`;
    await setLocal(localPrefsKey, {
        ...DEFAULT_DOCK_PREFERENCES,
        appIds: ["saved-local-app"],
    });
    const fetchMock: typeof fetch = (input) => {
        const url = requestUrl(input);
        if (url.includes("/api/webapps")) {
            return Promise.resolve(okEnvelopeResponse([]));
        }
        return Promise.resolve(
            okEnvelopeResponse({
                dock: { ...DEFAULT_DOCK_PREFERENCES, appIds: ["cloud-app"] },
            }),
        );
    };

    try {
        await withMockFetch(fetchMock, async () => {
            await withMounted(async (ctx) => {
                let latest: DockContextValue | null = null;
                await act(async () => {
                    ctx.root.render(
                        <DockProviderSession
                            userId={null}
                            deviceLocalOverride={false}
                        >
                            <Harness
                                onDock={(d) => {
                                    latest = d;
                                }}
                            />
                        </DockProviderSession>,
                    );
                    await flushMicrotasks(6);
                });

                await act(async () => {
                    ctx.root.render(
                        <DockProviderSession
                            userId={userId}
                            deviceLocalOverride
                        >
                            <Harness
                                onDock={(d) => {
                                    latest = d;
                                }}
                            />
                        </DockProviderSession>,
                    );
                    await flushMicrotasks(12);
                });
                assertEquals(latest!.preferences.appIds, ["saved-local-app"]);
                assertEquals(
                    (await getLocal<PreferencesDto["dock"]>(localPrefsKey))
                        ?.appIds,
                    ["saved-local-app"],
                );
            });
        });
    } finally {
        await deleteLocal(localPrefsKey);
    }
});

test("DockProvider: unconfirmed session enabling deviceLocalOverride and mutating does not let stale confirm overwrite new edit or persist on rejected confirm", async () => {
    if (
        typeof (globalThis as { indexedDB?: unknown }).indexedDB === "undefined"
    ) {
        setupMockIndexedDB();
    }

    for (const confirmOk of [true, false] as const) {
        const userId = `user-dock-override-confirm-${confirmOk}`;
        const localPrefsKey = `dock_local_prefs:${userId}`;
        const confirmGate = Promise.withResolvers<boolean>();
        const fetchMock: typeof fetch = (input) => {
            const url = requestUrl(input);
            if (url.includes("/api/webapps")) {
                return Promise.resolve(okEnvelopeResponse([]));
            }
            return Promise.resolve(
                okEnvelopeResponse({
                    dock: {
                        ...DEFAULT_DOCK_PREFERENCES,
                        appIds: ["cloud-initial"],
                    },
                }),
            );
        };

        try {
            await withMockFetch(fetchMock, async () => {
                await withMounted(async (ctx) => {
                    let latest: DockContextValue | null = null;
                    const renderWith = (deviceLocalOverride: boolean) =>
                        act(async () => {
                            ctx.root.render(
                                <DockProviderSession
                                    userId={userId}
                                    authConfirmed={false}
                                    awaitSessionConfirmed={() =>
                                        confirmGate.promise
                                    }
                                    deviceLocalOverride={deviceLocalOverride}
                                >
                                    <Harness
                                        onDock={(d) => {
                                            latest = d;
                                        }}
                                    />
                                </DockProviderSession>,
                            );
                            await flushMicrotasks(12);
                        });

                    await renderWith(false);
                    assertEquals(latest!.preferences.appIds, ["cloud-initial"]);

                    await renderWith(true);
                    await act(async () => {
                        await latest!.setPinned("newer-local-app", true);
                        await flushMicrotasks(6);
                    });
                    assertEquals(latest!.preferences.appIds, [
                        "cloud-initial",
                        "newer-local-app",
                    ]);
                    // Before session confirms, neither snapshot nor local override key may be written.
                    assertEquals(
                        await readSnapshot(userId, "dock-prefs"),
                        null,
                    );
                    assertEquals(await getLocal(localPrefsKey), undefined);

                    confirmGate.resolve(confirmOk);
                    await act(async () => {
                        await flushMicrotasks(12);
                    });
                    const expected = confirmOk
                        ? ["cloud-initial", "newer-local-app"]
                        : null;
                    assertEquals(
                        (
                            await readSnapshot<PreferencesDto["dock"]>(
                                userId,
                                "dock-prefs",
                            )
                        )?.appIds ?? null,
                        expected,
                    );
                    assertEquals(
                        (await getLocal<PreferencesDto["dock"]>(localPrefsKey))
                            ?.appIds ?? null,
                        expected,
                    );
                });
            });
        } finally {
            await deleteLocal(localPrefsKey);
        }
    }
});

test("DockProvider: offline refreshApps after online load preserves in-memory preferences instead of reverting to stale snapshot", async () => {
    if (
        typeof (globalThis as { indexedDB?: unknown }).indexedDB === "undefined"
    ) {
        setupMockIndexedDB();
    }
    const userId = "user-dock-offline-no-revert";
    let offline = false;
    const fetchMock: typeof fetch = (input) => {
        if (offline) return Promise.reject(new TypeError("Failed to fetch"));
        const url = requestUrl(input);
        if (url.includes("/api/webapps")) {
            return Promise.resolve(okEnvelopeResponse([]));
        }
        return Promise.resolve(
            okEnvelopeResponse({
                dock: { ...DEFAULT_DOCK_PREFERENCES, appIds: ["live-pin"] },
            }),
        );
    };

    await withMockFetch(fetchMock, async () => {
        await withMounted(async (ctx) => {
            let latest: DockContextValue | null = null;
            await act(async () => {
                ctx.root.render(
                    <DockProviderSession
                        userId={userId}
                        deviceLocalOverride={false}
                    >
                        <Harness
                            onDock={(d) => {
                                latest = d;
                            }}
                        />
                    </DockProviderSession>,
                );
                await flushMicrotasks(12);
            });
            assertEquals(latest!.preferences.appIds, ["live-pin"]);

            // Simulate a stale/lagging IDB snapshot behind the live in-memory preferences.
            await writeSnapshot(userId, "dock-prefs", {
                ...DEFAULT_DOCK_PREFERENCES,
                appIds: ["stale-pin"],
            });
            offline = true;
            await act(async () => {
                await latest!.refreshApps();
                await flushMicrotasks(12);
            });
            assertEquals(latest!.preferences.appIds, ["live-pin"]);
        });
    });
});
