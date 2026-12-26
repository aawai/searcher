import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import { Window } from "happy-dom";
import { deriveWallpaperAccent } from "../design-system/wallpaper-accent.ts";
import {
    applyFirstFrameWallpaperAccent,
    applyStoredFirstFrame,
    applyStyleAttributes,
    clearFirstFrameUser,
    compactWallpaperAccent,
    type CoreFontPreloads,
    type FirstFrameUser,
    type FirstFrameWallpaperAccent,
    normalizeFirstFrameWallpaperAccent,
    readFirstFrame,
    readFirstFrameOwner,
    readFirstFrameUser,
    resolveCoreFontPreloads,
    vividSecondaryForSeed,
    writeFirstFrame,
    writeFirstFrameOwner,
    writeFirstFrameUser,
    writeFirstFrameWallpaperAccent,
} from "./appearance-first-frame.ts";
import { normalizeAppearance } from "./state.tsx";

class MemoryStorage implements Storage {
    readonly items = new Map<string, string>();
    failWrites = false;
    get length() {
        return this.items.size;
    }
    clear() {
        this.items.clear();
    }
    getItem(key: string) {
        return this.items.get(key) ?? null;
    }
    key(index: number) {
        return [...this.items.keys()][index] ?? null;
    }
    removeItem(key: string) {
        this.items.delete(key);
    }
    setItem(key: string, value: string) {
        if (this.failWrites) {
            throw new DOMException("Storage is full", "QuotaExceededError");
        }
        this.items.set(key, value);
    }
}

const DEFAULT_GUEST_FRAME = {
    theme: "system",
    accent: "wallpaper",
    shape: "rounded",
    glassIntensity: "clear",
    visualStyle: "standard",
    tabIcon: "editorial",
};

test("First frame: each owner paints its own snapshot and the last confirmed owner is chosen", () => {
    const storage = new MemoryStorage();
    writeFirstFrame(
        storage,
        null,
        normalizeAppearance({
            theme: "high-contrast-dark",
            wallpaper: "data:image/png;base64,aGVsbG8=",
        }),
    );
    writeFirstFrame(
        storage,
        "user-a",
        normalizeAppearance({
            theme: "light",
            accent: "rose",
            shape: "pill",
            glassIntensity: "off",
            visualStyle: "vivid",
            tabIcon: "keycap",
        }),
    );

    assertEquals(readFirstFrameOwner(storage), null);
    assertEquals(readFirstFrame(storage, null).theme, "high-contrast-dark");
    writeFirstFrameOwner(storage, "user-a");
    assertEquals(readFirstFrameOwner(storage), "user-a");
    assertEquals(readFirstFrame(storage, "user-a"), {
        theme: "light",
        accent: "rose",
        shape: "rounded",
        glassIntensity: "off",
        visualStyle: "vivid",
        tabIcon: "keycap",
    });
    assertEquals(
        [
            readFirstFrame(storage, "user-b").theme,
            readFirstFrame(storage, "user-b").accent,
        ],
        ["system", "wallpaper"],
    );
    assertEquals(
        [...storage.items.values()].some((v) => v.includes("data:")),
        false,
    );
    writeFirstFrameOwner(storage, null);
    assertEquals(readFirstFrameOwner(storage), null);
});

test("First frame: corrupt, missing or unwritable storage falls back to the default appearance", () => {
    const storage = new MemoryStorage();
    storage.items.set("first-frame:owner", "{");
    storage.items.set(
        "first-frame:appearance:anonymous",
        JSON.stringify({ theme: "sepia", shape: "square", accent: 7 }),
    );
    assertEquals(readFirstFrameOwner(storage), null);
    assertEquals(readFirstFrame(storage, null), DEFAULT_GUEST_FRAME);
    assertEquals(readFirstFrame(null, null), DEFAULT_GUEST_FRAME);

    storage.failWrites = true;
    writeFirstFrame(storage, null, normalizeAppearance({ theme: "dark" }));
    writeFirstFrameOwner(storage, "user-a");
    assertEquals(readFirstFrameOwner(storage), null);
});

