import { test, vi } from "vitest";
import { DraftStore } from "../features/ask/draft-store.ts";
import { captureDraftCleanup, draftKeys, epochKey, ownerPrefix } from "./session-drafts.ts";
import * as localDrafts from "../features/documents/local-drafts.ts";
import { assertEquals, assertRejects } from "@std/assert";
import { act, createElement, StrictMode, useLayoutEffect } from "react";
import type { UserDto } from "@shared/contracts.ts";
import { api, ApiError, json, sessionConfirmGate } from "../lib/api.ts";
import {
    OFFLINE_SNAPSHOT_KEYS,
    readSnapshot,
    writeSnapshot,
} from "../lib/offline-snapshot.ts";
import { getLocal, setLocal, deleteLocal } from "../lib/local.ts";
import { setupMockIndexedDB } from "../lib/test-mock-idb.ts";
import {
    flushMicrotasks,
    okEnvelopeResponse,
    requestPath,
    withMockFetch,
} from "../testing/helpers.ts";
import { withMounted } from "../testing/react.ts";
import {
    readFirstFrameOwner,
    readFirstFrameUser,
    writeFirstFrameOwner,
    writeFirstFrameUser,
} from "./appearance-first-frame.ts";
import {
    appearanceFromInitialPreferences,
    extractGuestRegistrationPreferences,
} from "./registration-appearance.ts";
import { getCachedDocumentAssets, listDocumentAssets } from "../features/documents/document-attachments-api.ts";
import { fetchDocumentLockStatus, getCachedDocumentLockStatus } from "../features/documents/document-lock-api.ts";
import {
    type Appearance,
    AppState,
    AuthGate,
    type AuthState,
    handleAuthCheckResult,
    normalizeAppearance,
    startAppearancePrefetch,
    useAppState,
} from "./state.tsx";
import {
    type AppearanceSyncQueue,
    createAppearanceOwnerStore,
    queueAppearanceSync,
} from "./appearance-sync.ts";

function signIn(state: AuthState, user: UserDto) {
    return state.login(() => Promise.resolve({ user }));
}

function makeStore(opts: {
    userId?: string | null;
    initial?: Appearance;
    normalize?: (raw: unknown) => Appearance;
    db?: Map<string, Appearance>;
    readLocal?: (key: string) => Promise<unknown>;
    writeLocal?: (key: string, value: Appearance) => Promise<void>;
    onChange?: (next: Appearance) => void;
    onHydrated?: () => void;
}) {
    const db = opts.db ?? new Map<string, Appearance>();
    return createAppearanceOwnerStore<Appearance>({
        userId: opts.userId ?? null,
        initial: opts.initial ?? normalizeAppearance({}),
        normalize: opts.normalize ?? normalizeAppearance,
        readLocal: opts.readLocal ?? ((key) => Promise.resolve(db.get(key))),
        writeLocal: opts.writeLocal ?? ((key, value) => {
            db.set(key, value);
            return Promise.resolve();
        }),
        onChange: opts.onChange ?? (() => {}),
        onHydrated: opts.onHydrated,
    });
}

const comp = <X, Y>(focalX: X, focalY: Y) => ({
    composition: { focalX, focalY },
});

test("AppState: handleAuthCheckResult handles anonymous, 401, 503, network error, and recovery", () => {
    const alice: UserDto = {
        id: "u1",
        username: "alice",
        displayName: "Alice",
        role: "user",
    };
    const bob: UserDto = {
        id: "u2",
        username: "bob",
        displayName: "Bob",
        role: "user",
    };
    const check = (
        user: UserDto | null,
        connectionError: boolean,
        event: Parameters<typeof handleAuthCheckResult>[1],
        expUser: UserDto | null,
        expErr: boolean,
    ) => assertEquals(handleAuthCheckResult({ user, connectionError }, event), {
        user: expUser,
        connectionError: expErr,
    });

    check(null, true, { type: "success", user: null }, null, false);
    check(
        null,
        false,
        { type: "error", error: new ApiError(401, "未登录") },
        null,
        false,
    );
    check(
        alice,
        false,
        { type: "error", error: new ApiError(503, "服务不可用") },
        alice,
        true,
    );
    check(
        null,
        false,
        { type: "error", error: new TypeError("Failed to fetch") },
        null,
        true,
    );
    check(null, true, { type: "success", user: bob }, bob, false);
});

test("Appearance: normalizes glass tier, tab icon, theme, accent, toggles, and ignores legacy icon size", () => {
    for (
        const [raw, field, expected] of [
            [{ glassIntensity: "clear" }, "glassIntensity", "clear"],
            [{ glassIntensity: "off" }, "glassIntensity", "off"],
            [{ searchOpacity: 0.4 }, "glassIntensity", "clear"],
            [{ glassIntensity: "frosted" }, "glassIntensity", "clear"],
            [{ glassIntensity: "soft" }, "glassIntensity", "clear"],
            [{ glassIntensity: "regular" }, "glassIntensity", "clear"],
            [{ visualStyle: "vivid" }, "visualStyle", "vivid"],
            [{ visualStyle: "pebble" }, "visualStyle", "pebble"],
            [{ visualStyle: "retro" }, "visualStyle", "retro"],
            [{ visualStyle: "neon" }, "visualStyle", "standard"],
            [{ shape: "pill" }, "shape", "rounded"],
            [{ tabIcon: "keycap" }, "tabIcon", "keycap"],
            [{}, "tabIcon", "editorial"],
            [{ tabIcon: "glass" }, "tabIcon", "editorial"],
            [{}, "theme", "system"],
            [{ theme: "contrast" }, "theme", "system"],
            [{ accent: "blue" }, "accent", "blue"],
            [{ accent: "orange" }, "accent", "orange"],
            [{ accent: "wallpaper" }, "accent", "wallpaper"],
            [{ accent: "cyan" }, "accent", "wallpaper"],
            [{ accent: "emerald" }, "accent", "wallpaper"],
            [{ accent: "amber" }, "accent", "wallpaper"],
            [undefined, "accent", "wallpaper"],
            [{ accent: "neon" }, "accent", "wallpaper"],
        ] as const
    ) {
        assertEquals(normalizeAppearance(raw)[field], expected);
    }

    for (
        const theme of [
            "system",
            "light",
            "dark",
            "high-contrast-light",
            "high-contrast-dark",
        ] as const
    ) {
        assertEquals(normalizeAppearance({ theme }).theme, theme);
    }

    for (const webAppIconSize of ["compact", "default", "large", "unknown"]) {
        const res = normalizeAppearance({
            webAppIconSize,
            showAppLabels: false,
        });
        assertEquals([res.showAppLabels, "webAppIconSize" in res], [
            false,
            false,
        ]);
    }

    const pickMasthead = (raw: unknown) => {
        const a = normalizeAppearance(raw);
        return [
            a.showHomeDate,
            a.showHomeTime,
            a.showHomeContinue,
            a.homeMastheadCollapsed,
        ];
    };
    assertEquals(pickMasthead({}), [true, false, true, true]);
    assertEquals(
        pickMasthead({
            showHomeDate: false,
            showHomeTime: true,
            showHomeContinue: false,
            homeMastheadCollapsed: false,
        }),
        [false, true, false, false],
    );
    assertEquals(
        pickMasthead({
            showHomeDate: "no",
            showHomeTime: 1,
            showHomeContinue: null,
            homeMastheadCollapsed: "no",
        }),
        [true, false, true, true],
    );
});

test("Appearance: wallpaper presentations, dual light/dark data assets, oversized and malformed inputs", () => {
    const first = "https://example.com/left.png";
    const second = "https://example.com/right.png";
    const remote = normalizeAppearance({
        wallpaper: second,
        wallpaperPresentations: {
            [first]: comp(0.2, 0.3),
            [second]: comp(0.8, 0.7),
        },
    });
    assertEquals(remote.wallpaperPresentations[first].composition, {
        focalX: 0.2,
        focalY: 0.3,
    });
    assertEquals(remote.wallpaperPresentations[second].composition, {
        focalX: 0.8,
        focalY: 0.7,
    });

    const current = "data:image/png;base64,aGVsbG8=";
    const previous = "data:image/png;base64,b2xk";
    const guestImg = normalizeAppearance({
        wallpaper: current,
        wallpaperPresentations: {
            [current]: comp(0.2, 0.3),
            [previous]: comp(0.8, 0.7),
        },
    });
    assertEquals(guestImg.wallpaper, current);
    assertEquals(guestImg.wallpaperPresentations[current] !== undefined, true);
    assertEquals(guestImg.wallpaperPresentations[previous], undefined);

    const oversized = "data:image/png;base64," +
        "A".repeat(4 * Math.ceil(5 * 1024 * 1024 / 3) + 4);
    assertEquals(normalizeAppearance({ wallpaper: oversized }).wallpaper, "");

    const malformed = normalizeAppearance({
        wallpaper: "https://example.com/test.png",
        wallpaperPresentations: {
            "https://example.com/test.png": comp("bad", null),
        },
    });
    assertEquals(
        malformed.wallpaperPresentations["https://example.com/test.png"]
            .composition,
        { focalX: 0.5, focalY: 0.5 },
    );

    const lightData = "data:image/png;base64,bGlnaHQ=";
    const darkData = "data:image/png;base64,ZGFyaw==";
    const staleData = "data:image/png;base64,c3RhbGU=";
    const dual = normalizeAppearance({
        wallpaper: lightData,
        darkWallpaperMode: "ambient",
        darkWallpaper: darkData,
        wallpaperPresentations: {
            [lightData]: comp(0.2, 0.4),
            [darkData]: comp(0.7, 0.8),
            [staleData]: comp(0.1, 0.1),
        },
    });
    assertEquals([dual.darkWallpaperMode, dual.wallpaper, dual.darkWallpaper], [
        "ambient",
        lightData,
        darkData,
    ]);
    assertEquals(dual.wallpaperPresentations[lightData]?.composition, {
        focalX: 0.2,
        focalY: 0.4,
    });
    assertEquals(dual.wallpaperPresentations[darkData]?.composition, {
        focalX: 0.7,
        focalY: 0.8,
    });
    assertEquals(dual.wallpaperPresentations[staleData], undefined);

    assertEquals(
        normalizeAppearance({
            darkWallpaperMode: "auto" as unknown as "follow",
        }).darkWallpaperMode,
        "follow",
    );
    const invalidDark = normalizeAppearance({
        darkWallpaperMode: "unknown" as unknown as "follow",
        darkWallpaper: "http://insecure.example.com/bg.jpg",
    });
    assertEquals([invalidDark.darkWallpaperMode, invalidDark.darkWallpaper], [
        "follow",
        "",
    ]);
});

test("Appearance sync: a failed patch remains queued for an explicit retry", async () => {
    const queue: AppearanceSyncQueue = {
        owner: "user-a",
        tail: Promise.resolve(),
        pending: { theme: "dark" },
        reconciled: {},
    };
    const calls: Record<string, unknown>[] = [];
    const failure = new Error("temporarily unavailable");
    let shouldFail = true;
    let succeeded = false;
    const failures: unknown[] = [];
    const retry = () =>
        queueAppearanceSync(
            queue,
            "user-a",
            () => queue.owner === "user-a",
            (patch) => {
                calls.push({ ...patch });
                return shouldFail ? Promise.reject(failure) : Promise.resolve();
            },
            () => succeeded = true,
            (error) => failures.push(error),
        );

    try {
        await retry();
    } catch {
        // Expected failure leaves patch queued.
    }
    assertEquals(queue.pending, { theme: "dark" });
    assertEquals(failures, [failure]);

    shouldFail = false;
    await retry();
    assertEquals(calls, [{ theme: "dark" }, { theme: "dark" }]);
    assertEquals(queue.pending, {});
    assertEquals(succeeded, true);
});

