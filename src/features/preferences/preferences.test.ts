import { DEFAULT_ACCENT, type PreferencesDto } from "@shared/contracts.ts";
import { assertEquals, assertObjectMatch } from "@std/assert";
import { preferences } from "../../db/schema.ts";
import {
    extractCookie,
    insertTestUser,
    PNG_HEADER,
    TEST_PASSWORD,
    type TestAppContext,
    withTempDir,
    withTestApp,
} from "../../testing/helpers.ts";
import { SystemSettingsStore } from "../system/settings-store.ts";
import { WallpaperService } from "../wallpaper/service.ts";

const getPrefs = (ctx: TestAppContext, token?: string) =>
    ctx.ok<PreferencesDto>("/api/preferences", token ? { token } : undefined);

const patchPrefs = (
    ctx: TestAppContext,
    token: string,
    body: Record<string, unknown>,
) => ctx.ok<PreferencesDto>("/api/preferences", {
    method: "PATCH",
    token,
    body,
});

Deno.test("preferences: authenticated appearance sync is isolated and partial updates preserve fields", async () => {
    await withTestApp(async (ctx) => {
        const first = await ctx.registerUser("appearance_a");
        assertObjectMatch(await getPrefs(ctx, first.token), {
            showHomeDate: true,
            showHomeTime: false,
            showHomeContinue: true,
            homeMastheadCollapsed: true,
            tabIcon: "editorial",
            visualStyle: "standard",
        });

        const second = await ctx.registerUser("appearance_b");
        const fullPatch = {
            theme: "high-contrast-dark",
            accent: "violet",
            searchShape: "pill",
            glassIntensity: "clear",
            visualStyle: "vivid",
            tabIcon: "keycap",
            defaultEngine: "google",
            showHomeDate: false,
            showHomeTime: true,
            showHomeContinue: false,
            homeMastheadCollapsed: false,
            showAppLabels: false,
        };
        assertObjectMatch(
            await patchPrefs(ctx, first.token, fullPatch),
            fullPatch,
        );

        const changed = await patchPrefs(ctx, first.token, { accent: "rose" });
        assertObjectMatch(changed, { ...fullPatch, accent: "rose" });

        assertObjectMatch(await getPrefs(ctx, first.token), {
            showHomeDate: false,
            homeMastheadCollapsed: false,
            showHomeTime: true,
            showHomeContinue: false,
        });

        // Choosing "follow wallpaper" again drops the manual override.
        assertEquals(
            (await patchPrefs(ctx, first.token, { accent: "wallpaper" }))
                .accent,
            "wallpaper",
        );

        assertObjectMatch(
            await patchPrefs(ctx, first.token, {
                backgroundImage: "https://example.com/layered-bg.jpg",
                botanicalScene: "ginkgo",
            }),
            {
                backgroundImage: "https://example.com/layered-bg.jpg",
                botanicalScene: "ginkgo",
            },
        );

        // Disabling image wallpaper keeps botanicalScene active
        assertObjectMatch(
            await patchPrefs(ctx, first.token, { backgroundImage: null }),
            { backgroundImage: null, botanicalScene: "ginkgo" },
        );

        // Active botanical species accepted; removed species rejected
        for (
            const species of ["maple", "eucalyptus", "plum", "fern"] as const
        ) {
            assertEquals(
                (await patchPrefs(ctx, first.token, {
                    botanicalScene: species,
                })).botanicalScene,
                species,
            );
        }
        for (const removed of ["orchid", "bamboo"] as const) {
            assertEquals(
                (await ctx.request("/api/preferences", {
                    method: "PATCH",
                    token: first.token,
                    body: { botanicalScene: removed },
                })).status,
                400,
            );
        }

        // Disabling botanicalScene independently
        assertEquals(
            (await patchPrefs(ctx, first.token, { botanicalScene: null }))
                .botanicalScene,
            null,
        );

        // All four quadrant visual styles accepted and persisted.
        for (const visualStyle of ["nocturne", "retro", "vivid", "standard"] as const) {
            assertEquals(
                (await patchPrefs(ctx, first.token, { visualStyle }))
                    .visualStyle,
                visualStyle,
            );
        }

        // User isolation
        assertObjectMatch(await getPrefs(ctx, second.token), {
            defaultEngine: "bing",
            theme: "system",
            botanicalScene: "auto",
            homeMastheadCollapsed: true,
            searchShape: "rounded",
            glassIntensity: "regular",
            visualStyle: "standard",
            tabIcon: "editorial",
            showAppLabels: true,
        });
    });
});