test("First frame: compact wallpaper accent persists per owner (<350B), survives unrelated updates, and clears cleanly", () => {
    const storage = new MemoryStorage();
    const pixels = {
        width: 4,
        height: 4,
        data: new Uint8ClampedArray(
            Array.from({ length: 16 }, () => [210, 48, 86, 255]).flat(),
        ),
    };
    const derived = deriveWallpaperAccent(pixels);
    const compact = compactWallpaperAccent(derived);
    assert(compact !== null, "Expected valid compact wallpaper accent");
    const serializedBytes = new TextEncoder().encode(
        JSON.stringify(compact),
    ).length;
    assert(
        serializedBytes <= 350,
        `Expected compact wallpaper accent <= 350B, got ${serializedBytes}B`,
    );

    writeFirstFrame(
        storage,
        "user-a",
        normalizeAppearance({
            theme: "dark",
            accent: "wallpaper",
            shape: "rounded",
        }),
    );
    writeFirstFrameWallpaperAccent(storage, "user-a", compact);

    // Updating an unrelated field (shape) preserves the owner's wallpaper accent.
    writeFirstFrame(
        storage,
        "user-a",
        normalizeAppearance({
            theme: "dark",
            accent: "wallpaper",
            shape: "pill",
        }),
    );
    const saved = readFirstFrame(storage, "user-a");
    assertEquals(saved.shape, "rounded");
    assertEquals(saved.wallpaperAccent, compact);

    // Owner isolation: other owners do not inherit user-a's wallpaper accent.
    assertEquals(readFirstFrame(storage, "user-b").wallpaperAccent, undefined);
    assertEquals(readFirstFrame(storage, null).wallpaperAccent, undefined);

    // Clearing the wallpaper removes wallpaperAccent cleanly.
    writeFirstFrameWallpaperAccent(storage, "user-a", null);
    assertEquals(readFirstFrame(storage, "user-a").wallpaperAccent, undefined);
});