test("Appearance store: anonymous local upload waits for IndexedDB commit and survives reload without redundant writes", async () => {
    const remoteWallpaper = "https://example.com/wallpaper.jpg";
    const uploadedPng = "data:image/png;base64,aGVsbG8=";
    const db = new Map<string, Appearance>([[
        "appearance:anonymous",
        normalizeAppearance({
            wallpaper: remoteWallpaper,
            wallpaperPresentations: { [remoteWallpaper]: comp(0.5, 0.5) },
        }),
    ]]);

    let writeGate: PromiseWithResolvers<void> | null = null;
    const writes: Array<{ key: string; wallpaper: string }> = [];
    let rendered = normalizeAppearance({});
    let ready = false;
    const writeLocal = async (key: string, value: Appearance) => {
        if (writeGate) await writeGate.promise;
        db.set(key, value);
        writes.push({ key, wallpaper: value.wallpaper });
    };

    const store = makeStore({
        db,
        writeLocal,
        onChange: (next) => rendered = next,
        onHydrated: () => ready = true,
    });
    assertEquals(ready, false);
    await store.hydrate();
    assertEquals([ready, rendered.wallpaper, writes.length], [
        true,
        remoteWallpaper,
        0,
    ]);

    writeGate = Promise.withResolvers<void>();
    let uploadSettled = false;
    const uploadPromise = store.update({
        wallpaper: uploadedPng,
        wallpaperPresentations: {
            [remoteWallpaper]: comp(0.5, 0.5),
            [uploadedPng]: comp(0.2, 0.8),
        },
    }).then(() => void (uploadSettled = true));

    assertEquals(rendered.wallpaper, uploadedPng);
    await Promise.resolve();
    assertEquals(uploadSettled, false);
    assertEquals(db.get("appearance:anonymous")?.wallpaper, remoteWallpaper);

    writeGate.resolve();
    await uploadPromise;
    assertEquals([uploadSettled, db.get("appearance:anonymous")?.wallpaper], [
        true,
        uploadedPng,
    ]);

    writeGate = null;
    let reloadedRendered = normalizeAppearance({});
    let reloadedReady = false;
    const reloaded = makeStore({
        db,
        writeLocal,
        onChange: (next) => reloadedRendered = next,
        onHydrated: () => reloadedReady = true,
    });
    await reloaded.hydrate();
    assertEquals([reloadedReady, reloadedRendered.wallpaper, writes.length], [
        true,
        uploadedPng,
        1,
    ]);
    assertEquals(
        reloadedRendered.wallpaperPresentations[uploadedPng]?.composition,
        { focalX: 0.2, focalY: 0.8 },
    );
});

test("Appearance store: early update during slow hydration merges and failed local commit rejects", async () => {
    const remoteWallpaper = "https://example.com/wallpaper.jpg";
    const uploadedPng = "data:image/png;base64,aGVsbG8=";
    const readGate = Promise.withResolvers<unknown>();
    const writeGate = Promise.withResolvers<void>();
    const db = new Map<string, Appearance>();
    let rendered = normalizeAppearance({});
    let ready = false;

    const store = makeStore({
        readLocal: () => readGate.promise,
        writeLocal: async (key, value) => {
            await writeGate.promise;
            db.set(key, value);
        },
        onChange: (next) => rendered = next,
        onHydrated: () => ready = true,
    });

    const hydratePromise = store.hydrate();
    assertEquals(ready, false);
    let updateSettled = false;
    const updatePromise = store.update({
        wallpaper: uploadedPng,
        wallpaperPresentations: { [uploadedPng]: comp(0.2, 0.3) },
    }).then(() => void (updateSettled = true));

    readGate.resolve({ theme: "dark", wallpaper: remoteWallpaper });
    await Promise.resolve();
    await Promise.resolve();
    assertEquals([ready, rendered.theme, rendered.wallpaper, updateSettled], [
        true,
        "dark",
        uploadedPng,
        false,
    ]);

    writeGate.resolve();
    await Promise.all([hydratePromise, updatePromise]);
    assertEquals(updateSettled, true);
    assertEquals(
        [
            db.get("appearance:anonymous")?.theme,
            db.get("appearance:anonymous")?.wallpaper,
        ],
        ["dark", uploadedPng],
    );

    // Failed local commit rejects both after and during hydration
    for (const duringHydration of [false, true]) {
        const failure = new DOMException(
            "Storage is full",
            "QuotaExceededError",
        );
        const gate = Promise.withResolvers<unknown>();
        const failStore = makeStore({
            readLocal: () => gate.promise,
            writeLocal: () => Promise.reject(failure),
        });
        const hydration = failStore.hydrate();
        if (!duringHydration) {
            gate.resolve({});
            await hydration;
        }
        const upload = failStore.update({ wallpaper: uploadedPng });
        const rejected = assertRejects(
            () => upload,
            DOMException,
            "Storage is full",
        );
        if (duringHydration) {
            const hydRej = assertRejects(
                () => hydration,
                DOMException,
                "Storage is full",
            );
            gate.resolve({});
            await hydRej;
        }
        await rejected;
        await failStore.settle();
    }
});

test("Appearance store: stale owner isolation, delayed cloud revision guard, and empty cache seed preservation", async () => {
    const read = Promise.withResolvers<unknown>();
    const writes = new Map<string, Appearance>();
    const oldChanges: Appearance[] = [];
    const old = makeStore({
        userId: "user-a",
        db: writes,
        readLocal: () => read.promise,
        onChange: (value) => oldChanges.push(value),
    });
    const hydration = old.hydrate();
    const earlyUpdate = old.update({ theme: "dark" });
    old.dispose();

    const guest = makeStore({
        db: writes,
        readLocal: () => Promise.resolve({ theme: "light" }),
    });
    await guest.hydrate();
    read.resolve({
        theme: "dark",
        wallpaper: "https://example.com/private.png",
    });
    assertEquals(await hydration, false);
    await earlyUpdate;
    assertEquals(
        await old.applyCloud({ theme: "dark" }, old.revision()),
        false,
    );
    assertEquals([oldChanges.length, writes.size], [1, 0]);
    assertEquals([guest.current().theme, guest.current().wallpaper], [
        "light",
        "",
    ]);
    await guest.update({ theme: "dark" });
    assertEquals([...writes.keys()], ["appearance:anonymous"]);

    let persisted = normalizeAppearance({});
    const revisionStore = makeStore({
        userId: "user-a",
        initial: persisted,
        readLocal: () => Promise.resolve(persisted),
        writeLocal: (_key, value) => {
            persisted = value;
            return Promise.resolve();
        },
    });
    await revisionStore.hydrate();
    const cloudRevision = revisionStore.revision();
    await revisionStore.update({ theme: "dark" });
    assertEquals(
        await revisionStore.applyCloud({ theme: "light" }, cloudRevision),
        false,
    );
    assertEquals([revisionStore.current().theme, persisted.theme], [
        "dark",
        "dark",
    ]);

    const seedChanges: Appearance[] = [];
    const seedStore = makeStore({
        userId: "user-a",
        initial: normalizeAppearance({ theme: "high-contrast-dark" }),
        readLocal: () => Promise.resolve(undefined),
        onChange: (next) => seedChanges.push(next),
    });
    await seedStore.hydrate();
    assertEquals(seedChanges.map((next) => next.theme), ["high-contrast-dark"]);
});

test("Appearance: anonymous guests default to wallpaper accent and auto botanical scene while preserving explicit overrides", async () => {
    const guestNorm = (raw: unknown) =>
        normalizeAppearance(raw, { guest: true });
    const guestDefaults = guestNorm({});
    assertEquals([guestDefaults.accent, guestDefaults.botanicalScene], [
        "wallpaper",
        "auto",
    ]);

    const invalidGuest = guestNorm({
        accent: "neon",
        botanicalScene: "cactus",
    });
    assertEquals([invalidGuest.accent, invalidGuest.botanicalScene], [
        "wallpaper",
        "auto",
    ]);

    for (
        const [input, expected] of [
            [{ botanicalScene: "maple" }, "maple"],
            [{ botanicalScene: "fern" }, "fern"],
            [{ botanicalScene: "eucalyptus" }, "eucalyptus"],
            [{ botanicalScene: "orchid" }, "fern"],
            [{ botanicalScene: "bamboo" }, "eucalyptus"],
            [{ wallpaper: "scene:botanical:ginkgo" }, "ginkgo"],
        ] as const
    ) {
        assertEquals(guestNorm(input).botanicalScene, expected);
    }

    const explicitOff = guestNorm({
        accent: "wallpaper",
        botanicalScene: null,
    });
    assertEquals([explicitOff.accent, explicitOff.botanicalScene], [
        "wallpaper",
        null,
    ]);

    const db = new Map<string, Appearance>();
    const store = makeStore({
        db,
        initial: guestDefaults,
        normalize: guestNorm,
    });
    await store.hydrate();
    assertEquals([store.current().accent, store.current().botanicalScene], [
        "wallpaper",
        "auto",
    ]);

    await store.update({ botanicalScene: null });
    const rehydrated = makeStore({
        db,
        initial: guestDefaults,
        normalize: guestNorm,
    });
    await rehydrated.hydrate();
    assertEquals(rehydrated.current().botanicalScene, null);
});

test("Appearance: extractGuestRegistrationPreferences carries scalar fields including guest defaults and botanical off while excluding wallpapers", () => {
    const guestDefault = normalizeAppearance({}, { guest: true });
    assertEquals(extractGuestRegistrationPreferences(guestDefault), {
        defaultEngine: "bing",
        theme: "system",
        accent: "wallpaper",
        searchShape: "rounded",
        glassIntensity: "clear",
        visualStyle: "standard",
        tabIcon: "editorial",
        darkWallpaperMode: "follow",
        botanicalScene: "auto",
        searchTarget: "same",
        showHomeDate: true,
        showHomeTime: false,
        homeMastheadCollapsed: true,
    });

    const customized = normalizeAppearance({
        theme: "dark",
        accent: "teal",
        shape: "pill",
        glassIntensity: "clear",
        visualStyle: "vivid",
        tabIcon: "keycap",
        engine: "google",
        target: "new_tab",
        darkWallpaperMode: "ambient",
        botanicalScene: null,
        showHomeDate: false,
        showHomeTime: true,
        homeMastheadCollapsed: false,
        wallpaper: "data:image/png;base64,AAAA",
        darkWallpaper: "data:image/png;base64,BBBB",
        showHomeContinue: false,
    }, { guest: true });

    const extracted = extractGuestRegistrationPreferences(customized);
    assertEquals(extracted, {
        defaultEngine: "google",
        theme: "dark",
        accent: "teal",
        searchShape: "rounded",
        glassIntensity: "clear",
        visualStyle: "vivid",
        tabIcon: "keycap",
        darkWallpaperMode: "ambient",
        botanicalScene: null,
        searchTarget: "new",
        showHomeDate: false,
        showHomeTime: true,
        homeMastheadCollapsed: false,
    });
    assertEquals("wallpaper" in extracted, false);
    assertEquals("backgroundImage" in extracted, false);
    assertEquals("darkBackgroundImage" in extracted, false);

    assertEquals(appearanceFromInitialPreferences(extracted), {
        engine: "google",
        theme: "dark",
        accent: "teal",
        shape: "rounded",
        glassIntensity: "clear",
        visualStyle: "vivid",
        tabIcon: "keycap",
        darkWallpaperMode: "ambient",
        botanicalScene: null,
        target: "new_tab",
        showHomeDate: false,
        showHomeTime: true,
        homeMastheadCollapsed: false,
    });
});