Deno.test("preferences: invalid wallpaper and appearance values are rejected", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.registerUser("appearance_valid");
        const invalidPatches: Array<Record<string, unknown>> = [
            { accent: "red" },
            {
                wallpaperPresentations: {
                    "invalid-source": {
                        composition: { focalX: 0.5, focalY: 0.5 },
                    },
                },
            },
            {
                wallpaperPresentations: {
                    "https://example.com/a.png": {
                        composition: { focalX: -0.1, focalY: 0.5 },
                    },
                },
            },
            {
                wallpaperPresentations: {
                    "https://example.com/a.png": {
                        composition: { focalX: 0.5, focalY: 1.5 },
                    },
                },
            },
            { backgroundImage: "https://user:pass@example.com/a.png" },
            { backgroundImage: "scene:botanical:ginkgo" },
            { botanicalScene: "unknown" },
            { botanicalScene: "GINKGO" },
            { showHomeDate: "yes" },
            { showHomeTime: 1 },
            { showHomeContinue: null },
            { homeMastheadCollapsed: "yes" },
            { searchShape: "square" },
            { glassIntensity: "ultra" },
            { glassIntensity: 0.5 },
            { visualStyle: "neon" },
            { visualStyle: 1 },
            { tabIcon: "glass" },
            { showAppLabels: "not-a-bool" },
            { accent: "neon_green" },
            { theme: "high-contrast" },
            { theme: "contrast-dark" },
        ];
        for (const patch of invalidPatches) {
            const res = await ctx.request("/api/preferences", {
                method: "PATCH",
                token,
                body: patch,
            });
            assertEquals(res.status, 400, JSON.stringify(patch));
        }
    });
});

Deno.test("preferences: new user GET and guest GET return canonical defaults", async () => {
    await withTestApp(async (ctx) => {
        const expected = { accent: DEFAULT_ACCENT, wallpaperPresentations: {} };
        assertObjectMatch(await getPrefs(ctx), expected);
        const { token } = await ctx.registerUser("canon_user");
        assertObjectMatch(await getPrefs(ctx, token), expected);
    });
});

Deno.test("preferences: first partial PATCH with accent-only seeds full canonical defaults including system settings", async () => {
    const settings = new SystemSettingsStore(":memory:");
    await settings.update({
        defaultEngine: "duckduckgo",
        defaultTheme: "dark",
        defaultSearchTarget: "new",
    });
    await withTestApp(async (ctx) => {
        await insertTestUser(ctx.store, {
            id: "first_patch_user",
            username: "first_patch_user",
            displayName: "First Patch",
        });
        const { token } = await ctx.auth.createSession("first_patch_user", 1);

        const expected = {
            wallpaperPresentations: {},
            defaultEngine: "duckduckgo",
            theme: "dark",
            searchTarget: "new",
        };
        assertObjectMatch(await patchPrefs(ctx, token, { accent: "violet" }), {
            ...expected,
            homeMastheadCollapsed: true,
        });
        assertObjectMatch(await getPrefs(ctx, token), expected);
    }, { settings });
});

Deno.test("preferences: subsequent partial updates preserve existing accent and presentation fields", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.registerUser("preserve_user");
        const init = await patchPrefs(ctx, token, {
            accent: "teal",
            wallpaperPresentations: {
                "https://example.com/wall-1.jpg": {
                    composition: { focalX: 0.4, focalY: 0.6 },
                },
            },
        });
        assertEquals(init.accent, "teal");
        assertEquals(
            init.wallpaperPresentations?.["https://example.com/wall-1.jpg"]
                ?.composition,
            { focalX: 0.4, focalY: 0.6 },
        );

        const patched = await patchPrefs(ctx, token, {
            wallpaperPresentations: {
                "https://example.com/wall-2.jpg": {
                    composition: { focalX: 0.5, focalY: 0.5 },
                },
            },
        });
        assertEquals(patched.accent, "teal");
        assertEquals(
            patched.wallpaperPresentations?.["https://example.com/wall-1.jpg"]
                ?.composition,
            { focalX: 0.4, focalY: 0.6 },
        );
        assertEquals(
            patched.wallpaperPresentations?.["https://example.com/wall-2.jpg"]
                ?.composition,
            { focalX: 0.5, focalY: 0.5 },
        );
    });
});