test("First frame: applyStoredFirstFrame paints --wallpaper-accent* synchronously before first frame and ignores legacy/invalid caches", () => {
    const storage = new MemoryStorage();
    const sample: FirstFrameWallpaperAccent = {
        l: ["#a61c46", "#8c1539", "#720e2c", "#ffffff", "#660d28"],
        d: ["#fb7185", "#fda4af", "#fecdd3", "#2f0510", "#fc9caa"],
        hl: ["#7f0024", "#63001b", "#470011"],
        hd: ["#ffaeb5", "#ffd0d4", "#fff1f2"],
        a: ["#4f2030", "#1c2d4a"],
        vs: ["#2563EB", "#FFFFFF"],
    };

    writeFirstFrameOwner(storage, "user-rose");
    writeFirstFrame(storage, "user-rose", {
        theme: "dark",
        accent: "wallpaper",
        shape: "rounded",
        glassIntensity: "clear",
        visualStyle: "standard",
        tabIcon: "editorial",
        wallpaperAccent: sample,
    });

    const prevStorage = Object.getOwnPropertyDescriptor(
        globalThis,
        "localStorage",
    );
    const prevMatchMedia = globalThis.matchMedia;
    const prevGetComputedStyle = globalThis.getComputedStyle;
    const win = new Window();
    try {
        Object.defineProperty(globalThis, "localStorage", {
            configurable: true,
            value: storage,
        });
        globalThis.matchMedia = (() => ({
            matches: false,
        })) as unknown as typeof globalThis.matchMedia;
        globalThis.getComputedStyle = (() => ({
            getPropertyValue: () => "",
        })) as unknown as typeof globalThis.getComputedStyle;

        const doc = win.document as unknown as Document;
        applyStoredFirstFrame(doc);
        const root = doc.documentElement;
        assertEquals(root.dataset.accent, "wallpaper");
        assertEquals(
            root.style.getPropertyValue("--wallpaper-accent"),
            "light-dark(#a61c46, #fb7185)",
        );
        assertEquals(
            root.style.getPropertyValue("--wallpaper-accent-light"),
            "#a61c46",
        );
        assertEquals(
            root.style.getPropertyValue("--wallpaper-accent-dark"),
            "#fb7185",
        );
        assertEquals(
            root.style.getPropertyValue("--wallpaper-accent-masthead"),
            "light-dark(#660d28, #fc9caa)",
        );
        assertEquals(
            root.style.getPropertyValue("--wallpaper-accent-hc"),
            "light-dark(#7f0024, #ffaeb5)",
        );
        assertEquals(
            root.style.getPropertyValue("--wallpaper-ambient-primary"),
            "#4f2030",
        );
        assertEquals(
            root.style.getPropertyValue("--wallpaper-ambient-secondary"),
            "#1c2d4a",
        );
        assertEquals(
            root.style.getPropertyValue("--wallpaper-vivid-secondary"),
            "#2563EB",
        );
        assertEquals(
            root.style.getPropertyValue("--wallpaper-vivid-secondary-ink"),
            "#FFFFFF",
        );

        // Clearing removes all inline --wallpaper-* overrides.
        applyFirstFrameWallpaperAccent(root, null);
        assertEquals(root.style.getPropertyValue("--wallpaper-accent"), "");
        assertEquals(
            root.style.getPropertyValue("--wallpaper-ambient-primary"),
            "",
        );
        assertEquals(
            root.style.getPropertyValue("--wallpaper-vivid-secondary"),
            "",
        );
        assertEquals(
            root.style.getPropertyValue("--wallpaper-vivid-secondary-ink"),
            "",
        );

        // Legacy cache missing wallpaperAccent falls back cleanly without writing inline overrides.
        storage.items.set(
            "first-frame:appearance:user-legacy",
            JSON.stringify({
                theme: "light",
                accent: "wallpaper",
                shape: "rounded",
                glassIntensity: "regular",
                tabIcon: "editorial",
            }),
        );
        writeFirstFrameOwner(storage, "user-legacy");
        applyStoredFirstFrame(doc);
        assertEquals(root.dataset.accent, "wallpaper");
        assertEquals(root.style.getPropertyValue("--wallpaper-accent"), "");

        // Corrupted / non-hex injection values are rejected cleanly.
        assertEquals(
            normalizeFirstFrameWallpaperAccent({
                l: [
                    "#a61c46; color: red",
                    "#8c1539",
                    "#720e2c",
                    "#ffffff",
                    "#660d28",
                ],
                d: sample.d,
                hl: sample.hl,
                hd: sample.hd,
            }),
            undefined,
        );
        assertEquals(
            normalizeFirstFrameWallpaperAccent({ l: ["#ffffff"] }),
            undefined,
        );
        assertEquals(vividSecondaryForSeed({ hue: 45, chroma: 0.16 }), [
            "#2563EB",
            "#FFFFFF",
        ]);
        assertEquals(vividSecondaryForSeed({ hue: 95, chroma: 0.12 }), [
            "#2563EB",
            "#FFFFFF",
        ]);
        assertEquals(vividSecondaryForSeed({ hue: -315, chroma: 0.16 }), [
            "#2563EB",
            "#FFFFFF",
        ]);
        assertEquals(vividSecondaryForSeed({ hue: 405, chroma: 0.16 }), [
            "#2563EB",
            "#FFFFFF",
        ]);
        assertEquals(vividSecondaryForSeed({ hue: 240, chroma: 0.16 }), [
            "#F59E0B",
            "#18181B",
        ]);
        assertEquals(vividSecondaryForSeed({ hue: 45, chroma: 0 }), [
            "#F59E0B",
            "#18181B",
        ]);
        // End-to-end: warm orange wallpaper derives cobalt blue secondary drum via compactWallpaperAccent.
        const orangeDerived = deriveWallpaperAccent({
            width: 4,
            height: 4,
            data: new Uint8ClampedArray(
                Array.from({ length: 16 }, () => [234, 120, 32, 255]).flat(),
            ),
        });
        assertEquals(compactWallpaperAccent(orangeDerived)?.vs, [
            "#2563EB",
            "#FFFFFF",
        ]);
        // Invalid vs payload is safely ignored while keeping valid base accent slots.
        assertEquals(
            normalizeFirstFrameWallpaperAccent({
                l: sample.l,
                d: sample.d,
                hl: sample.hl,
                hd: sample.hd,
                vs: ["not-a-hex", "#FFFFFF"],
            })?.vs,
            undefined,
        );
    } finally {
        win.close();
        if (prevStorage) {
            Object.defineProperty(globalThis, "localStorage", prevStorage);
        } else {
            delete (globalThis as Record<string, unknown>).localStorage;
        }
        globalThis.matchMedia = prevMatchMedia;
        globalThis.getComputedStyle = prevGetComputedStyle;
    }
});