test("M5.1 parallel hydrate: prefetches predicted owner in parallel with auth and hits without duplicate IDB read", async () => {
    const aliceWallpaper = "https://example.com/alice-private.png";
    const readCalls: string[] = [];
    const idbGate = Promise.withResolvers<unknown>();
    const authGate = Promise.withResolvers<UserDto | null>();

    const readLocal = (key: string) => {
        readCalls.push(key);
        if (key === "appearance:user-alice") return idbGate.promise;
        return Promise.resolve(undefined);
    };

    // Mount: start IDB prefetch and auth check in parallel.
    const prefetch = startAppearancePrefetch("user-alice", readLocal);
    let authReady = false;
    let hydrated = false;
    const isReady = () => authReady && hydrated;
    const changes: Appearance[] = [];

    // IDB prefetch has already started before /api/auth/session responds.
    assertEquals(readCalls, ["appearance:user-alice"]);

    // Even if IDB finishes before auth resolves, nothing is rendered and ready stays false.
    idbGate.resolve({ theme: "dark", wallpaper: aliceWallpaper });
    await Promise.resolve();
    assertEquals(changes.length, 0);
    assertEquals(isReady(), false);

    // Auth resolves with matching userId ("user-alice").
    const authPromise = authGate.promise.then((confirmedUser) => {
        authReady = true;
        return confirmedUser?.id ?? null;
    });
    authGate.resolve({
        id: "user-alice",
        username: "alice",
        displayName: "Alice",
        role: "user",
    });
    const confirmedOwner = await authPromise;
    assertEquals(confirmedOwner, "user-alice");

    // Store hydrates by consuming the already-resolved prefetch without a second IDB read.
    const store = makeStore({
        userId: confirmedOwner,
        readLocal: (key) =>
            prefetch.consume(confirmedOwner, () => readLocal(key)),
        onChange: (next) => changes.push(next),
        onHydrated: () => {
            hydrated = true;
        },
    });
    await store.hydrate();

    assertEquals(readCalls, ["appearance:user-alice"]);
    assertEquals(isReady(), true);
    assertEquals(store.current().theme, "dark");
    assertEquals(store.current().wallpaper, aliceWallpaper);
    assertEquals(changes.length, 1);

    // Prefetch is strictly one-shot: a later read goes directly to fallbackRead.
    await prefetch.consume("user-alice", readLocal);
    assertEquals(readCalls, ["appearance:user-alice", "appearance:user-alice"]);
});

test("M5.1 parallel hydrate: discards prefetched private data when auth userId mismatches or falls back to anonymous", async () => {
    for (
        const confirmedOwner of ["user-bob", null] as const
    ) {
        const aliceSecret = "https://example.com/alice-secret.png";
        const bobWallpaper = "https://example.com/bob.png";
        const readCalls: string[] = [];
        const db = new Map<string, unknown>([
            [
                "appearance:user-alice",
                { theme: "dark", wallpaper: aliceSecret },
            ],
            [
                "appearance:user-bob",
                { theme: "light", wallpaper: bobWallpaper },
            ],
            [
                "appearance:anonymous",
                { theme: "light", accent: "rose", wallpaper: "" },
            ],
        ]);
        const readLocal = (key: string) => {
            readCalls.push(key);
            return Promise.resolve(db.get(key));
        };

        // Predicted owner from first-frame is Alice, but session confirms Bob or anonymous.
        const prefetch = startAppearancePrefetch("user-alice", readLocal);
        assertEquals(readCalls, ["appearance:user-alice"]);

        let hydrated = false;
        const observedWallpapers: string[] = [];
        const store = makeStore({
            userId: confirmedOwner,
            normalize: (raw) =>
                normalizeAppearance(raw, { guest: confirmedOwner === null }),
            readLocal: (key) =>
                prefetch.consume(confirmedOwner, () => readLocal(key)),
            onChange: (next) => observedWallpapers.push(next.wallpaper),
            onHydrated: () => {
                hydrated = true;
            },
        });

        await store.hydrate();

        assertEquals(hydrated, true);
        assertEquals(readCalls, [
            "appearance:user-alice",
            confirmedOwner
                ? `appearance:${confirmedOwner}`
                : "appearance:anonymous",
        ]);
        // Alice's private wallpaper must never appear in state or onChange.
        assertEquals(observedWallpapers.includes(aliceSecret), false);
        assertEquals(
            store.current().wallpaper,
            confirmedOwner === "user-bob" ? bobWallpaper : "",
        );
    }

    // Rejected prefetch read is safely absorbed even when discarded on mismatch.
    const failingPrefetch = startAppearancePrefetch(
        "user-alice",
        () => Promise.reject(new Error("IDB unavailable")),
    );
    const fallbackResult = await failingPrefetch.consume(
        null,
        () => Promise.resolve({ theme: "dark" }),
    );
    assertEquals(fallbackResult, { theme: "dark" });
});

test("logout requires consent for captures and a different tab invalidates the old session", async () => {
    const original = globalThis.indexedDB;
    setupMockIndexedDB();
    const key = "capture:logout-user:pending";
    const other = "capture:other-user:pending";
    const user: UserDto = {
        id: "logout-user",
        username: "logout-user",
        displayName: "Alice",
        role: "user",
    };
    let logoutCalls = 0;
    try {
        await withMockFetch(
            async (input, init) => {
                if (String(input) === "/api/auth/session")
                    return okEnvelopeResponse({ user });
                if (String(input) === "/api/auth/logout") {
                    logoutCalls++;
                    assertEquals(
                        new Headers(init?.headers).get("X-Expected-User-Id"),
                        user.id,
                    );
                }
                return okEnvelopeResponse({});
            },
            async () => {
                await withMounted(async ({ render, actFlush }) => {
                    let latest!: AuthState;
                    function Probe() {
                        latest = useAppState();
                        return null;
                    }
                    await render(
                        createElement(AppState, null, createElement(Probe)),
                    );
                    await setLocal(key, "pending");
                    await setLocal(other, "other");
                    assertEquals(await latest.logout(), false);
                    assertEquals(logoutCalls, 0);
                    assertEquals(await getLocal(key), "pending");
                    await actFlush(async () => {
                        assertEquals(
                            await latest.logout({ force: true }),
                            true,
                        );
                    });
                    assertEquals(logoutCalls, 1);
                    assertEquals(await getLocal(key), undefined);
                    assertEquals(await getLocal(other), "other");
                    await actFlush(() => signIn(latest, user));
                    const previous = latest.authSession;
                    await actFlush(() => {
                        window.dispatchEvent(
                            Object.assign(new Event("storage"), {
                                key: "searcher:auth-change",
                            }),
                        );
                    });
                    assertEquals(previous.isCurrent(), false);
                    assertEquals(latest.user, null);
                });
            },
        );
    } finally {
        await deleteLocal(key);
        await deleteLocal(other);
        globalThis.indexedDB = original;
    }
});

test("failed IndexedDB cleanup can be retried after logout without repeating logout", async () => {
    const user = { id: "retry-user", username: "alice", displayName: "Alice", role: "user" };
    const original = globalThis.indexedDB;
    setupMockIndexedDB();
    const kept = "text:document:draft:retry-user:new:kept";
    const changed = "text:document:draft:retry-user:doc";
    const capture = "capture:retry-user:before";
    const later = "capture:retry-user:later";
    const cleanup = vi.spyOn(localDrafts, "clearDocumentDrafts")
        .mockRejectedValueOnce(new Error("aborted"));
    let logoutCalls = 0;
    try {
        await withMockFetch(async (url) => {
            if (String(url) === "/api/auth/logout") logoutCalls++;
            return okEnvelopeResponse(String(url) === "/api/auth/session" ? { user } : {});
        }, () => withMounted(async ({ render, actFlush, document }) => {
            let latest!: AuthState;
            function Probe() {
                latest = useAppState();
                return null;
            }
            await render(createElement(AppState, null, createElement(Probe)));
            await setLocal(capture, "before");
            await setLocal(changed, { revision: 1, body: "original" });
            await actFlush(async () => {
                assertEquals(await latest.logout({ force: true }), true);
            });
            assertEquals(latest.user, null);
            assertEquals(document.body.textContent?.includes("未清除"), true);
            await setLocal(kept, { revision: 1, body: "new draft" });
            await setLocal(changed, { revision: 2, body: "new input" });
            await setLocal(later, "later");
            await actFlush(async () => {
                document.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
                await cleanup.mock.results[1].value;
            });
            assertEquals(await getLocal(capture), undefined);
            assertEquals(await getLocal(kept), { revision: 1, body: "new draft" });
            assertEquals(await getLocal(changed), { revision: 2, body: "new input" });
            assertEquals(await getLocal(later), "later");
            assertEquals(logoutCalls, 1);
            assertEquals(document.body.textContent?.includes("未清除"), false);
        }));
    } finally {
        cleanup.mockRestore();
        await Promise.all([kept, changed, capture, later].map(deleteLocal));
        globalThis.indexedDB = original;
    }
});

test("StrictMode 重放后私密文档离开保护仍可用，根组件卸载使会话立即失效", async () => {
    const user: UserDto = { id: "strict-session", username: "alice", displayName: "Alice", role: "user" };
    const original = globalThis.indexedDB;
    setupMockIndexedDB();
    let session!: AuthState["authSession"];
    function Probe() {
        const { authSession } = useAppState();
        useLayoutEffect(() => {
            session = authSession;
        }, [authSession]);
        return null;
    }
    try {
        await withMockFetch(async (url) => okEnvelopeResponse(
            requestPath(url) === "/api/auth/session" ? { user } : {},
        ), () => withMounted(async ({ render }) => {
            writeFirstFrameOwner(localStorage, user.id);
            writeFirstFrameUser(localStorage, user);
            await render(createElement(StrictMode, null,
                createElement(AppState, null, createElement(Probe)),
            ));
            assertEquals(session.userId, user.id);
            const stop = session.documentEvents.registerPrivateLeave?.("a", async () => false);
            if (!stop) throw new Error("私密文档保护未注册");
            assertEquals(await session.documentEvents.leaveBeforePassword("b"), false);
            stop();
            assertEquals(await session.documentEvents.leaveBeforePassword("b"), true);
            assertEquals(session.isCurrent(), true);
        }));
        assertEquals(session.isCurrent(), false);
        assertEquals(await session.documentEvents.leaveBeforePassword("b"), false);
    } finally {
        globalThis.indexedDB = original;
    }
});

test("重连按钮和网络恢复并发时共享认证，旧会话重试不刷新新会话的偏好", async () => {
    const user: UserDto = { id: "retry-epoch", username: "alice", displayName: "Alice", role: "user" };
    const original = globalThis.indexedDB;
    setupMockIndexedDB();
    const delayed = Promise.withResolvers<Response>();
    let attempts = 0;
    let loads = 0;
    try {
        await withMockFetch(async (url) => {
            if (requestPath(url) === "/api/auth/session") {
                if (++attempts > 1) return delayed.promise;
                return okEnvelopeResponse({ user });
            }
            if (requestPath(url) === "/api/preferences") loads++;
            return okEnvelopeResponse({ theme: "light" });
        }, () => withMounted(async (ctx) => {
            let state!: AuthState;
            function Probe() {
                state = useAppState();
                return null;
            }
            await ctx.render(createElement(AppState, null, createElement(Probe)));
            const old = state;
            const retry = Promise.all([state.retryConnection(), state.retryConnection()]);
            assertEquals(attempts, 2);
            await ctx.actFlush(() => signIn(state, user));
            const afterLogin = loads;
            await ctx.actFlush(async () => {
                delayed.resolve(okEnvelopeResponse({ user: null }));
                await retry;
                old.updateProfile({ ...user, displayName: "stale" });
            });
            assertEquals(state.user?.displayName, "Alice");
            assertEquals(loads, afterLogin);
            const late = Promise.withResolvers<{ user: UserDto }>();
            let login!: Promise<void>;
            await ctx.actFlush(() => { login = state.login(() => late.promise); });
            await ctx.render(null);
            const marker = localStorage.getItem("searcher:auth-change");
            late.resolve({ user: { ...user, id: "late-login" } });
            await login;
            assertEquals(localStorage.getItem("searcher:auth-change") !== marker, true);
            assertEquals(readFirstFrameOwner(localStorage), user.id);
        }));
    } finally {
        globalThis.indexedDB = original;
    }
});

