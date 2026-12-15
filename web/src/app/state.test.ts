import { assertEquals, assertRejects } from "@std/assert";
import type { UserDto } from "@shared/contracts.ts";
import { ApiError } from "../lib/api.ts";
import {
    type Appearance,
    appearanceFromInitialPreferences,
    extractGuestRegistrationPreferences,
    handleAuthCheckResult,
    normalizeAppearance,
} from "./state.tsx";
import {
    type AppearanceSyncQueue,
    createAppearanceOwnerStore,
    queueAppearanceSync,
} from "./appearance-sync.ts";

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

Deno.test("AppState: handleAuthCheckResult handles anonymous, 401, 503, network error, and recovery", () => {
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

Deno.test("Appearance: normalizes glass tier, tab icon, theme, accent, toggles, and ignores legacy icon size", () => {
    for (
        const [raw, field, expected] of [
            [{ glassIntensity: "clear" }, "glassIntensity", "clear"],
            [{ glassIntensity: "off" }, "glassIntensity", "off"],
            [{ searchOpacity: 0.4 }, "glassIntensity", "regular"],
            [{ glassIntensity: "frosted" }, "glassIntensity", "regular"],
            [{ tabIcon: "keycap" }, "tabIcon", "keycap"],
            [{}, "tabIcon", "editorial"],
            [{ tabIcon: "glass" }, "tabIcon", "editorial"],
            [{}, "theme", "system"],
            [{ theme: "contrast" }, "theme", "system"],
            [{ accent: "blue" }, "accent", "blue"],
            [{ accent: "amber" }, "accent", "amber"],
            [{ accent: "wallpaper" }, "accent", "wallpaper"],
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

    for (
        const [key, def] of [
            ["showHomeApps", false],
            ["showHomeAppPlate", true],
        ] as const
    ) {
        assertEquals(normalizeAppearance(undefined)[key], def);
        assertEquals(normalizeAppearance({})[key], def);
        assertEquals(normalizeAppearance({ [key]: false })[key], false);
        assertEquals(normalizeAppearance({ [key]: true })[key], true);
        for (const bad of ["false", 0, null, "off"]) {
            assertEquals(normalizeAppearance({ [key]: bad })[key], def);
        }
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

Deno.test("Appearance: wallpaper presentations, dual light/dark data assets, oversized and malformed inputs", () => {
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

Deno.test("Appearance sync: a failed patch remains queued for an explicit retry", async () => {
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

Deno.test("Appearance store: anonymous local upload waits for IndexedDB commit and survives reload without redundant writes", async () => {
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

Deno.test("Appearance store: early update during slow hydration merges and failed local commit rejects", async () => {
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

Deno.test("Appearance store: stale owner isolation, delayed cloud revision guard, and empty cache seed preservation", async () => {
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

Deno.test("Appearance: anonymous guests default to rose accent and plum botanical scene while preserving explicit overrides", async () => {
    const guestNorm = (raw: unknown) =>
        normalizeAppearance(raw, { guest: true });
    const guestDefaults = guestNorm({});
    assertEquals([guestDefaults.accent, guestDefaults.botanicalScene], [
        "rose",
        "plum",
    ]);

    const invalidGuest = guestNorm({
        accent: "neon",
        botanicalScene: "cactus",
    });
    assertEquals([invalidGuest.accent, invalidGuest.botanicalScene], [
        "rose",
        "plum",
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
        "rose",
        "plum",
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

Deno.test("Appearance: extractGuestRegistrationPreferences carries scalar fields including guest defaults and botanical off while excluding wallpapers", () => {
    const guestDefault = normalizeAppearance({}, { guest: true });
    assertEquals(extractGuestRegistrationPreferences(guestDefault), {
        defaultEngine: "bing",
        theme: "system",
        accent: "rose",
        searchShape: "rounded",
        glassIntensity: "regular",
        tabIcon: "editorial",
        darkWallpaperMode: "follow",
        botanicalScene: "plum",
        searchTarget: "same",
        showHomeDate: true,
        showHomeTime: false,
        homeMastheadCollapsed: true,
    });

    const customized = normalizeAppearance({
        theme: "dark",
        accent: "emerald",
        shape: "pill",
        glassIntensity: "clear",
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
        showHomeApps: true,
        showHomeContinue: false,
    }, { guest: true });

    const extracted = extractGuestRegistrationPreferences(customized);
    assertEquals(extracted, {
        defaultEngine: "google",
        theme: "dark",
        accent: "emerald",
        searchShape: "pill",
        glassIntensity: "clear",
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
    assertEquals("showHomeApps" in extracted, false);

    assertEquals(appearanceFromInitialPreferences(extracted), {
        engine: "google",
        theme: "dark",
        accent: "emerald",
        shape: "pill",
        glassIntensity: "clear",
        tabIcon: "keycap",
        darkWallpaperMode: "ambient",
        botanicalScene: null,
        target: "new_tab",
        showHomeDate: false,
        showHomeTime: true,
        homeMastheadCollapsed: false,
    });
});