test("First frame user: allowlists display fields, rejects invalid payloads, and clears with owner reset", () => {
    const storage = new MemoryStorage();
    const polluted = {
        id: "user-1",
        username: "alice",
        displayName: "Alice",
        avatarUrl: "/api/avatar/1",
        role: "admin",
        email: "alice@example.com",
        mustChangePassword: true,
        token: "secret-token",
    } as FirstFrameUser & Record<string, unknown>;

    writeFirstFrameOwner(storage, "user-1");
    writeFirstFrameUser(storage, polluted);
    const raw = storage.getItem("first-frame:user") ?? "";
    assertEquals(raw.includes("email"), false);
    assertEquals(raw.includes("token"), false);
    assertEquals(raw.includes("mustChangePassword"), false);
    assertEquals(readFirstFrameUser(storage), {
        id: "user-1",
        username: "alice",
        displayName: "Alice",
        avatarUrl: "/api/avatar/1",
        role: "admin",
    });

    // Tampered storage with extra sensitive fields is stripped on read.
    storage.setItem(
        "first-frame:user",
        JSON.stringify({
            id: "user-2",
            username: "bob",
            displayName: "Bob",
            avatarUrl: null,
            role: "user",
            email: "bob@example.com",
            passwordHash: "hash",
        }),
    );
    assertEquals(readFirstFrameUser(storage), {
        id: "user-2",
        username: "bob",
        displayName: "Bob",
        avatarUrl: null,
        role: "user",
    });

    // Invalid payloads are rejected.
    for (const invalid of [
        "{",
        "[]",
        JSON.stringify({
            id: "",
            username: "bob",
            displayName: "Bob",
            role: "user",
        }),
        JSON.stringify({
            id: "u",
            username: "bob",
            displayName: "Bob",
            role: "owner",
        }),
        JSON.stringify({ id: "u", username: "bob", role: "user" }),
    ]) {
        storage.setItem("first-frame:user", invalid);
        assertEquals(readFirstFrameUser(storage), null);
    }

    // writeFirstFrameOwner(null) and switching to another owner both clear first-frame:user.
    writeFirstFrameUser(storage, {
        id: "user-1",
        username: "alice",
        displayName: "Alice",
        role: "user",
    });
    writeFirstFrameOwner(storage, "user-1");
    assertEquals(readFirstFrameUser(storage)?.id, "user-1");
    writeFirstFrameOwner(storage, "user-2");
    assertEquals(readFirstFrameOwner(storage), "user-2");
    assertEquals(readFirstFrameUser(storage), null);

    writeFirstFrameUser(storage, {
        id: "user-2",
        username: "bob",
        displayName: "Bob",
        role: "user",
    });
    writeFirstFrameOwner(storage, null);
    assertEquals(readFirstFrameUser(storage), null);

    writeFirstFrameUser(storage, {
        id: "user-1",
        username: "alice",
        displayName: "Alice",
        role: "user",
    });
    clearFirstFrameUser(storage);
    assertEquals(readFirstFrameUser(storage), null);
});

test("First frame: applyStyleAttributes handles four styles, data-visual-opaque, and high-contrast orthogonality", () => {
    const win = new Window();
    try {
        const doc = win.document as unknown as Document;
        const root = doc.documentElement;
        root.dataset.contrast = "more";
        applyStyleAttributes(root, {
            accent: "rose",
            shape: "rounded",
            glassIntensity: "clear",
            visualStyle: "vivid",
        });
        assertEquals(root.dataset.visualStyle, "vivid");
        assertEquals(root.dataset.visualOpaque, "true");
        assertEquals(root.dataset.contrast, "more");

        applyStyleAttributes(root, {
            accent: "orange",
            shape: "rounded",
            glassIntensity: "clear",
            visualStyle: "pebble",
        });
        assertEquals(root.dataset.visualStyle, "pebble");
        assertEquals(root.dataset.visualOpaque, "true");
        assertEquals(root.dataset.contrast, "more");

        // Legacy removed "nocturne" naturally falls back to "standard".
        applyStyleAttributes(root, {
            accent: "orange",
            shape: "rounded",
            glassIntensity: "clear",
            visualStyle: "nocturne" as unknown as Parameters<
                typeof applyStyleAttributes
            >[1]["visualStyle"],
        });
        assertEquals(root.dataset.visualStyle, undefined);
        assertEquals(root.dataset.visualOpaque, undefined);

        applyStyleAttributes(root, {
            accent: "teal",
            shape: "rounded",
            glassIntensity: "clear",
            visualStyle: "retro",
        });
        assertEquals(root.dataset.visualStyle, "retro");
        assertEquals(root.dataset.visualOpaque, "true");
        assertEquals(root.dataset.contrast, "more");

        applyStyleAttributes(root, {
            accent: "rose",
            shape: "rounded",
            glassIntensity: "clear",
            visualStyle: "standard",
        });
        assertEquals(root.dataset.visualStyle, undefined);
        assertEquals(root.dataset.visualOpaque, undefined);
    } finally {
        win.close();
    }
});