for (const succeed of [false, true]) {
    test("登录表单重挂载不能并发设置会话，首次成功=" + succeed, async () => {
        const original = globalThis.indexedDB;
        setupMockIndexedDB();
        const alice: UserDto = { id: "login-first", username: "alice", displayName: "Alice", role: "user" };
        const bob = { ...alice, id: "login-second" };
        const result = Promise.withResolvers<{ user: UserDto }>();
        const second = vi.fn(async () => ({ user: bob }));
        try {
            await withMockFetch(async () => okEnvelopeResponse({ user: null }), () => withMounted(async (ctx) => {
                let state!: AuthState;
                function Form() {
                    state = useAppState();
                    return null;
                }
                const page = (key: string) => createElement(AppState, null, createElement(Form, { key }));
                await ctx.render(page("login"));
                let first!: Promise<void>;
                await ctx.actFlush(() => { first = state.login(() => result.promise); });
                await ctx.render(page("registration"));
                assertEquals(state.loginPending, true);
                await ctx.actFlush(() => state.login(second));
                assertEquals(second.mock.calls.length, 0);
                await ctx.actFlush(async () => {
                    if (succeed) {
                        result.resolve({ user: alice });
                        await first;
                    } else {
                        result.reject(new Error("登录失败"));
                        await assertRejects(() => first, Error, "登录失败");
                    }
                });
                assertEquals(state.loginPending, false);
                if (!succeed) await ctx.actFlush(() => state.login(second));
                assertEquals(state.user?.id, succeed ? alice.id : bob.id);
                assertEquals(readFirstFrameUser(localStorage)?.id, state.user?.id);
            }));
        } finally {
            globalThis.indexedDB = original;
        }
    });
}

for (const outcome of ["anonymous", "expired", "other tab"] as const) {
    test("显式登录与缓存身份失效交错：" + outcome, async () => {
        const original = globalThis.indexedDB;
        setupMockIndexedDB();
        const cached: UserDto = { id: "boot-cached", username: "cached", displayName: "Cached", role: "user" };
        const user = { ...cached, id: "explicit", username: "explicit" };
        const probe = Promise.withResolvers<Response>();
        try {
            await withMockFetch(async (url) => requestPath(url) === "/api/auth/session"
                ? probe.promise : okEnvelopeResponse({}), () => withMounted(async (ctx) => {
                writeFirstFrameOwner(localStorage, cached.id);
                writeFirstFrameUser(localStorage, cached);
                let state!: AuthState;
                function Probe() {
                    state = useAppState();
                    return null;
                }
                await ctx.render(createElement(AppState, null, createElement(Probe)));
                const submitted = Promise.withResolvers<{ user: UserDto }>();
                let login!: Promise<void>;
                await ctx.actFlush(() => { login = state.login(() => submitted.promise); });
                await ctx.actFlush(() => {
                    if (outcome === "other tab") {
                        window.dispatchEvent(Object.assign(new window.Event("storage"), { key: "searcher:auth-change" }));
                    }
                    probe.resolve(outcome === "expired"
                        ? new Response(null, { status: 401 })
                        : okEnvelopeResponse({ user: null }));
                });
                assertEquals(state.user, null);
                const marker = localStorage.getItem("searcher:auth-change");
                const finishLogout = outcome === "other tab" ? captureDraftCleanup(user.id) : undefined;
                await ctx.actFlush(async () => {
                    submitted.resolve({ user });
                    await login;
                });
                assertEquals(localStorage.getItem("searcher:auth-change") !== marker, true);
                assertEquals(state.user?.id ?? null, outcome === "other tab" ? null : user.id);
                assertEquals(state.aiHandoff?.owner ?? null, outcome === "other tab" ? null : user.id);
                assertEquals(state.ready, true);
                if (finishLogout) {
                    // The next page loads the new cookie. Its draft must outlive
                    // the previous tab's delayed logout acknowledgement.
                    const writer = new DraftStore(user.id);
                    const closeWriter = writer.connect(() => {});
                    writer.save({ conversationId: "saved", branchId: null, newId: "" }, false, undefined,
                        { text: "new login", attachments: false, refs: [] });
                    closeWriter();
                    finishLogout(true);
                    const reader = new DraftStore(user.id);
                    const closeReader = reader.connect(() => {});
                    try {
                        assertEquals(reader.list().map((entry) => entry.text), ["new login"]);
                    } finally {
                        closeReader();
                    }
                }
            }));
        } finally {
            globalThis.indexedDB = original;
        }
    });
}

test("存储禁写时登录通知只使其他标签页失效", async () => {
    const original = globalThis.indexedDB;
    setupMockIndexedDB();
    const user: UserDto = { id: "channel-login", username: "alice", displayName: "Alice", role: "user" };
    const otherTab = new BroadcastChannel("searcher:auth-change");
    try {
        await withMockFetch(async () => okEnvelopeResponse({ user: null }), () => withMounted(async (ctx) => {
            let state!: AuthState;
            function Probe() {
                state = useAppState();
                return null;
            }
            vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("blocked"); });
            await ctx.render(createElement(AppState, null, createElement(Probe)));
            const delivered = new Promise<void>((resolve) => { otherTab.onmessage = () => resolve(); });
            await ctx.actFlush(async () => {
                await signIn(state, user);
                await delivered;
            });
            assertEquals(state.user?.id, user.id);
            assertEquals(state.authSession.isCurrent(), true);
        }));
    } finally {
        otherTab.close();
        vi.restoreAllMocks();
        globalThis.indexedDB = original;
    }
});

test("首次重连成功不复用断网前的预读偏好", async () => {
    const original = globalThis.indexedDB;
    setupMockIndexedDB();
    const user: UserDto = { id: "retry-cloud", username: "alice", displayName: "Alice", role: "user" };
    let online = false;
    try {
        await withMockFetch(async (url) => {
            if (requestPath(url) === "/api/auth/session") {
                return online ? okEnvelopeResponse({ user }) : new Response(null, { status: 503 });
            }
            return okEnvelopeResponse({ theme: online ? "dark" : "light" });
        }, () => withMounted(async (ctx) => {
            writeFirstFrameOwner(localStorage, user.id);
            writeFirstFrameUser(localStorage, user);
            let state!: ReturnType<typeof useAppState>;
            function Probe() {
                state = useAppState();
                return null;
            }
            await ctx.render(createElement(AppState, null, createElement(Probe)));
            assertEquals(state.connectionError, true);
            assertEquals((await state.loadPreferences())?.theme, "light");
            online = true;
            await ctx.actFlush(() => state.retryConnection());
            assertEquals(state.appearance.theme, "dark");
            assertEquals((await state.loadPreferences())?.theme, "dark");
        }));
    } finally {
        globalThis.indexedDB = original;
    }
});

test("旧账号保存回调不能中断新账号的偏好加载", async () => {
    const original = globalThis.indexedDB;
    setupMockIndexedDB();
    const user: UserDto = { id: "cache-alice", username: "alice", displayName: "Alice", role: "user" };
    const delayed = Promise.withResolvers<Response>();
    let switched = false;
    try {
        await withMockFetch(async (url) => {
            if (requestPath(url) === "/api/auth/session") return okEnvelopeResponse({ user });
            return switched ? delayed.promise : okEnvelopeResponse({ theme: "light" });
        }, () => withMounted(async (ctx) => {
            let state!: AuthState;
            function Probe() {
                state = useAppState();
                return null;
            }
            await ctx.render(createElement(AppState, null, createElement(Probe)));
            const old = state;
            const alice = await state.loadPreferences();
            if (!alice) throw new Error("未加载 Alice 的偏好");
            switched = true;
            await ctx.actFlush(() => signIn(state, { ...user, id: "cache-bob" }));
            const current = state.loadPreferences();
            await ctx.actFlush(async () => {
                old.updatePreferencesCache(alice);
                delayed.resolve(okEnvelopeResponse({ theme: "dark" }));
                await current;
            });
            assertEquals((await state.loadPreferences())?.theme, "dark");
        }));
    } finally {
        globalThis.indexedDB = original;
    }
});

test("同账号重登时在新界面读取前同步清空附件和私密授权", async () => {
    const original = globalThis.indexedDB;
    setupMockIndexedDB();
    const user: UserDto = { id: "document-epoch", username: "alice", displayName: "Alice", role: "user" };
    try {
        await withMockFetch(async (url) => {
            if (requestPath(url) === "/api/auth/session") return okEnvelopeResponse({ user });
            if (requestPath(url) === "/api/documents/lock/status") return okEnvelopeResponse({ unlocked: true });
            if (requestPath(url) === "/api/documents/private/assets") {
                return okEnvelopeResponse({ items: [{ documentId: "private", assetId: "receipt" }] });
            }
            return okEnvelopeResponse({});
        }, () => withMounted(async (ctx) => {
            let state!: AuthState;
            const observed: boolean[] = [];
            function Probe() {
                state = useAppState();
                useLayoutEffect(() => {
                    observed.push(!!getCachedDocumentLockStatus() || getCachedDocumentAssets("private").length > 0);
                }, [state.authSession]);
                return null;
            }
            await ctx.render(createElement(AppState, null, createElement(Probe)));
            await Promise.all([fetchDocumentLockStatus(), listDocumentAssets("private")]);
            assertEquals(getCachedDocumentLockStatus()?.unlocked, true);
            assertEquals(getCachedDocumentAssets("private")[0]?.assetId, "receipt");
            observed.length = 0;
            await ctx.actFlush(() => signIn(state, user));
            assertEquals(observed, [false]);
        }));
    } finally {
        globalThis.indexedDB = original;
    }
});