Deno.test("preferences: legacy DB row with NULL wallpaper_presentations deterministically migrates on GET", async () => {
    await withTestApp(async (ctx) => {
        await insertTestUser(ctx.store, {
            id: "legacy_user",
            username: "legacy_user",
            displayName: "Legacy",
        });
        await ctx.store.run(async (db) => {
            await db.insert(preferences).values({
                userId: "legacy_user",
                backgroundImage: "https://example.com/legacy.jpg",
                wallpaperCompositions: JSON.stringify({
                    "https://example.com/legacy.jpg": {
                        focalX: 0.25,
                        focalY: 0.75,
                    },
                }),
                wallpaperPresentations: null,
            }).run();
        });

        const { token } = await ctx.auth.createSession("legacy_user", 1);
        const data = await getPrefs(ctx, token);
        assertEquals(data.backgroundImage, "https://example.com/legacy.jpg");
        assertEquals(
            data.wallpaperPresentations?.["https://example.com/legacy.jpg"]
                ?.composition,
            { focalX: 0.25, focalY: 0.75 },
        );
    });
});

Deno.test("preferences: clear backgroundImage deactivates wallpaper but retains presentation record", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.registerUser("clear_test_user");
        await patchPrefs(ctx, token, {
            backgroundImage: "https://example.com/to-clear.jpg",
            wallpaperPresentations: {
                "https://example.com/to-clear.jpg": {
                    composition: { focalX: 0.3, focalY: 0.7 },
                },
            },
        });

        const cleared = await patchPrefs(ctx, token, { backgroundImage: null });
        assertEquals(cleared.backgroundImage, null);
        assertEquals(
            cleared.wallpaperPresentations?.["https://example.com/to-clear.jpg"]
                ?.composition,
            { focalX: 0.3, focalY: 0.7 },
        );
    });
});

Deno.test("preferences: remote LRU enforces max 24 limit and keeps the current background", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.registerUser("lru_user");
        const presentations: Record<string, unknown> = {};
        for (let i = 1; i <= 26; i++) {
            presentations[`https://example.com/bg-${i}.jpg`] = {
                composition: { focalX: 0.5, focalY: 0.5 },
            };
        }

        const data = await patchPrefs(ctx, token, {
            backgroundImage: "https://example.com/bg-26.jpg",
            wallpaperPresentations: presentations,
        });
        assertEquals(Object.keys(data.wallpaperPresentations ?? {}).length, 24);
        assertEquals(
            data.wallpaperPresentations?.["https://example.com/bg-1.jpg"],
            undefined,
        );
        assertEquals(
            data.wallpaperPresentations?.["https://example.com/bg-2.jpg"],
            undefined,
        );
        assertEquals(
            data.wallpaperPresentations?.["https://example.com/bg-26.jpg"]
                ?.composition,
            { focalX: 0.5, focalY: 0.5 },
        );
    });
});

Deno.test("preferences: darkWallpaperMode and darkBackgroundImage sync, validate, and protect dual slots", async () => {
    await withTempDir("pref-dark-wp-", async (tempDir) => {
        const wallpaper = new WallpaperService(tempDir);
        await withTestApp(async (ctx) => {
            const alice = await ctx.registerUser("dark_pref_alice");
            const bob = await ctx.registerUser("dark_pref_bob");
            const aliceUrl = `/api/wallpaper/${
                (await wallpaper.saveWallpaper(alice.user.id, PNG_HEADER)).id
            }`;
            const bobUrl = `/api/wallpaper/${
                (await wallpaper.saveWallpaper(bob.user.id, PNG_HEADER)).id
            }`;

            assertObjectMatch(await getPrefs(ctx, alice.token), {
                darkWallpaperMode: "follow",
                darkBackgroundImage: null,
            });

            for (const badMode of ["sepia", "auto"]) {
                assertEquals(
                    (await ctx.request("/api/preferences", {
                        method: "PATCH",
                        token: alice.token,
                        body: { darkWallpaperMode: badMode },
                    })).status,
                    400,
                );
            }
            assertEquals(
                (await ctx.request("/api/preferences", {
                    method: "PATCH",
                    token: alice.token,
                    body: { darkBackgroundImage: bobUrl },
                })).status,
                404,
            );

            for (
                const mode of ["ambient", "canvas", "custom", "follow"] as const
            ) {
                assertEquals(
                    (await patchPrefs(ctx, alice.token, {
                        darkWallpaperMode: mode,
                    })).darkWallpaperMode,
                    mode,
                );
            }

            const presentations: Record<string, unknown> = {
                "https://example.com/light-active.jpg": {
                    composition: { focalX: 0.25, focalY: 0.35 },
                },
            };
            for (let i = 1; i <= 25; i++) {
                presentations[`https://example.com/fill-${i}.jpg`] = {
                    composition: { focalX: 0.5, focalY: 0.5 },
                };
            }

            const updated = await patchPrefs(ctx, alice.token, {
                backgroundImage: "https://example.com/light-active.jpg",
                darkWallpaperMode: "custom",
                darkBackgroundImage: aliceUrl,
                wallpaperPresentations: presentations,
            });
            assertObjectMatch(updated, {
                backgroundImage: "https://example.com/light-active.jpg",
                darkWallpaperMode: "custom",
                darkBackgroundImage: aliceUrl,
            });
            assertEquals(
                updated.wallpaperPresentations?.[
                    "https://example.com/light-active.jpg"
                ]?.composition,
                { focalX: 0.25, focalY: 0.35 },
            );

            assertObjectMatch(
                await patchPrefs(ctx, alice.token, {
                    darkBackgroundImage: null,
                }),
                { darkBackgroundImage: null, darkWallpaperMode: "custom" },
            );
        }, { wallpaper });
    });
});