test("First frame: applyStoredFirstFrame writes theme-color matching pebble and retro before paint", () => {
    const win = new Window();
    const prevStorage = globalThis.localStorage;
    const prevMatchMedia = globalThis.matchMedia;
    try {
        const doc = win.document as unknown as Document;
        const storage = new MemoryStorage();
        Object.defineProperty(globalThis, "localStorage", {
            value: storage,
            configurable: true,
        });
        let prefersDark = false;
        Object.defineProperty(globalThis, "matchMedia", {
            value: () => ({ matches: prefersDark }),
            configurable: true,
        });
        doc.head.innerHTML =
            '<meta name="theme-color" content="#F4F4F6" media="(prefers-color-scheme: light)">' +
            '<meta name="theme-color" content="#0B0C10" media="(prefers-color-scheme: dark)">';

        writeFirstFrameOwner(storage, null);
        writeFirstFrame(storage, null, {
            theme: "light",
            accent: "orange",
            shape: "rounded",
            glassIntensity: "clear",
            visualStyle: "pebble",
            tabIcon: "editorial",
        });
        applyStoredFirstFrame(doc);
        assertEquals(doc.documentElement.dataset.visualStyle, "pebble");
        assertEquals(doc.documentElement.dataset.visualOpaque, "true");
        assertEquals(
            doc
                .querySelector('meta[name="theme-color"]')
                ?.getAttribute("content"),
            "#EFECE6",
        );

        prefersDark = true;
        writeFirstFrame(storage, null, {
            theme: "dark",
            accent: "teal",
            shape: "rounded",
            glassIntensity: "clear",
            visualStyle: "retro",
            tabIcon: "editorial",
        });
        applyStoredFirstFrame(doc);
        assertEquals(doc.documentElement.dataset.visualStyle, "retro");
        assertEquals(doc.documentElement.dataset.visualOpaque, "true");
        assertEquals(
            doc
                .querySelector('meta[name="theme-color"]')
                ?.getAttribute("content"),
            "#07080A",
        );
    } finally {
        Object.defineProperty(globalThis, "localStorage", {
            value: prevStorage,
            configurable: true,
        });
        Object.defineProperty(globalThis, "matchMedia", {
            value: prevMatchMedia,
            configurable: true,
        });
        win.close();
    }
});