for (const scenario of ["logout", "relogin", "no storage", "remote login"] as const) {
    test("根组件卸载后退出回执只清除离开账号的快照：" + scenario, async () => {
        const relogin = scenario === "relogin";
        const blocked = scenario === "no storage" || scenario === "remote login";
        const original = globalThis.indexedDB;
        setupMockIndexedDB();
        const user: UserDto = { id: "detached-logout-" + scenario, username: "alice", displayName: "Alice", role: "user" };
        const posted = Promise.withResolvers<void>();
        const response = Promise.withResolvers<Response>();
        const key = OFFLINE_SNAPSHOT_KEYS.HOME_NOTES;
        try {
            await withMockFetch(async (url) => {
                if (requestPath(url) === "/api/auth/session") return okEnvelopeResponse({ user });
                if (requestPath(url) === "/api/auth/logout") {
                    posted.resolve();
                    return response.promise;
                }
                return okEnvelopeResponse({});
            }, () => withMounted(async (ctx) => {
                let state!: AuthState;
                function Probe() {
                    state = useAppState();
                    return null;
                }
                if (blocked) {
                    const denied = () => { throw new Error("storage unavailable"); };
                    vi.spyOn(localStorage, "getItem").mockImplementation(denied);
                    vi.spyOn(localStorage, "setItem").mockImplementation(denied);
                }
                const app = createElement(AppState, null, createElement(Probe));
                await ctx.render(app);
                await writeSnapshot(user.id, key, [{ id: "departing" }]);
                const logout = state.logout({ force: true });
                await posted.promise;
                await ctx.render(null);
                if (relogin) {
                    await ctx.render(app);
                    await ctx.actFlush(() => signIn(state, user));
                    await writeSnapshot(user.id, key, [{ id: "new-session" }]);
                }
                const broadcasts = vi.spyOn(BroadcastChannel.prototype, "postMessage");
                if (scenario === "remote login") {
                    const remote = new BroadcastChannel("searcher:auth-change");
                    const observer = new BroadcastChannel("searcher:auth-change");
                    try {
                        const delivered = new Promise<void>((resolve) => { observer.onmessage = () => resolve(); });
                        remote.postMessage(null);
                        await delivered;
                    } finally {
                        remote.close();
                        observer.close();
                    }
                    await writeSnapshot(user.id, key, [{ id: "new-session" }]);
                    broadcasts.mockClear();
                }
                response.resolve(okEnvelopeResponse({ ok: true }));
                assertEquals(await logout, false);
                assertEquals(readFirstFrameUser(localStorage)?.id ?? null, relogin ? user.id : null);
                assertEquals(await readSnapshot(user.id, key),
                    relogin || scenario === "remote login" ? [{ id: "new-session" }] : null);
                assertEquals(broadcasts.mock.calls.length, scenario === "no storage" ? 1 : 0);
            }));
        } finally {
            vi.restoreAllMocks();
            globalThis.indexedDB = original;
        }
    });
}

test("同账号重新登录隔离上一代外观 PATCH、排队写入和缓存", async () => {
    const user: UserDto = { id: "appearance-epoch", username: "alice", displayName: "Alice", role: "user" };
    const original = globalThis.indexedDB;
    setupMockIndexedDB();
    let writes = 0;
    const delayed = Promise.withResolvers<Response>();
    try {
        await withMockFetch(async (url, init) => {
            if (requestPath(url) === "/api/auth/session") return okEnvelopeResponse({ user });
            if (init?.method === "PATCH") {
                writes++;
                return delayed.promise;
            }
            return okEnvelopeResponse({ theme: "light", accent: "teal" });
        }, () => withMounted(async (ctx) => {
            let state!: ReturnType<typeof useAppState>;
            function Probe() {
                state = useAppState();
                return null;
            }
            await ctx.render(createElement(AppState, null, createElement(Probe)));
            let first!: Promise<void>;
            let second!: Promise<void>;
            await ctx.actFlush(() => { first = state.setAppearance({ theme: "dark" }); });
            await ctx.actFlush(() => { second = state.setAppearance({ accent: "rose" }); });
            assertEquals(writes, 1);
            await ctx.actFlush(() => signIn(state, user));
            await ctx.actFlush(async () => {
                delayed.resolve(okEnvelopeResponse({ theme: "dark", accent: "rose" }));
                await Promise.all([first, second]);
            });
            assertEquals(writes, 1);
            assertEquals(state.appearance.theme, "light");
            assertEquals((await state.loadPreferences())?.accent, "teal");
            assertEquals(state.syncFailed, false);
        }));
    } finally {
        globalThis.indexedDB = original;
    }
});

test("登录确认同一乐观账号后发送暂存的外观偏好，不让更早的读取覆盖缓存", async () => {
    const user: UserDto = { id: "optimistic-appearance", username: "alice", displayName: "Alice", role: "user" };
    const original = globalThis.indexedDB;
    setupMockIndexedDB();
    const delayed = Promise.withResolvers<Response>();
    const writes: unknown[] = [];
    let deferLoad = false;
    try {
        await withMockFetch(async (url, init) => {
            if (requestPath(url) === "/api/auth/session") return new Response(null, { status: 503 });
            if (init?.method === "PATCH") {
                writes.push(init.body);
                return okEnvelopeResponse({ theme: "dark" });
            }
            return deferLoad ? delayed.promise : okEnvelopeResponse({ theme: "light" });
        }, () => withMounted(async (ctx) => {
            writeFirstFrameOwner(localStorage, user.id);
            writeFirstFrameUser(localStorage, user);
            let state!: ReturnType<typeof useAppState>;
            function Probe() {
                state = useAppState();
                return null;
            }
            await ctx.render(createElement(AppState, null, createElement(Probe)));
            await ctx.actFlush(() => state.setAppearance({ theme: "dark" }));
            assertEquals(writes, []);
            await ctx.actFlush(() => signIn(state, user));
            assertEquals(writes, [JSON.stringify({ theme: "dark" })]);
            assertEquals(state.appearance.theme, "dark");
            deferLoad = true;
            const staleRead = state.loadPreferences({ force: true });
            await ctx.actFlush(() => state.setAppearance({ theme: "dark" }));
            delayed.resolve(okEnvelopeResponse({ theme: "light" }));
            await staleRead;
            assertEquals((await state.loadPreferences())?.theme, "dark");
        }));
    } finally {
        globalThis.indexedDB = original;
    }
});

test("M2.1 SWR auth: optimistic cached user renders at 0ms, gates mutations & appearance PATCH until confirmed, and gates /admin", async () => {
    if (
        typeof (globalThis as { indexedDB?: unknown }).indexedDB === "undefined"
    ) {
        setupMockIndexedDB();
    }
    const alice: UserDto = {
        id: "alice",
        username: "alice",
        displayName: "Alice",
        role: "admin",
    };
    const sessionGate = Promise.withResolvers<Response>();
    const calls: string[] = [];
    const fetchMock: typeof fetch = (input, init) => {
        const url = String(input);
        calls.push(`${init?.method ?? "GET"} ${url}`);
        if (url === "/api/auth/session") return sessionGate.promise;
        if (url === "/api/preferences") {
            return Promise.resolve(
                okEnvelopeResponse({
                    defaultEngine: "bing",
                    theme: "system",
                    accent: "wallpaper",
                    searchShape: "rounded",
                    glassIntensity: "regular",
                    tabIcon: "editorial",
                    searchTarget: "same",
                    backgroundImage: null,
                    darkWallpaperMode: "follow",
                    darkBackgroundImage: null,
                    botanicalScene: "auto",
                    wallpaperPresentations: {},
                    showAppLabels: true,
                    showHomeDate: true,
                    showHomeTime: false,
                    showHomeContinue: true,
                    homeMastheadCollapsed: true,
                    dock: {
                        systemOrder: [
                            "home",
                            "apps",
                            "notes",
                            "ai",
                            "settings",
                            "trash",
                        ],
                        hiddenSystemIds: [],
                        appIds: [],
                    },
                }),
            );
        }
        return Promise.resolve(okEnvelopeResponse({ ok: true }));
    };

    try {
        await withMockFetch(fetchMock, async () => {
            await withMounted(async (ctx) => {
                writeFirstFrameOwner(globalThis.localStorage, "alice");
                writeFirstFrameUser(globalThis.localStorage, alice);
                let latest:
                    | (AuthState & { setTheme: () => Promise<void> })
                    | null = null;
                function Probe() {
                    const s = useAppState();
                    latest = {
                        ...s,
                        setTheme: () => s.setAppearance({ theme: "dark" }),
                    };
                    return createElement(
                        "div",
                        { id: "user-id" },
                        s.user?.id ?? "guest",
                    );
                }

                await act(async () => {
                    ctx.root.render(
                        createElement(
                            AppState,
                            null,
                            createElement(Probe),
                            createElement(AuthGate, {
                                fallback: createElement(
                                    "div",
                                    { id: "admin-loading" },
                                    "加载中…",
                                ),
                                children: createElement(
                                    "div",
                                    { id: "admin-secret" },
                                    "ADMIN",
                                ),
                            }),
                        ),
                    );
                    await flushMicrotasks(4);
                });

                // Optimistic user shell at 0ms, authConfirmed=false, /admin strictly blocked.
                assertEquals(latest!.user?.id, "alice");
                assertEquals(latest!.authConfirmed, false);
                assertEquals(latest!.aiHandoff, null);
                assertEquals(ctx.query("#admin-secret"), null);
                assertEquals(ctx.host.textContent?.includes("加载中…"), true);

                // Mutation + cloud appearance PATCH are held before session confirmation.
                let mutationDone = false;
                const docPatch = api(
                    "/api/documents/1",
                    json("PATCH", { x: 1 }),
                )
                    .then(() => {
                        mutationDone = true;
                    });
                let themePromise: Promise<void> | undefined;
                await act(async () => {
                    themePromise = latest!.setTheme();
                    await flushMicrotasks(4);
                });
                assertEquals(mutationDone, false);
                assertEquals(
                    calls.some((c) => c.startsWith("PATCH ")),
                    false,
                );

                // Confirm matching user -> releases queued mutation, flushes appearance PATCH, opens /admin.
                sessionGate.resolve(okEnvelopeResponse({ user: alice }));
                await act(async () => {
                    await docPatch;
                    await flushMicrotasks(10);
                });
                await act(async () => {
                    await themePromise;
                    await flushMicrotasks(10);
                });
                assertEquals(mutationDone, true);
                assertEquals(latest!.authConfirmed, true);
                assertEquals(await latest!.awaitSessionConfirmed(), true);
                assertEquals(latest!.aiHandoff?.owner, "alice");
                assertEquals(ctx.query("#admin-secret")?.textContent, "ADMIN");
                assertEquals(
                    calls.includes("PATCH /api/documents/1"),
                    true,
                );
                assertEquals(
                    calls.includes("PATCH /api/preferences"),
                    true,
                );
            });
        });
    } finally {
        sessionConfirmGate.resolve(true);
    }
});

test("M2.1 SWR auth: guest/401 or mismatched user cancels queued writes, clears snapshots & cached user, and falls back", async () => {
    if (
        typeof (globalThis as { indexedDB?: unknown }).indexedDB === "undefined"
    ) {
        setupMockIndexedDB();
    }
    const alice: UserDto = {
        id: "alice",
        username: "alice",
        displayName: "Alice",
        role: "admin",
    };
    const bob: UserDto = {
        id: "bob",
        username: "bob",
        displayName: "Bob",
        role: "user",
    };

    for (const outcome of ["null", "401", "mismatch"] as const) {
        const sessionGate = Promise.withResolvers<Response>();
        const calls: string[] = [];
        const fetchMock: typeof fetch = (input, init) => {
            const url = String(input);
            calls.push(`${init?.method ?? "GET"} ${url}`);
            if (url === "/api/auth/session") return sessionGate.promise;
            return Promise.resolve(okEnvelopeResponse(null));
        };

        try {
            await withMockFetch(fetchMock, async () => {
                await withMounted(async (ctx) => {
                    try {
                        await writeSnapshot(
                            "alice",
                            OFFLINE_SNAPSHOT_KEYS.HOME_NOTES,
                            [{ id: "n1" }],
                        );
                        writeFirstFrameOwner(globalThis.localStorage, "alice");
                        writeFirstFrameUser(globalThis.localStorage, alice);
                        let latest: AuthState | null = null;
                        const Probe = () => {
                            latest = useAppState();
                            return createElement(
                                "div",
                                { id: "user" },
                                latest.user?.id ?? "guest",
                            );
                        };

                        await act(async () => {
                            ctx.root.render(
                                createElement(
                                    AppState,
                                    null,
                                    createElement(Probe),
                                ),
                            );
                            await flushMicrotasks(4);
                        });

                        const rejected = assertRejects(
                            () =>
                                api(
                                    "/api/documents/9",
                                    json("PATCH", { x: 1 }),
                                ),
                            ApiError,
                            "未登录",
                        );
                        const awaited = latest!.awaitSessionConfirmed();

                        if (outcome === "null") {
                            sessionGate.resolve(
                                okEnvelopeResponse({ user: null }),
                            );
                        } else if (outcome === "401") {
                            sessionGate.resolve(
                                new Response(
                                    JSON.stringify({
                                        status: false,
                                        message: "未登录",
                                    }),
                                    {
                                        status: 401,
                                        headers: {
                                            "content-type": "application/json",
                                        },
                                    },
                                ),
                            );
                        } else {
                            sessionGate.resolve(
                                okEnvelopeResponse({ user: bob }),
                            );
                        }

                        await act(async () => {
                            await rejected;
                            await flushMicrotasks(8);
                        });
                        assertEquals(await awaited, false);
                        assertEquals(
                            calls.includes("PATCH /api/documents/9"),
                            false,
                        );
                        assertEquals(
                            await readSnapshot(
                                "alice",
                                OFFLINE_SNAPSHOT_KEYS.HOME_NOTES,
                            ),
                            null,
                        );
                        assertEquals(latest!.authConfirmed, true);
                        assertEquals(latest!.aiHandoff?.owner ?? null, outcome === "mismatch" ? "bob" : null);
                        if (outcome === "mismatch") {
                            assertEquals(latest!.user?.id, "bob");
                            assertEquals(
                                readFirstFrameOwner(globalThis.localStorage),
                                "bob",
                            );
                            assertEquals(
                                readFirstFrameUser(globalThis.localStorage)?.id,
                                "bob",
                            );
                        } else {
                            assertEquals(latest!.user, null);
                            assertEquals(
                                readFirstFrameOwner(globalThis.localStorage),
                                null,
                            );
                            assertEquals(
                                readFirstFrameUser(globalThis.localStorage),
                                null,
                            );
                        }
                    } finally {
                    }
                });
            });
        } finally {
            sessionConfirmGate.resolve(true);
        }
    }
});