Deno.test("preferences: registration inherits guest scalar preferences, respects botanical off, strips wallpapers, and login never overwrites", async () => {
    await withTestApp(async (ctx) => {
        // 1. New registration inherits guest scalar appearance (including default botanical scene)
        //    and ignores anonymous wallpaper fields.
        const regRes = await ctx.request("/api/auth/register", {
            method: "POST",
            body: {
                username: "guest_inherit_user",
                displayName: "Guest Inherit",
                password: TEST_PASSWORD,
                initialPreferences: {
                    theme: "dark",
                    accent: "rose",
                    glassIntensity: "clear",
                    botanicalScene: "plum",
                    defaultEngine: "google",
                    searchShape: "pill",
                    tabIcon: "keycap",
                    darkWallpaperMode: "ambient",
                    searchTarget: "new",
                    showHomeDate: false,
                    showHomeTime: true,
                    homeMastheadCollapsed: false,
                    backgroundImage: "data:image/png;base64,AAAA",
                    darkBackgroundImage: "https://example.com/ignored.jpg",
                },
            },
        });
        assertEquals(regRes.status, 200);
        const inheritToken = extractCookie(regRes)!;
        assertObjectMatch(await getPrefs(ctx, inheritToken), {
            theme: "dark",
            accent: "rose",
            glassIntensity: "clear",
            botanicalScene: "plum",
            defaultEngine: "google",
            searchShape: "pill",
            tabIcon: "keycap",
            darkWallpaperMode: "ambient",
            searchTarget: "new",
            showHomeDate: false,
            showHomeTime: true,
            homeMastheadCollapsed: false,
            backgroundImage: null,
            darkBackgroundImage: null,
        });

        // 2. Guest who explicitly turned off botanical ink stays null on registration.
        const offRes = await ctx.request("/api/auth/register", {
            method: "POST",
            body: {
                username: "guest_botanical_off",
                displayName: "Guest Off",
                password: TEST_PASSWORD,
                initialPreferences: {
                    accent: "teal",
                    botanicalScene: null,
                },
            },
        });
        assertEquals(offRes.status, 200);
        const offToken = extractCookie(offRes)!;
        assertObjectMatch(await getPrefs(ctx, offToken), {
            accent: "teal",
            botanicalScene: null,
        });

        // Removed accents are rejected by API validation.
        for (const removed of ["cyan", "emerald", "amber"]) {
            const rejected = await ctx.request("/api/preferences", {
                method: "PATCH",
                token: offToken,
                body: { accent: removed },
            });
            assertEquals(rejected.status, 400);
        }

        // 3. Regular login never overwrites an existing account's cloud preferences.
        const existing = await ctx.registerUser("existing_cloud_user");
        await patchPrefs(ctx, existing.token, {
            theme: "dark",
            accent: "violet",
            glassIntensity: "soft",
            botanicalScene: "ginkgo",
            defaultEngine: "baidu",
            searchShape: "pill",
            tabIcon: "keycap",
        });

        const loginRes = await ctx.request("/api/auth/login", {
            method: "POST",
            body: {
                username: "existing_cloud_user",
                password: TEST_PASSWORD,
                initialPreferences: {
                    theme: "light",
                    accent: "rose",
                    glassIntensity: "clear",
                    botanicalScene: null,
                    defaultEngine: "bing",
                    searchShape: "rounded",
                    tabIcon: "editorial",
                },
            },
        });
        assertEquals(loginRes.status, 200);
        const loginToken = extractCookie(loginRes)!;
        assertObjectMatch(await getPrefs(ctx, loginToken), {
            theme: "dark",
            accent: "violet",
            glassIntensity: "soft",
            botanicalScene: "ginkgo",
            defaultEngine: "baidu",
            searchShape: "pill",
            tabIcon: "keycap",
        });
    });
});