test("First frame: resolveCoreFontPreloads and applyStoredFirstFrame inject style-scoped font preloads", () => {
    const preloads: CoreFontPreloads = {
        inter: "/assets/inter-core-11111111.woff2",
        spaceGrotesk: "/assets/space-grotesk-core-22222222.woff2",
        nunito: "/assets/nunito-core-33333333.woff2",
        pixel: "/assets/searcher-pixel-core-44444444.woff2",
        noto400: "/assets/noto-serif-sc-400-core-55555555.woff2",
        noto600: "/assets/noto-serif-sc-600-core-66666666.woff2",
        noto600CjkUi: "/assets/noto-serif-sc-600-cjk-ui-77777777.woff2",
        retroFontsCss: "/assets/fonts-retro-88888888.css",
    };

    assertEquals(
        resolveCoreFontPreloads(
            { visualStyle: "standard" },
            { highContrast: false },
            "/",
            preloads,
        ),
        [preloads.inter, preloads.noto400, preloads.noto600CjkUi],
    );
    assertEquals(
        resolveCoreFontPreloads(
            { visualStyle: "standard" },
            { highContrast: false },
            "/login",
            preloads,
        ),
        [preloads.inter, preloads.noto600],
    );
    assertEquals(
        resolveCoreFontPreloads(
            { visualStyle: "standard" },
            { highContrast: false },
            "/register",
            preloads,
        ),
        [preloads.inter, preloads.noto600],
    );
    assertEquals(
        resolveCoreFontPreloads(
            { visualStyle: "standard" },
            { highContrast: false },
            "/admin",
            preloads,
        ),
        [preloads.inter],
    );
    assertEquals(
        resolveCoreFontPreloads(
            { visualStyle: "vivid" },
            { highContrast: false },
            "/",
            preloads,
        ),
        [preloads.inter, preloads.spaceGrotesk],
    );
    assertEquals(
        resolveCoreFontPreloads(
            { visualStyle: "pebble" },
            { highContrast: false },
            "/",
            preloads,
        ),
        [preloads.inter, preloads.nunito],
    );
    assertEquals(
        resolveCoreFontPreloads(
            { visualStyle: "pebble" },
            { highContrast: true },
            "/",
            preloads,
        ),
        [preloads.inter],
    );
    assertEquals(
        resolveCoreFontPreloads(
            { visualStyle: "retro" },
            { highContrast: false },
            "/",
            preloads,
        ),
        [preloads.pixel],
    );

    const win = new Window({ url: "http://localhost/" });
    const prevStorage = globalThis.localStorage;
    const prevMatchMedia = globalThis.matchMedia;
    try {
        const doc = win.document as unknown as Document;
        const storage = new MemoryStorage();
        Object.defineProperty(globalThis, "localStorage", {
            value: storage,
            configurable: true,
        });
        Object.defineProperty(globalThis, "matchMedia", {
            value: () => ({ matches: false }),
            configurable: true,
        });
        writeFirstFrameOwner(storage, null);
        writeFirstFrame(storage, null, {
            theme: "light",
            accent: "blue",
            shape: "rounded",
            glassIntensity: "clear",
            visualStyle: "retro",
            tabIcon: "editorial",
        });

        applyStoredFirstFrame(doc, preloads);
        applyStoredFirstFrame(doc, preloads); // idempotent: no duplicate links

        const links = [
            ...doc.head.querySelectorAll('link[rel="preload"][as="font"]'),
        ];
        assertEquals(links.length, 1);
        assertEquals(links[0].getAttribute("href"), preloads.pixel);
        assertEquals(links[0].getAttribute("type"), "font/woff2");
        assert(links[0].hasAttribute("crossorigin"));

        const retroSheets = [
            ...doc.head.querySelectorAll(
                'link[rel="stylesheet"][data-retro-fonts="true"]',
            ),
        ];
        assertEquals(retroSheets.length, 1);
        assertEquals(
            retroSheets[0].getAttribute("href"),
            preloads.retroFontsCss,
        );
        assert(retroSheets[0].hasAttribute("crossorigin"));
    } finally {
        Object.defineProperty(globalThis, "localStorage", {
            value: prevStorage,
            configurable: true,
        });
        Object.defineProperty(globalThis, "matchMedia", {
            value: prevMatchMedia,
            configurable: true,
        });
        win.close();
    }

    const stdWin = new Window({ url: "http://localhost/" });
    try {
        const doc = stdWin.document as unknown as Document;
        const storage = new MemoryStorage();
        Object.defineProperty(globalThis, "localStorage", {
            value: storage,
            configurable: true,
        });
        Object.defineProperty(globalThis, "matchMedia", {
            value: () => ({ matches: false }),
            configurable: true,
        });
        writeFirstFrameOwner(storage, null);
        writeFirstFrame(storage, null, {
            theme: "light",
            accent: "blue",
            shape: "rounded",
            glassIntensity: "clear",
            visualStyle: "standard",
            tabIcon: "editorial",
        });

        applyStoredFirstFrame(doc, preloads);

        const links = [
            ...doc.head.querySelectorAll('link[rel="preload"][as="font"]'),
        ];
        assertEquals(
            links.map((el) => el.getAttribute("href") ?? undefined),
            [preloads.inter, preloads.noto400, preloads.noto600CjkUi],
        );
        assertEquals(
            doc.head.querySelectorAll(
                'link[rel="stylesheet"][data-retro-fonts="true"]',
            ).length,
            0,
        );
    } finally {
        Object.defineProperty(globalThis, "localStorage", {
            value: prevStorage,
            configurable: true,
        });
        Object.defineProperty(globalThis, "matchMedia", {
            value: prevMatchMedia,
            configurable: true,
        });
        stdWin.close();
    }
});