for (const scenario of ["renewed", "quota", "switched", "remote quota", "remote relogout", "remote late relogout", "remote failed relogout", "remote chained relogout", "remote parallel relogout", "remote during relogout", "remote scan relogout", "remote expired"]) test("confirmed retries retain the workspace and late logout clears only the departing owner: " + scenario, async () => {
    const sameAccount = scenario !== "switched";
    if (typeof globalThis.indexedDB === "undefined") setupMockIndexedDB();
    // Each simulated browser has independent disk and unpublished account fences.
    const alice: UserDto = { id: "first-" + scenario, username: "alice", displayName: "Alice", role: "user" };
    const bob = sameAccount ? alice : { ...alice, id: "second", username: "bob" };
    let retries = 0;
    const logout = Promise.withResolvers<Response>();
    const logoutSent = Promise.withResolvers<void>();
    await withMockFetch((input) => {
        const url = typeof input === "string" ? input : "url" in input ? input.url : input.href;
        if (url === "/api/auth/logout") {
            logoutSent.resolve();
            return logout.promise;
        }
        if (url === "/api/auth/session") {
            if (++retries === 2) return Promise.resolve(new Response(JSON.stringify({ status: false }), { status: 503 }));
            return Promise.resolve(okEnvelopeResponse({ user: alice }));
        }
        return Promise.resolve(okEnvelopeResponse({ ok: true }));
    }, async () => {
        await withMounted(async (ctx) => {
            let state!: AuthState;
            function Probe() {
                state = useAppState();
                return null;
            }
            await ctx.render(createElement(AppState, null, createElement(Probe)));
            const handoff = state.aiHandoff;
            assertEquals(handoff?.owner, alice.id);
            await ctx.actFlush(async () => { await state.retryConnection(); });
            assertEquals(state.connectionError, true);
            assertEquals(state.aiHandoff === handoff, true);
            await ctx.actFlush(async () => { await state.retryConnection(); });
            assertEquals(state.connectionError, false);
            assertEquals(state.aiHandoff === handoff, true);
            const first = ownerPrefix(alice.id) + "data:question";
            const second = ownerPrefix(bob.id) + "data:new-question";
            localStorage.setItem(first, "draft");
            const old = new DraftStore(alice.id);
            const disconnectOld = old.connect(() => {});
            const oldScope = { conversationId: "old", branchId: null, newId: "" };
            const oldBody = { text: "departing", attachments: false, refs: [] };
            const base = old.save(oldScope, false, undefined, oldBody);
            disconnectOld(); // simulate a different window without shared in-memory invalidation
            // Keep AppState and DraftStore on their original module instance.
            // Only the departing tab owns the pending logout and its lease.
            const remote = scenario.startsWith("remote");
            if (remote) vi.resetModules();
            const finish = remote
                ? (await import("./session-drafts.ts")).captureDraftCleanup(alice.id)
                : undefined;
            // Two windows can start logout in the same generation before
            // either response arrives. They share a token but own separate slots.
            const parallel = ["remote parallel relogout", "remote during relogout", "remote scan relogout"].includes(scenario);
            if (parallel) vi.resetModules();
            const sibling = parallel
                ? (await import("./session-drafts.ts")).captureDraftCleanup(alice.id)
                : undefined;
            const pending = finish ? undefined : state.logout({ force: true });
            // Wait for the document snapshot before simulating an in-flight logout.
            if (pending) await logoutSent.promise;
            const edited = old.save(oldScope, false, base, { ...oldBody, text: "during logout" });
            assertEquals(edited?.text, "during logout");
            await ctx.actFlush(() => {
                globalThis.dispatchEvent(new window.Event("searcher:auth-expired"));
            });
            assertEquals(state.user, null);
            const relogout = scenario.endsWith("relogout");
            const remoteQuota = scenario === "remote quota" || relogout;
            const set = localStorage.setItem.bind(localStorage);
            const blocked = vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
                if (relogout && key.startsWith(ownerPrefix(alice.id) + "logout:") &&
                    localStorage.getItem(first) !== null &&
                    value.length > (localStorage.getItem(key)?.length ?? 0)) throw new Error("quota");
                if (key === epochKey(alice.id) && (scenario === "quota" ||
                    (remoteQuota && localStorage.getItem(first) !== null))) throw new Error("quota");
                set(key, value);
            });
            const clock = scenario === "remote expired"
                ? vi.spyOn(Date, "now").mockReturnValue(Date.now() + 301_000)
                : undefined;
            await ctx.actFlush(() => signIn(state, bob));
            const store = new DraftStore(bob.id);
            const disconnect = store.connect(() => {});
            clock?.mockRestore();
            if (!remoteQuota) blocked.mockRestore();
            if (scenario === "remote expired") {
                assertEquals(draftKeys(localStorage, ownerPrefix(alice.id) + "logout:"), []);
            } else assertEquals(store.list(), []);
            const scope = { conversationId: null, branchId: null, newId: "new" };
            const draft = store.save(scope, false, undefined, { text: "new", attachments: false, refs: [] });
            localStorage.setItem(second, "new");
            if (relogout) {
                // A has a suspended logout, B signed in again with no room for
                // the epoch, and C resumes that same login in a fresh document.
                assertEquals(localStorage.getItem(epochKey(alice.id)), null);
                vi.resetModules();
                const tab = await import("./session-drafts.ts");
                const resumed = tab.resumeDraftEpoch(localStorage, alice.id);
                assertEquals(resumed, state.authSession.draftEpoch);
                assertEquals(resumed, store.epoch);
                const revoke = tab.captureDraftCleanup(alice.id);
                if (scenario === "remote during relogout" || scenario === "remote scan relogout") {
                    // Adopt C's T -> U slot either just before B frees space or
                    // while B scans the remaining slot to retry its publication.
                    vi.resetModules();
                    const nextTab = await import("./session-drafts.ts");
                    const { DraftStore: NextStore } = await import("../features/ask/draft-store.ts");
                    const latest = new NextStore(alice.id);
                    let stop: (() => void) | undefined;
                    let started = false;
                    const adopt = () => {
                        started = true;
                        nextTab.renewDraftSession(alice.id);
                        stop = latest.connect(() => {});
                        latest.save(scope, false, undefined, { ...oldBody, text: "during sweep" });
                    };
                    const scan = scenario === "remote scan relogout";
                    const prefix = ownerPrefix(alice.id) + "logout:";
                    const get = localStorage.getItem.bind(localStorage);
                    const remove = localStorage.removeItem.bind(localStorage);
                    const sweep = vi.spyOn(localStorage, "removeItem").mockImplementation((key) => {
                        if (!scan && !started && key === first) adopt();
                        remove(key);
                    });
                    const read = vi.spyOn(localStorage, "getItem").mockImplementation((key) => {
                        if (scan && !started && key.startsWith(prefix) && !get(first) &&
                            draftKeys(localStorage, prefix).length === 1) adopt();
                        return get(key);
                    });
                    try {
                        sibling!(true);
                    } finally {
                        read.mockRestore();
                        sweep.mockRestore();
                        blocked.mockRestore();
                    }
                    const key = epochKey(alice.id);
                    const newValue = localStorage.getItem(key);
                    assertEquals(Boolean(latest.epoch && latest.epoch !== resumed), true);
                    assertEquals(newValue, latest.epoch);
                    await ctx.actFlush(() => {
                        window.dispatchEvent(Object.assign(new window.Event("storage"), { key, newValue }));
                    });
                    assertEquals(latest.active, true);
                    assertEquals(store.active, false);
                    revoke(true);
                    finish!(true);
                    assertEquals(localStorage.getItem(key), latest.epoch);
                    stop?.();
                    disconnect();
                    const reopened = new NextStore(alice.id);
                    const close = reopened.connect(() => {});
                    assertEquals(reopened.list().map((r) => r.text), ["during sweep"]);
                    close();
                    return;
                }
                if (scenario === "remote failed relogout" || scenario === "remote chained relogout") {
                    // B still remembers T. A fresh tab may have adopted U and
                    // handed the same full storage slot on to the next logout.
                    let last = resumed;
                    let latestLogout: ((success: boolean) => void) | undefined;
                    if (scenario === "remote chained relogout") {
                        vi.resetModules();
                        const another = await import("./session-drafts.ts");
                        another.renewDraftSession(alice.id);
                        last = another.resumeDraftEpoch(localStorage, alice.id);
                        assertEquals(Boolean(last && last !== resumed), true);
                        latestLogout = another.captureDraftCleanup(alice.id);
                    }
                    await ctx.actFlush(() => { globalThis.dispatchEvent(new window.Event("searcher:auth-expired")); });
                    await ctx.actFlush(() => signIn(state, alice));
                    disconnect();
                    const current = state.authSession.draftEpoch;
                    assertEquals(Boolean(current && current !== resumed && current !== last), true);
                    const fresh = new DraftStore(alice.id);
                    const closeFresh = fresh.connect(() => {});
                    const latest = fresh.save(scope, false, undefined, { ...oldBody, text: "newest login" });
                    if (!latestLogout) revoke(false); // C's failure must not roll back an adopted lease.
                    finish!(true);
                    blocked.mockRestore();
                    if (latestLogout) {
                        revoke(true);
                        latestLogout(true);
                    }
                    const key = epochKey(alice.id);
                    const newValue = localStorage.getItem(key);
                    assertEquals(newValue, current);
                    await ctx.actFlush(() => {
                        window.dispatchEvent(Object.assign(new window.Event("storage"), { key, newValue }));
                    });
                    assertEquals(state.aiHandoff?.owner, alice.id);
                    assertEquals(fresh.active, true);
                    assertEquals(fresh.get(latest!.revision)?.text, "newest login");
                    closeFresh();
                    const reopened = new DraftStore(alice.id);
                    const stop = reopened.connect(() => {});
                    assertEquals(reopened.get(latest!.revision)?.text, "newest login");
                    stop();
                    return;
                }
                if (scenario === "remote late relogout") {
                    // A returns while C is still waiting for its logout response.
                    // Once space is available, a new login in B must not join C.
                    finish!(true);
                    blocked.mockRestore();
                    assertEquals(localStorage.getItem(epochKey(alice.id)), resumed);
                    await ctx.actFlush(() => { globalThis.dispatchEvent(new window.Event("searcher:auth-expired")); });
                    await ctx.actFlush(() => signIn(state, alice));
                    disconnect();
                    const fresh = new DraftStore(alice.id);
                    const closeFresh = fresh.connect(() => {});
                    const latest = fresh.save(scope, false, undefined, { ...oldBody, text: "after second login" });
                    const current = state.authSession.draftEpoch;
                    assertEquals(Boolean(current && current !== resumed), true);
                    revoke(true);
                    assertEquals(localStorage.getItem(epochKey(alice.id)), current);
                    assertEquals(state.user?.id, alice.id);
                    assertEquals(fresh.active, true);
                    assertEquals(fresh.get(latest!.revision)?.text, "after second login");
                    closeFresh();
                    const reopened = new DraftStore(alice.id);
                    const stop = reopened.connect(() => {});
                    assertEquals(reopened.list().map((r) => r.text), ["after second login"]);
                    assertEquals(draftKeys(localStorage, ownerPrefix(alice.id) + "logout:"), []);
                    stop();
                    return;
                }
                revoke(true);
                blocked.mockRestore();
                const key = epochKey(alice.id);
                const newValue = localStorage.getItem(key);
                assertEquals(Boolean(newValue && newValue !== resumed), true);
                await ctx.actFlush(() => {
                    window.dispatchEvent(Object.assign(new window.Event("storage"), { key, newValue }));
                });
                assertEquals(state.user, null);
                assertEquals(state.aiHandoff, null);
                assertEquals(store.active, false);
                finish!(true);
                sibling?.(true);
                assertEquals(localStorage.getItem(key), newValue);
                assertEquals(draftKeys(localStorage, ownerPrefix(alice.id) + "data:"), []);
                disconnect();
                return;
            }
            if (scenario === "remote quota") {
                assertEquals(localStorage.getItem(epochKey(alice.id)), null);
            }
            await ctx.actFlush(async () => {
                finish?.(true);
                if (scenario === "remote quota") blocked.mockRestore();
                logout.resolve(okEnvelopeResponse({ ok: true }));
                await pending;
            });
            assertEquals(old.save(oldScope, false, edited, oldBody), undefined);
            assertEquals(old.active, false);
            const reopened = new DraftStore(alice.id);
            const close = reopened.connect(() => {});
            assertEquals(reopened.list().map(r => r.text), sameAccount ? ["new"] : []);
            close();
            assertEquals(localStorage.getItem(first), null);
            assertEquals(localStorage.getItem(second), "new");
            if (sameAccount) {
                const newValue = localStorage.getItem(epochKey(alice.id));
                assertEquals(Boolean(newValue), true);
                await ctx.actFlush(() => {
                    window.dispatchEvent(Object.assign(new window.Event("storage"), { key: epochKey(alice.id), newValue }));
                });
                assertEquals(state.aiHandoff?.owner, alice.id);
            }
            assertEquals(store.active, true);
            assertEquals(store.get(draft!.revision)?.text, "new");
            assertEquals(store.save(scope, false, draft, { text: "edited", attachments: false, refs: [] })?.text, "edited");
            disconnect();
            assertEquals(state.aiHandoff?.owner, bob.id);
            await ctx.actFlush(() => {
                window.dispatchEvent(Object.assign(new window.Event("storage"), { key: epochKey(bob.id) }));
            });
            assertEquals(state.aiHandoff, null);
            assertEquals(state.user, null);
        });
    });
});

test("M2.1 SWR auth: 503 /api/auth/session keeps sessionConfirmGate held until retryConnection confirms or rejects", async () => {
    if (
        typeof (globalThis as { indexedDB?: unknown }).indexedDB === "undefined"
    ) {
        setupMockIndexedDB();
    }
    const alice: UserDto = {
        id: "alice-503",
        username: "alice",
        displayName: "Alice",
        role: "user",
    };

    for (const retryOutcome of ["200", "401", "login"] as const) {
        let sessionAttempts = 0;
        const calls: string[] = [];
        const fetchMock: typeof fetch = (input, init) => {
            const url = String(input);
            calls.push(`${init?.method ?? "GET"} ${url}`);
            if (url === "/api/auth/session") {
                sessionAttempts++;
                if (sessionAttempts === 1) {
                    return Promise.resolve(
                        new Response(
                            JSON.stringify({
                                status: false,
                                message: "服务不可用",
                            }),
                            {
                                status: 503,
                                headers: {
                                    "content-type": "application/json",
                                },
                            },
                        ),
                    );
                }
                if (retryOutcome === "200") {
                    return Promise.resolve(okEnvelopeResponse({ user: alice }));
                }
                return Promise.resolve(
                    new Response(
                        JSON.stringify({ status: false, message: "未登录" }),
                        {
                            status: 401,
                            headers: { "content-type": "application/json" },
                        },
                    ),
                );
            }
            return Promise.resolve(okEnvelopeResponse({ ok: true }));
        };

        try {
            await withMockFetch(fetchMock, async () => {
                await withMounted(async (ctx) => {
                    try {
                        writeFirstFrameOwner(
                            globalThis.localStorage,
                            alice.id,
                        );
                        writeFirstFrameUser(globalThis.localStorage, alice);
                        let latest: AuthState | null = null;
                        const Probe = () => {
                            latest = useAppState();
                            return createElement(
                                "div",
                                null,
                                latest.user?.id ?? "guest",
                            );
                        };
                        await act(async () => {
                            ctx.root.render(
                                createElement(
                                    AppState,
                                    null,
                                    createElement(Probe),
                                ),
                            );
                            await flushMicrotasks(8);
                        });

                        assertEquals(latest!.connectionError, true);
                        assertEquals(latest!.authConfirmed, false);
                        assertEquals(latest!.aiHandoff, null);
                        assertEquals(sessionConfirmGate.isHeld(), true);

                        let mutationDone = false;
                        const docPatch = api(
                            "/api/documents/7",
                            json("PATCH", { x: 1 }),
                        );
                        const rejected = retryOutcome === "401"
                            ? assertRejects(
                                () => docPatch,
                                ApiError,
                                "未登录",
                            )
                            : docPatch.then(() => {
                                mutationDone = true;
                            });
                        await flushMicrotasks(4);
                        assertEquals(mutationDone, false);
                        assertEquals(
                            calls.includes("PATCH /api/documents/7"),
                            false,
                        );

                        await act(async () => {
                            if (retryOutcome === "login") await signIn(latest!, alice);
                            else await latest!.retryConnection();
                            await rejected;
                            await flushMicrotasks(8);
                        });

                        assertEquals(latest!.authConfirmed, true);
                        if (retryOutcome !== "401") {
                            assertEquals(latest!.connectionError, false);
                            assertEquals(latest!.user?.id, alice.id);
                            assertEquals(latest!.aiHandoff !== null, true);
                            if (retryOutcome === "login") assertEquals(sessionAttempts, 1);
                            assertEquals(mutationDone, true);
                            assertEquals(
                                calls.includes("PATCH /api/documents/7"),
                                true,
                            );
                        } else {
                            assertEquals(latest!.user, null);
                            assertEquals(
                                calls.includes("PATCH /api/documents/7"),
                                false,
                            );
                        }
                    } finally {
                    }
                });
            });
        } finally {
            sessionConfirmGate.resolve(true);
        }
    }
});

test("M2.1 SWR auth: pre-confirm setAppearance flushes before cloud load and is not overwritten by stale GET", async () => {
    if (
        typeof (globalThis as { indexedDB?: unknown }).indexedDB === "undefined"
    ) {
        setupMockIndexedDB();
    }
    const basePrefs = {
        defaultEngine: "bing",
        theme: "light",
        accent: "wallpaper",
        searchShape: "rounded",
        glassIntensity: "regular",
        tabIcon: "editorial",
        searchTarget: "same",
        backgroundImage: null,
        darkWallpaperMode: "follow",
        darkBackgroundImage: null,
        botanicalScene: "auto",
        wallpaperPresentations: {},
        showAppLabels: true,
        showHomeDate: true,
        showHomeTime: false,
        showHomeContinue: true,
        homeMastheadCollapsed: true,
        dock: {
            systemOrder: [
                "home",
                "apps",
                "notes",
                "ai",
                "settings",
                "trash",
            ],
            hiddenSystemIds: [],
            appIds: [],
        },
    };

    for (const patchStatus of [200, 500] as const) {
        const alice: UserDto = {
            id: `alice-pref-${patchStatus}`,
            username: "alice",
            displayName: "Alice",
            role: "user",
        };
        const sessionGate = Promise.withResolvers<Response>();
        const patchGate = Promise.withResolvers<Response>();
        let patchSeen = false;
        const fetchMock: typeof fetch = (input, init) => {
            const url = String(input);
            if (url === "/api/auth/session") return sessionGate.promise;
            if (url === "/api/preferences" && init?.method === "PATCH") {
                patchSeen = true;
                return patchGate.promise;
            }
            if (url === "/api/preferences") {
                return Promise.resolve(okEnvelopeResponse(basePrefs));
            }
            return Promise.resolve(okEnvelopeResponse({ ok: true }));
        };

        try {
            await withMockFetch(fetchMock, async () => {
                await withMounted(async (ctx) => {
                    writeFirstFrameOwner(globalThis.localStorage, alice.id);
                    writeFirstFrameUser(globalThis.localStorage, alice);
                    let latest: ReturnType<typeof useAppState> | null = null;
                    const Probe = () => {
                        latest = useAppState();
                        return createElement(
                            "div",
                            null,
                            latest.appearance.theme,
                        );
                    };
                    await act(async () => {
                        ctx.root.render(
                            createElement(
                                AppState,
                                null,
                                createElement(Probe),
                            ),
                        );
                        await flushMicrotasks(4);
                    });

                    // Seed session preferences cache with stale "light" before confirmation,
                    // and queue a local pre-confirm edit to "dark".
                    let setThemePromise: Promise<void> | undefined;
                    await act(async () => {
                        await latest!.loadPreferences();
                        setThemePromise = latest!.setAppearance({
                            theme: "dark",
                        });
                        await flushMicrotasks(4);
                    });
                    assertEquals(latest!.appearance.theme, "dark");
                    assertEquals(patchSeen, false);

                    // Confirm matching session; PATCH starts while stale "light" GET is already cached.
                    sessionGate.resolve(okEnvelopeResponse({ user: alice }));
                    await act(async () => {
                        await flushMicrotasks(8);
                    });
                    assertEquals(patchSeen, true);
                    assertEquals(latest!.appearance.theme, "dark");

                    if (patchStatus === 200) {
                        patchGate.resolve(
                            okEnvelopeResponse({ ...basePrefs, theme: "dark" }),
                        );
                    } else {
                        patchGate.resolve(
                            new Response(
                                JSON.stringify({
                                    status: false,
                                    message: "保存失败",
                                }),
                                {
                                    status: 500,
                                    headers: {
                                        "content-type": "application/json",
                                    },
                                },
                            ),
                        );
                    }
                    await act(async () => {
                        await setThemePromise;
                        await flushMicrotasks(12);
                    });
                    assertEquals(latest!.appearance.theme, "dark");
                    assertEquals(latest!.syncFailed, patchStatus === 500);
                });
            });
        } finally {
            sessionConfirmGate.resolve(true);
        }
    }
});

test("Appearance: deviceLocalAppearanceOverride isolates appearance/layout locally, keeps functional prefs synced, and restores cloud when turned off", async () => {
    const user: UserDto = {
        id: "alice-device-override",
        username: "alice_local",
        displayName: "Alice Local",
        role: "user",
    };
    let cloudPrefs = {
        defaultEngine: "google" as const,
        theme: "light" as const,
        accent: "teal" as const,
        searchShape: "rounded" as const,
        glassIntensity: "clear" as const,
        visualStyle: "standard" as const,
        tabIcon: "editorial" as const,
        searchTarget: "same" as const,
        backgroundImage: null,
        darkWallpaperMode: "follow" as const,
        darkBackgroundImage: null,
        botanicalScene: "auto" as const,
        wallpaperPresentations: {},
        showAppLabels: true,
        showHomeDate: true,
        showHomeTime: false,
        showHomeContinue: true,
        homeMastheadCollapsed: true,
        dock: {
            systemOrder: [
                "home",
                "apps",
                "notes",
                "ai",
                "settings",
                "trash",
            ],
            hiddenSystemIds: [],
            appIds: [],
        },
    };
    const patches: Array<Record<string, unknown>> = [];
    const fetchMock: typeof fetch = (input, init) => {
        const url = String(input);
        if (url === "/api/auth/session") {
            return Promise.resolve(okEnvelopeResponse({ user }));
        }
        if (url === "/api/preferences" && init?.method === "PATCH") {
            const body = JSON.parse(String(init.body ?? "{}")) as Record<
                string,
                unknown
            >;
            patches.push(body);
            cloudPrefs = { ...cloudPrefs, ...body };
            return Promise.resolve(okEnvelopeResponse(cloudPrefs));
        }
        if (url === "/api/preferences") {
            return Promise.resolve(okEnvelopeResponse(cloudPrefs));
        }
        return Promise.resolve(okEnvelopeResponse({ ok: true }));
    };

    await withMockFetch(fetchMock, async () => {
        await withMounted(async (ctx) => {
            writeFirstFrameOwner(globalThis.localStorage, user.id);
            writeFirstFrameUser(globalThis.localStorage, user);
            let latest: ReturnType<typeof useAppState> | null = null;
            const Probe = () => {
                latest = useAppState();
                return createElement("div", null, latest.appearance.visualStyle);
            };
            await act(async () => {
                ctx.root.render(
                    createElement(AppState, null, createElement(Probe)),
                );
                await flushMicrotasks(12);
            });

            // Initially synced from cloud.
            assertEquals(latest!.deviceLocalAppearanceOverride, false);
            assertEquals(latest!.appearance.visualStyle, "standard");
            assertEquals(latest!.appearance.accent, "teal");
            assertEquals(latest!.appearance.engine, "google");

            // Turn on device-local override.
            await act(async () => {
                await latest!.setDeviceLocalAppearanceOverride(true);
                await flushMicrotasks(6);
            });
            assertEquals(latest!.deviceLocalAppearanceOverride, true);

            // Appearance & layout edits stay strictly local; no PATCH is emitted.
            await act(async () => {
                await latest!.setAppearance({
                    visualStyle: "vivid",
                    accent: "rose",
                    showAppLabels: false,
                    homeMastheadCollapsed: false,
                });
                await flushMicrotasks(6);
            });
            assertEquals(latest!.appearance.visualStyle, "vivid");
            assertEquals(latest!.appearance.accent, "rose");
            assertEquals(latest!.appearance.showAppLabels, false);
            assertEquals(patches.length, 0);

            // Functional edits still sync to cloud.
            await act(async () => {
                await latest!.setAppearance({
                    engine: "duckduckgo",
                    visualStyle: "vivid",
                });
                await flushMicrotasks(6);
            });
            assertEquals(patches.length, 1);
            assertEquals(patches[0], { defaultEngine: "duckduckgo" });

            // Turning off restores cloud appearance/layout and never pushes stale local values.
            patches.length = 0;
            await act(async () => {
                await latest!.setDeviceLocalAppearanceOverride(false);
                await flushMicrotasks(10);
            });
            assertEquals(latest!.deviceLocalAppearanceOverride, false);
            assertEquals(patches.length, 0);
            assertEquals(latest!.appearance.visualStyle, "standard");
            assertEquals(latest!.appearance.accent, "teal");
            assertEquals(latest!.appearance.showAppLabels, true);
            assertEquals(latest!.appearance.homeMastheadCollapsed, true);
            assertEquals(latest!.appearance.engine, "duckduckgo");
        });
    });
});

test("AppState: disabling deviceLocalAppearanceOverride does not clobber edits made while cloud GET is in flight", async () => {
    if (
        typeof (globalThis as { indexedDB?: unknown }).indexedDB === "undefined"
    ) {
        setupMockIndexedDB();
    }
    globalThis.localStorage.clear();
    const user: UserDto = {
        id: "user-race-restore",
        username: "alice_race_restore",
        displayName: "Alice Race Restore",
        role: "user",
    };
    const cloudPrefs = {
        defaultEngine: "google" as const,
        theme: "light" as const,
        accent: "teal" as const,
        searchShape: "rounded" as const,
        glassIntensity: "clear" as const,
        visualStyle: "standard" as const,
        tabIcon: "editorial" as const,
        searchTarget: "same" as const,
        backgroundImage: null,
        darkWallpaperMode: "follow" as const,
        darkBackgroundImage: null,
        botanicalScene: "auto" as const,
        wallpaperPresentations: {},
        showAppLabels: true,
        showHomeDate: true,
        showHomeTime: false,
        showHomeContinue: true,
        homeMastheadCollapsed: true,
        dock: {
            systemOrder: ["home", "apps", "notes", "ai", "settings", "trash"],
            hiddenSystemIds: [],
            appIds: [],
        },
    };
    let getPrefsCount = 0;
    const delayedGet = Promise.withResolvers<Response>();
    const fetchMock: typeof fetch = (input, init) => {
        const url = String(input);
        if (url === "/api/auth/session") {
            return Promise.resolve(okEnvelopeResponse({ user }));
        }
        if (url === "/api/preferences" && init?.method === "PATCH") {
            const body = JSON.parse(String(init.body ?? "{}")) as Record<
                string,
                unknown
            >;
            return Promise.resolve(okEnvelopeResponse({ ...cloudPrefs, ...body }));
        }
        if (url === "/api/preferences") {
            getPrefsCount++;
            if (getPrefsCount >= 2) return delayedGet.promise;
            return Promise.resolve(okEnvelopeResponse(cloudPrefs));
        }
        return Promise.resolve(okEnvelopeResponse({ ok: true }));
    };

    await withMockFetch(fetchMock, async () => {
        await withMounted(async (ctx) => {
            writeFirstFrameOwner(globalThis.localStorage, user.id);
            writeFirstFrameUser(globalThis.localStorage, user);
            let latest: ReturnType<typeof useAppState> | null = null;
            const Probe = () => {
                latest = useAppState();
                return createElement("div", null, latest.appearance.accent);
            };
            await act(async () => {
                ctx.root.render(
                    createElement(AppState, null, createElement(Probe)),
                );
                await flushMicrotasks(12);
            });

            await act(async () => {
                await latest!.setDeviceLocalAppearanceOverride(true);
                await flushMicrotasks(4);
            });

            // Start disabling override; GET /api/preferences stays in flight.
            let restoreDone: Promise<void> | null = null;
            await act(async () => {
                restoreDone = latest!.setDeviceLocalAppearanceOverride(false);
                await flushMicrotasks(4);
            });

            // User changes accent while cloud GET is still pending.
            await act(async () => {
                await latest!.setAppearance({ accent: "rose" });
                await flushMicrotasks(4);
            });
            assertEquals(latest!.appearance.accent, "rose");

            // Now resolve the stale cloud GET carrying accent: "teal".
            await act(async () => {
                delayedGet.resolve(okEnvelopeResponse(cloudPrefs));
                await restoreDone;
                await flushMicrotasks(8);
            });
            assertEquals(latest!.appearance.accent, "rose");
        });
    });
});

test("AppState: enabling deviceLocalAppearanceOverride prevents rejected in-flight appearance PATCH keys from resurrecting", async () => {
    if (
        typeof (globalThis as { indexedDB?: unknown }).indexedDB === "undefined"
    ) {
        setupMockIndexedDB();
    }
    globalThis.localStorage.clear();
    const user: UserDto = {
        id: "user-race-patch",
        username: "alice_race_patch",
        displayName: "Alice Race Patch",
        role: "user",
    };
    const cloudPrefs = {
        defaultEngine: "bing" as const,
        theme: "light" as const,
        accent: "teal" as const,
        searchShape: "rounded" as const,
        glassIntensity: "clear" as const,
        visualStyle: "standard" as const,
        tabIcon: "editorial" as const,
        searchTarget: "same" as const,
        backgroundImage: null,
        darkWallpaperMode: "follow" as const,
        darkBackgroundImage: null,
        botanicalScene: "auto" as const,
        wallpaperPresentations: {},
        showAppLabels: true,
        showHomeDate: true,
        showHomeTime: false,
        showHomeContinue: true,
        homeMastheadCollapsed: true,
        dock: {
            systemOrder: ["home", "apps", "notes", "ai", "settings", "trash"],
            hiddenSystemIds: [],
            appIds: [],
        },
    };
    const patches: Array<Record<string, unknown>> = [];
    const firstPatch = Promise.withResolvers<Response>();
    const fetchMock: typeof fetch = (input, init) => {
        const url = String(input);
        if (url === "/api/auth/session") {
            return Promise.resolve(okEnvelopeResponse({ user }));
        }
        if (url === "/api/preferences" && init?.method === "PATCH") {
            const body = JSON.parse(String(init.body ?? "{}")) as Record<
                string,
                unknown
            >;
            patches.push(body);
            if (patches.length === 1) return firstPatch.promise;
            return Promise.resolve(okEnvelopeResponse({ ...cloudPrefs, ...body }));
        }
        if (url === "/api/preferences") {
            return Promise.resolve(okEnvelopeResponse(cloudPrefs));
        }
        return Promise.resolve(okEnvelopeResponse({ ok: true }));
    };

    await withMockFetch(fetchMock, async () => {
        await withMounted(async (ctx) => {
            writeFirstFrameOwner(globalThis.localStorage, user.id);
            writeFirstFrameUser(globalThis.localStorage, user);
            let latest: ReturnType<typeof useAppState> | null = null;
            const Probe = () => {
                latest = useAppState();
                return createElement("div", null, latest.appearance.accent);
            };
            await act(async () => {
                ctx.root.render(
                    createElement(AppState, null, createElement(Probe)),
                );
                await flushMicrotasks(12);
            });

            // Start an appearance PATCH that hangs in flight.
            let inflight: Promise<void> | null = null;
            await act(async () => {
                inflight = latest!.setAppearance({ accent: "rose" });
                await flushMicrotasks(4);
            });
            assertEquals(patches.length, 1);
            assertEquals(patches[0], { accent: "rose" });

            // Enable device-local override while the appearance PATCH is in flight.
            await act(async () => {
                await latest!.setDeviceLocalAppearanceOverride(true);
                await flushMicrotasks(4);
            });

            // Reject the in-flight PATCH; accent must NOT resurrect into pending.
            await act(async () => {
                firstPatch.reject(new Error("network down"));
                await inflight!.catch(() => {});
                await flushMicrotasks(6);
            });

            // Trigger a functional edit; PATCH must contain only defaultEngine.
            await act(async () => {
                await latest!.setAppearance({ engine: "google" });
                await flushMicrotasks(6);
            });
            assertEquals(patches.length, 2);
            assertEquals(patches[1], { defaultEngine: "google" });
        });
    });
});
