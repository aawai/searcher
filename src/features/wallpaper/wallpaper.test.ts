import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { test, vi } from "vitest";

const fsStubs = vi.hoisted(() => ({
    rm: null as null | ((path: string, options?: unknown) => Promise<void>),
    rename: null as null | ((oldPath: string, newPath: string) => Promise<void>),
}));
vi.mock("node:fs/promises", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:fs/promises")>();
    return {
        ...actual,
        rm: (path: string, options?: Parameters<typeof actual.rm>[1]) =>
            fsStubs.rm
                ? fsStubs.rm(String(path), options)
                : actual.rm(path, options),
        rename: (oldPath: string, newPath: string) =>
            fsStubs.rename
                ? fsStubs.rename(String(oldPath), String(newPath))
                : actual.rename(oldPath, newPath),
    };
});
import { assertEquals, assertRejects } from "@std/assert";
import { STATUS_CODE } from "@std/http/status";
import { join } from "node:path";
import { createApp } from "../../app.ts";
import { SystemSettingsStore } from "../system/settings-store.ts";
import type { PreferencesDto } from "@shared/contracts.ts";
import {
    AVIF_HEADER,
    cookieHeader,
    expectOk,
    JPEG_HEADER,
    PNG_HEADER,
    SVG_SAMPLE,
    type TestAppContext,
    WEBP_HEADER,
    withTempDir,
    withTestApp,
} from "../../testing/helpers.ts";
import {
    ManifestCorruptionError,
    MAX_USER_WALLPAPERS,
    WallpaperService,
} from "./service.ts";

interface WallpaperUploadResult {
    id: string;
    url: string;
    focalX: number;
    focalY: number;
}

function makeImageForm(
    bytes: Uint8Array,
    filename = "bg.png",
    mime = "image/png",
    extra?: Record<string, string>,
): FormData {
    const form = new FormData();
    form.append(
        "image",
        new Blob([bytes as BlobPart], { type: mime }),
        filename,
    );
    if (extra) {
        for (const [key, value] of Object.entries(extra)) {
            form.append(key, value);
        }
    }
    return form;
}

function pngBytes(...tail: number[]): Uint8Array {
    return new Uint8Array([...PNG_HEADER, ...tail]);
}

function withWallpaperApp<T>(
    prefix: string,
    fn: (
        ctx: TestAppContext & { tempDir: string; wallpaper: WallpaperService },
    ) => Promise<T>,
    options?: { maxUserWallpapers?: number; now?: () => number },
): Promise<T> {
    return withTempDir(prefix, (tempDir) => {
        const now = options?.now ?? (() => Date.now());
        const wallpaper = new WallpaperService(
            tempDir,
            options?.maxUserWallpapers,
            now,
        );
        return withTestApp(
            (ctx) => fn({ ...ctx, tempDir, wallpaper }),
            { wallpaper, now },
        );
    });
}

async function uploadWallpaper(
    ctx: TestAppContext,
    token: string,
    bytes: Uint8Array,
    filename = "wp.png",
    mime = "image/png",
    extra?: Record<string, string>,
): Promise<WallpaperUploadResult> {
    const res = await ctx.request("/api/wallpaper", {
        method: "POST",
        token,
        body: makeImageForm(bytes, filename, mime, extra),
    });
    return await expectOk<WallpaperUploadResult>(res);
}

async function getPreferences(
    ctx: TestAppContext,
    token: string,
): Promise<PreferencesDto> {
    return await ctx.ok<PreferencesDto>("/api/preferences", { token });
}

function patchPreferences(
    ctx: TestAppContext,
    token: string,
    body: Record<string, unknown>,
): Promise<Response> {
    return ctx.request("/api/preferences", { method: "PATCH", token, body });
}

async function withStubbedRemoveOnce<T>(
    suffix: string,
    errorMessage: string,
    fn: () => Promise<T>,
): Promise<T> {
    const { rm: origRemove } = await vi.importActual<
        typeof import("node:fs/promises")
    >("node:fs/promises");
    let failOnce = true;
    fsStubs.rm = async (path, options) => {
        if (failOnce && path.endsWith(suffix)) {
            failOnce = false;
            throw new Error(errorMessage);
        }
        return await origRemove(
            path,
            options as Parameters<typeof origRemove>[1],
        );
    };
    try {
        return await fn();
    } finally {
        fsStubs.rm = null;
    }
}

test("wallpaper: failed deletion compensation retains staged bytes for recovery", async () => {
    await withTempDir("wallpaper-compensation-", async (dir) => {
        const service = new WallpaperService(dir);
        const owner = crypto.randomUUID();
        const asset = await service.saveWallpaper(owner, PNG_HEADER);
        const staged = join(dir, asset.id + ".bin.deleting");
        const original = join(dir, asset.id + ".bin");
        const actualFs = await vi.importActual<
            typeof import("node:fs/promises")
        >("node:fs/promises");
        try {
            fsStubs.rm = (path, options) =>
                path === staged
                    ? Promise.reject(
                        Object.assign(new Error("unlink denied"), {
                            code: "EACCES",
                        }),
                    )
                    : actualFs.rm(
                        path,
                        options as Parameters<typeof actualFs.rm>[1],
                    );
            fsStubs.rename = (from, to) =>
                from === staged && to === original
                    ? Promise.reject(
                        Object.assign(new Error("restore denied"), {
                            code: "EACCES",
                        }),
                    )
                    : actualFs.rename(from, to);
            const error = await assertRejects(
                () => service.deleteWallpaper(asset.id, owner),
                AggregateError,
            );
            assertEquals(
                error.errors.map((failure: Error) => failure.message),
                ["unlink denied", "restore denied"],
            );
            assertEquals(await readFile(staged).then((b) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength)), PNG_HEADER);
        } finally {
            fsStubs.rm = null;
            fsStubs.rename = null;
        }
    });
});

test("wallpaper: upload, auth, mime, retrieval, and persistence contract", async () => {
    await withWallpaperApp(
        "searcher_test_wallpapers_",
        async (ctx) => {
            const alice = await ctx.registerUser("alice_wp");
            const bob = await ctx.registerUser("bob_wp");

            // 1. Unauthenticated upload -> 401
            assertEquals(
                (await ctx.request("/api/wallpaper", {
                    method: "POST",
                    body: makeImageForm(PNG_HEADER, "bg.png"),
                })).status,
                STATUS_CODE.Unauthorized,
            );

            // 2. Reject non-multipart Content-Type on POST /api/wallpaper -> 415
            assertEquals(
                (await ctx.request("/api/wallpaper", {
                    method: "POST",
                    token: alice.token,
                    body: { image: "something" },
                })).status,
                STATUS_CODE.UnsupportedMediaType,
            );

            // 3. Reject SVG upload -> 400
            assertEquals(
                (await ctx.request("/api/wallpaper", {
                    method: "POST",
                    token: alice.token,
                    body: makeImageForm(
                        SVG_SAMPLE,
                        "icon.svg",
                        "image/svg+xml",
                    ),
                })).status,
                STATUS_CODE.BadRequest,
            );

            // 4. Successful PNG upload by Alice
            const pngContent = pngBytes(1, 2, 3, 4);
            const uploaded = await uploadWallpaper(
                ctx,
                alice.token,
                pngContent,
                "alice.png",
            );
            const wallpaperUrl = uploaded.url;
            assertEquals(typeof wallpaperUrl, "string");

            // 5. Alice retrieves her wallpaper -> 200, exact bytes and image/png
            const getAliceRes = await ctx.request(wallpaperUrl, {
                token: alice.token,
            });
            assertEquals(getAliceRes.status, STATUS_CODE.OK);
            assertEquals(getAliceRes.headers.get("content-type"), "image/png");
            assertEquals(
                new Uint8Array(await getAliceRes.arrayBuffer()),
                pngContent,
            );

            // 6. Bob attempts to retrieve Alice's wallpaper -> 404 (isolation check)
            assertEquals(
                (await ctx.request(wallpaperUrl, { token: bob.token })).status,
                STATUS_CODE.NotFound,
            );

            assertEquals(
                (await patchPreferences(ctx, alice.token, {
                    backgroundImage: wallpaperUrl,
                })).status,
                STATUS_CODE.OK,
            );
            assertEquals(
                (await getPreferences(ctx, alice.token)).backgroundImage,
                wallpaperUrl,
            );
            assertEquals(
                (await patchPreferences(ctx, bob.token, {
                    backgroundImage: wallpaperUrl,
                })).status,
                STATUS_CODE.NotFound,
            );

            // 7. Unauthenticated GET -> 401
            assertEquals(
                (await ctx.request(wallpaperUrl)).status,
                STATUS_CODE.Unauthorized,
            );

            // 8. Persistence across app restart
            const restartedApp = createApp({
                store: ctx.store,
                auth: ctx.auth,
                origin: ctx.origin,
                wallpaper: new WallpaperService(ctx.tempDir),
                settings: new SystemSettingsStore(":memory:"),
                now: () => Date.now(),
            });
            const getRestartedRes = await restartedApp.request(wallpaperUrl, {
                method: "GET",
                headers: { cookie: cookieHeader(alice.token) },
            });
            assertEquals(getRestartedRes.status, STATUS_CODE.OK);
            assertEquals(
                new Uint8Array(await getRestartedRes.arrayBuffer()),
                pngContent,
            );

            // 9. Multi-format support: JPEG, WebP, AVIF
            for (
                const [format, header, mime] of [
                    ["jpeg", JPEG_HEADER, "image/jpeg"],
                    ["webp", WEBP_HEADER, "image/webp"],
                    ["avif", AVIF_HEADER, "image/avif"],
                ] as const
            ) {
                const { url } = await uploadWallpaper(
                    ctx,
                    alice.token,
                    new Uint8Array([...header, 99, 88, 77]),
                    `test.${format}`,
                    mime,
                );
                const gRes = await ctx.request(url, { token: alice.token });
                assertEquals(gRes.status, STATUS_CODE.OK);
                assertEquals(gRes.headers.get("content-type"), mime);
            }

            // 10. Oversized file (> 5 MiB) rejected with 413
            assertEquals(
                (await ctx.request("/api/wallpaper", {
                    method: "POST",
                    token: alice.token,
                    body: makeImageForm(
                        new Uint8Array(5 * 1024 * 1024 + 10),
                        "huge.png",
                    ),
                })).status,
                413,
            );

            // 11. Explicit delete on the latest uploaded wallpaper
            const { url: toDeleteUrl } = await uploadWallpaper(
                ctx,
                alice.token,
                pngContent,
                "alice.png",
            );
            assertEquals(
                (await ctx.request(toDeleteUrl, {
                    method: "DELETE",
                    token: alice.token,
                })).status,
                STATUS_CODE.OK,
            );
            assertEquals(
                (await ctx.request(toDeleteUrl, { token: alice.token })).status,
                STATUS_CODE.NotFound,
            );

            // The original image is still within the five-image history.
            assertEquals(
                (await ctx.request(wallpaperUrl, { token: alice.token }))
                    .status,
                STATUS_CODE.OK,
            );
        },
    );
});

test("wallpaper: concurrent uploads maintain record integrity without dropping", async () => {
    await withWallpaperApp(
        "searcher_test_concurrent_",
        async (ctx) => {
            const user = await ctx.registerUser("concurrent_user");
            const urls = await Promise.all(
                Array.from({ length: 6 }, async (_, idx) => {
                    const { url } = await uploadWallpaper(
                        ctx,
                        user.token,
                        pngBytes(idx, 10, 20, 30),
                        `c_${idx}.png`,
                    );
                    return url;
                }),
            );
            assertEquals(urls.length, 6);

            const manifest = JSON.parse(
                await readFile(join(ctx.tempDir, "manifest.json"), "utf8"),
            );
            assertEquals(manifest.length, 6);

            for (let idx = 0; idx < urls.length; idx++) {
                const getRes = await ctx.request(urls[idx], {
                    token: user.token,
                });
                assertEquals(getRes.status, STATUS_CODE.OK);
                assertEquals(
                    new Uint8Array(
                        await getRes.arrayBuffer(),
                    )[PNG_HEADER.length],
                    idx,
                );
            }
        },
        { maxUserWallpapers: 20 },
    );
});

test("wallpaper: per-user quota bounds storage and evicts oldest files cleanly", async () => {
    await withWallpaperApp(
        "searcher_test_quota_",
        async (ctx) => {
            const user = await ctx.registerUser("quota_user");
            const urls: string[] = [];
            for (let i = 0; i < 6; i++) {
                const { url } = await uploadWallpaper(
                    ctx,
                    user.token,
                    pngBytes(100 + i, 1, 2, 3),
                    `wp_${i}.png`,
                );
                urls.push(url);
            }

            const listed = await ctx.ok<WallpaperUploadResult[]>(
                "/api/wallpaper",
                { token: user.token },
            );
            assertEquals(
                listed,
                urls.slice(1).reverse().map((url) => ({
                    id: url.replace("/api/wallpaper/", ""),
                    url,
                    focalX: 0.5,
                    focalY: 0.5,
                })),
            );

            const other = await ctx.registerUser("another_quota_user");
            assertEquals(
                await ctx.ok<WallpaperUploadResult[]>("/api/wallpaper", {
                    token: other.token,
                }),
                [],
            );
            assertEquals(
                (await ctx.request("/api/wallpaper")).status,
                STATUS_CODE.Unauthorized,
            );

            // Url 0 (oldest) should have been evicted
            const firstId = urls[0].replace("/api/wallpaper/", "");
            const firstFileExists = await stat(
                join(ctx.tempDir, `${firstId}.bin`),
            ).then(() => true).catch(() => false);
            assertEquals(
                firstFileExists,
                false,
                "Oldest wallpaper binary file must be deleted upon quota eviction",
            );
            assertEquals(
                (await ctx.request(urls[0], { token: user.token })).status,
                STATUS_CODE.NotFound,
            );

            // The five newest images remain accessible.
            for (let i = 1; i <= 5; i++) {
                assertEquals(
                    (await ctx.request(urls[i], { token: user.token })).status,
                    STATUS_CODE.OK,
                );
                const id = urls[i].replace("/api/wallpaper/", "");
                const exists = await stat(join(ctx.tempDir, `${id}.bin`))
                    .then(() => true).catch(() => false);
                assertEquals(exists, true);
            }

            const manifest = JSON.parse(
                await readFile(join(ctx.tempDir, "manifest.json"), "utf8"),
            );
            assertEquals(manifest.length, 5);
        },
        { maxUserWallpapers: MAX_USER_WALLPAPERS, now: () => 10000 },
    );
});

test("wallpaper: malformed manifest fails closed and does not silently wipe", async () => {
    await withTempDir("searcher_test_malformed_", async (tempDir) => {
        const manifestPath = join(tempDir, "manifest.json");
        await writeFile(manifestPath, "{ corrupt json", "utf8");

        const service = new WallpaperService(tempDir);
        await assertRejects(
            () => service.saveWallpaper("user1", pngBytes(1, 2, 3)),
            ManifestCorruptionError,
        );
        assertEquals(await readFile(manifestPath, "utf8"), "{ corrupt json");

        const invalidSchema = JSON.stringify([{ invalid: true }]);
        await writeFile(manifestPath, invalidSchema, "utf8");
        await assertRejects(
            () => service.getWallpaper(crypto.randomUUID(), "user1"),
            ManifestCorruptionError,
        );
        assertEquals(await readFile(manifestPath, "utf8"), invalidSchema);
    });
});

test("wallpaper: orphaned payload is deleted if manifest commit fails", async () => {
    await withTempDir("searcher_test_orphan_", async (tempDir) => {
        const service = new WallpaperService(tempDir);
        // Sabotage manifest.json as a directory so write/rename fails
        await mkdir(join(tempDir, "manifest.json"));
        await assertRejects(() =>
            service.saveWallpaper("user_orphan", pngBytes(5, 6, 7))
        );

        const bins: string[] = [];
        for (const entry of await readdir(tempDir, { withFileTypes: true })) {
            if (entry.name.endsWith(".bin")) bins.push(entry.name);
        }
        assertEquals(
            bins.length,
            0,
            "No orphaned .bin files should linger after manifest commit failure",
        );
    });
});

test("wallpaper: asset record focal defaults from old manifest and updates via API", async () => {
    await withWallpaperApp("searcher_test_focal_", async (ctx) => {
        const user = await ctx.registerUser("focal_user");
        const otherUser = await ctx.registerUser("other_focal_user");

        // 1. Legacy manifest without focalX / focalY defaults to 0.5, 0.5
        const legacyId = "11111111-2222-3333-4444-555555555555";
        await writeFile(join(ctx.tempDir, "manifest.json"), JSON.stringify([{
                id: legacyId,
                userId: user.user.id,
                contentType: "image/png",
                size: 100,
                createdAt: 1000,
            }]), "utf8");
        await writeFile(join(ctx.tempDir, `${legacyId}.bin`), pngBytes(1));

        const history = await ctx.ok<WallpaperUploadResult[]>(
            "/api/wallpaper",
            { token: user.token },
        );
        assertEquals(history.length, 1);
        assertEquals(history[0].focalX, 0.5);
        assertEquals(history[0].focalY, 0.5);

        // 2. Upload with valid custom focalX and focalY
        const uploaded = await uploadWallpaper(
            ctx,
            user.token,
            pngBytes(2),
            "focal.png",
            "image/png",
            { focalX: "0.25", focalY: "0.75" },
        );
        assertEquals(uploaded.focalX, 0.25);
        assertEquals(uploaded.focalY, 0.75);

        // 3. Upload with invalid focal coordinates rejected with 400
        for (
            const [filename, seed, extra] of [
                ["bad1.png", 3, { focalX: "1.5" }],
                ["bad2.png", 4, { focalY: "-0.1" }],
            ] as const
        ) {
            assertEquals(
                (await ctx.request("/api/wallpaper", {
                    method: "POST",
                    token: user.token,
                    body: makeImageForm(
                        pngBytes(seed),
                        filename,
                        "image/png",
                        extra,
                    ),
                })).status,
                STATUS_CODE.BadRequest,
            );
        }

        // 4. PATCH /api/wallpaper/:id updates focal composition & syncs preferences
        const patched = await ctx.ok<WallpaperUploadResult>(
            `/api/wallpaper/${uploaded.id}`,
            {
                method: "PATCH",
                token: user.token,
                body: { focalX: 0.1, focalY: 0.9 },
            },
        );
        assertEquals(patched.focalX, 0.1);
        assertEquals(patched.focalY, 0.9);

        const prefs = await getPreferences(ctx, user.token);
        assertEquals(
            prefs.wallpaperPresentations?.[`/api/wallpaper/${uploaded.id}`]
                ?.composition,
            { focalX: 0.1, focalY: 0.9 },
        );

        // 5. Non-owner cannot PATCH (404), out-of-bounds rejected (400)
        assertEquals(
            (await ctx.request(`/api/wallpaper/${uploaded.id}`, {
                method: "PATCH",
                token: otherUser.token,
                body: { focalX: 0.5, focalY: 0.5 },
            })).status,
            STATUS_CODE.NotFound,
        );
        assertEquals(
            (await ctx.request(`/api/wallpaper/${uploaded.id}`, {
                method: "PATCH",
                token: user.token,
                body: { focalX: 2.0 },
            })).status,
            STATUS_CODE.BadRequest,
        );
    });
});

test("wallpaper: private no-cache ETag and conditional 304 vs auth isolation", async () => {
    await withWallpaperApp("searcher_test_cache_", async (ctx) => {
        const alice = await ctx.registerUser("cache_alice");
        const bob = await ctx.registerUser("cache_bob");
        const { url } = await uploadWallpaper(
            ctx,
            alice.token,
            pngBytes(42),
            "cached.png",
        );

        const getRes = await ctx.request(url, { token: alice.token });
        assertEquals(getRes.status, STATUS_CODE.OK);
        assertEquals(getRes.headers.get("cache-control"), "private, no-cache");
        const etag = getRes.headers.get("etag");
        assertEquals(typeof etag, "string");
        assertEquals(getRes.headers.get("x-content-type-options"), "nosniff");

        const revalidateRes = await ctx.request(url, {
            token: alice.token,
            headers: { "if-none-match": etag! },
        });
        assertEquals(revalidateRes.status, 304);
        assertEquals(
            revalidateRes.headers.get("cache-control"),
            "private, no-cache",
        );
        assertEquals(await revalidateRes.text(), "");

        // Different user -> 404, unauthenticated -> 401 (no leak)
        assertEquals(
            (await ctx.request(url, {
                token: bob.token,
                headers: { "if-none-match": etag! },
            })).status,
            STATUS_CODE.NotFound,
        );
        assertEquals(
            (await ctx.request(url, { headers: { "if-none-match": etag! } }))
                .status,
            STATUS_CODE.Unauthorized,
        );
    });
});

test("wallpaper: deletion referential integrity and recoverable rollback on failure", async () => {
    await withWallpaperApp("searcher_test_delete_", async (ctx) => {
        const user = await ctx.registerUser("delete_user");
        const { url: url1 } = await uploadWallpaper(
            ctx,
            user.token,
            pngBytes(1),
            "w1.png",
        );
        const { url: url2 } = await uploadWallpaper(
            ctx,
            user.token,
            pngBytes(2),
            "w2.png",
        );

        assertEquals(
            (await patchPreferences(ctx, user.token, { backgroundImage: url1 }))
                .status,
            STATUS_CODE.OK,
        );

        // 1. Delete non-active wallpaper (url2) -> url1 remains as backgroundImage
        assertEquals(
            (await ctx.request(url2, { method: "DELETE", token: user.token }))
                .status,
            STATUS_CODE.OK,
        );
        assertEquals(
            (await getPreferences(ctx, user.token)).backgroundImage,
            url1,
        );

        // 2. Failure rollback: if manifest update fails, DB preference is rolled back
        const { url: url3 } = await uploadWallpaper(
            ctx,
            user.token,
            pngBytes(3),
            "w3.png",
        );
        await patchPreferences(ctx, user.token, { backgroundImage: url3 });

        const manifestPath = join(ctx.tempDir, "manifest.json");
        const originalManifestContent = await readFile(manifestPath, "utf8");
        await rm(manifestPath);
        await mkdir(manifestPath);

        assertEquals(
            (await ctx.request(url3, { method: "DELETE", token: user.token }))
                .status,
            500,
        );

        await rm(manifestPath, { recursive: true, force: true });
        await writeFile(manifestPath, originalManifestContent, "utf8");
        assertEquals(
            (await getPreferences(ctx, user.token)).backgroundImage,
            url3,
        );
    });
});

test("wallpaper: quota eviction prioritizes non-active wallpapers and clears preference if active is evicted", async () => {
    await withWallpaperApp(
        "searcher_test_quota_evict_",
        async (ctx) => {
            const user = await ctx.registerUser("quota_evict_user");
            const urls: string[] = [];
            for (let i = 1; i <= 3; i++) {
                urls.push(
                    (await uploadWallpaper(
                        ctx,
                        user.token,
                        pngBytes(i),
                        `w${i}.png`,
                    )).url,
                );
            }

            assertEquals(
                (await patchPreferences(ctx, user.token, {
                    backgroundImage: urls[0],
                })).status,
                STATUS_CODE.OK,
            );

            // Upload 4th wallpaper -> FIFO evicts oldest (w1), clearing preference & composition
            await uploadWallpaper(ctx, user.token, pngBytes(4), "w4.png");
            assertEquals(
                (await ctx.request(urls[0], { token: user.token })).status,
                STATUS_CODE.NotFound,
            );
            assertEquals(
                (await ctx.request(urls[1], { token: user.token })).status,
                STATUS_CODE.OK,
            );

            const prefs = await getPreferences(ctx, user.token);
            assertEquals(prefs.backgroundImage, null);
            assertEquals(prefs.wallpaperPresentations?.[urls[0]], undefined);
        },
        { maxUserWallpapers: 3 },
    );
});

test("wallpaper: source validation for HTTPS, uploaded owner, and gradient rejection", async () => {
    await withWallpaperApp("searcher_test_sources_", async (ctx) => {
        const alice = await ctx.registerUser("source_alice");
        const bob = await ctx.registerUser("source_bob");
        const { url: aliceWpUrl } = await uploadWallpaper(
            ctx,
            alice.token,
            pngBytes(1),
            "alice_bg.png",
        );

        const cases: Array<
            [string, Record<string, unknown>, number]
        > = [
            [alice.token, { backgroundImage: aliceWpUrl }, STATUS_CODE.OK],
            [
                alice.token,
                { backgroundImage: "https://example.com/wallpaper.jpg" },
                STATUS_CODE.OK,
            ],
            [
                alice.token,
                {
                    wallpaperCompositions: {
                        [aliceWpUrl]: { focalX: 0.3, focalY: 0.7 },
                        "https://example.com/other.jpg": {
                            focalX: 0.4,
                            focalY: 0.6,
                        },
                    },
                },
                STATUS_CODE.OK,
            ],
            [bob.token, { backgroundImage: aliceWpUrl }, STATUS_CODE.NotFound],
            [
                bob.token,
                {
                    wallpaperCompositions: {
                        [aliceWpUrl]: { focalX: 0.5, focalY: 0.5 },
                    },
                },
                STATUS_CODE.NotFound,
            ],
            [
                alice.token,
                { backgroundImage: "http://example.com/wp.jpg" },
                STATUS_CODE.BadRequest,
            ],
            [
                alice.token,
                { backgroundImage: "linear-gradient(red, blue)" },
                STATUS_CODE.BadRequest,
            ],
        ];
        for (const [token, body, expectedStatus] of cases) {
            assertEquals(
                (await patchPreferences(ctx, token, body)).status,
                expectedStatus,
            );
        }
    });
});

test("wallpaper: concurrent select and delete race condition avoids dangling reference", async () => {
    await withWallpaperApp("searcher_test_race_", async (ctx) => {
        const user = await ctx.registerUser("race_user");
        const { url: wpUrl } = await uploadWallpaper(
            ctx,
            user.token,
            pngBytes(99),
            "race.png",
        );

        const [delRes] = await Promise.all([
            ctx.request(wpUrl, { method: "DELETE", token: user.token }),
            patchPreferences(ctx, user.token, { backgroundImage: wpUrl }),
        ]);
        assertEquals(delRes.status, STATUS_CODE.OK);
        assertEquals(
            (await getPreferences(ctx, user.token)).backgroundImage,
            null,
            "Preferences backgroundImage must never reference a deleted wallpaper after concurrent race",
        );
    });
});

test("wallpaper: file deletion failure rolls back manifest, preferences, and staged file", async () => {
    await withWallpaperApp("searcher_test_rollback_", async (ctx) => {
        const user = await ctx.registerUser("rollback_user");
        const { id, url: wpUrl } = await uploadWallpaper(
            ctx,
            user.token,
            pngBytes(77),
            "rollback.png",
        );
        await patchPreferences(ctx, user.token, {
            backgroundImage: wpUrl,
            wallpaperCompositions: { [wpUrl]: { focalX: 0.3, focalY: 0.7 } },
        });

        await withStubbedRemoveOnce(
            ".deleting",
            "Simulated disk error during unlink",
            async () => {
                assertEquals(
                    (await ctx.request(wpUrl, {
                        method: "DELETE",
                        token: user.token,
                    })).status,
                    500,
                );
            },
        );

        // Verify full rollback: file, manifest, preferences, and GET access
        assertEquals(
            (await stat(join(ctx.tempDir, `${id}.bin`))).isFile(),
            true,
        );
        const manifest = JSON.parse(
            await readFile(join(ctx.tempDir, "manifest.json"), "utf8"),
        ) as Array<{ id: string }>;
        assertEquals(manifest.some((r) => r.id === id), true);

        const prefs = await getPreferences(ctx, user.token);
        assertEquals(prefs.backgroundImage, wpUrl);
        assertEquals(prefs.wallpaperPresentations?.[wpUrl]?.composition, {
            focalX: 0.3,
            focalY: 0.7,
        });
        assertEquals(
            (await ctx.request(wpUrl, { token: user.token })).status,
            STATUS_CODE.OK,
        );
    });
});

test("wallpaper: preferences PATCH canonicalizes sources, delete clears background and presentation", async () => {
    await withWallpaperApp("searcher_test_canonical_", async (ctx) => {
        const user = await ctx.registerUser("canonical_user");
        const { id } = await uploadWallpaper(
            ctx,
            user.token,
            pngBytes(1),
            "canon.png",
        );

        const upperUrl = ` /api/wallpaper/${id.toUpperCase()} `;
        assertEquals(
            (await patchPreferences(ctx, user.token, {
                backgroundImage: upperUrl,
                wallpaperCompositions: {
                    [upperUrl]: { focalX: 0.2, focalY: 0.8 },
                },
            })).status,
            STATUS_CODE.OK,
        );

        const canonicalUrl = `/api/wallpaper/${id.toLowerCase()}`;
        const prefs = await getPreferences(ctx, user.token);
        assertEquals(prefs.backgroundImage, canonicalUrl);
        assertEquals(
            prefs.wallpaperPresentations?.[canonicalUrl]?.composition,
            {
                focalX: 0.2,
                focalY: 0.8,
            },
        );

        assertEquals(
            (await ctx.request(canonicalUrl, {
                method: "DELETE",
                token: user.token,
            })).status,
            STATUS_CODE.OK,
        );
        const postDel = await getPreferences(ctx, user.token);
        assertEquals(postDel.backgroundImage, null);
        assertEquals(postDel.wallpaperPresentations?.[canonicalUrl], undefined);
    });
});

test("wallpaper: preferences PATCH validates all keys before mutation (zero partial updates)", async () => {
    await withWallpaperApp("searcher_test_atomic_patch_", async (ctx) => {
        const alice = await ctx.registerUser("atomic_alice");
        const bob = await ctx.registerUser("atomic_bob");
        const { id: idA, url: urlA } = await uploadWallpaper(
            ctx,
            alice.token,
            pngBytes(1),
            "alice.png",
        );
        const { url: urlB } = await uploadWallpaper(
            ctx,
            bob.token,
            pngBytes(2),
            "bob.png",
        );

        assertEquals(
            (await patchPreferences(ctx, alice.token, {
                wallpaperCompositions: {
                    [urlA]: { focalX: 0.1, focalY: 0.9 },
                    [urlB]: { focalX: 0.3, focalY: 0.7 },
                },
            })).status,
            STATUS_CODE.NotFound,
        );

        const getA = await ctx.wallpaper.getWallpaper(idA, alice.user.id);
        assertEquals(getA?.record.focalX, 0.5);
        assertEquals(getA?.record.focalY, 0.5);
    });
});

test("wallpaper: updateWallpaperComposition rolls back manifest on DB preferences failure", async () => {
    await withWallpaperApp("searcher_test_comp_rollback_", async (ctx) => {
        const user = await ctx.registerUser("comp_rb_user");
        const { id } = await uploadWallpaper(
            ctx,
            user.token,
            pngBytes(1),
            "comp.png",
        );

        const initial = await ctx.wallpaper.getWallpaper(id, user.user.id);
        assertEquals(initial?.record.focalX, 0.5);
        assertEquals(initial?.record.focalY, 0.5);

        const origRun = ctx.store.run.bind(ctx.store);
        let failNextDb = true;
        // @ts-ignore: mock store.run for testing DB failure
        ctx.store.run = async (fn: unknown) => {
            if (failNextDb) {
                failNextDb = false;
                throw new Error("Simulated DB connection failure");
            }
            return await origRun(fn as Parameters<typeof origRun>[0]);
        };
        try {
            await assertRejects(() =>
                ctx.wallpaper.updateWallpaperComposition(id, user.user.id, {
                    focalX: 0.1,
                    focalY: 0.9,
                })
            );
        } finally {
            ctx.store.run = origRun;
        }

        const postFailure = await ctx.wallpaper.getWallpaper(id, user.user.id);
        assertEquals(
            postFailure?.record.focalX,
            0.5,
            "FocalX must be rolled back on DB failure",
        );
        assertEquals(
            postFailure?.record.focalY,
            0.5,
            "FocalY must be rolled back on DB failure",
        );
    });
});

test("wallpaper: single-payload eviction unlink failure restores the evicted file from in-memory bytes", async () => {
    await withWallpaperApp(
        "searcher_test_multi_evict_rb_",
        async (ctx) => {
            const user = await ctx.registerUser("multi_evict_user");
            const w1 = await uploadWallpaper(
                ctx,
                user.token,
                pngBytes(1, 10, 20),
                "w1.png",
            );
            await uploadWallpaper(
                ctx,
                user.token,
                pngBytes(2, 10, 20),
                "w2.png",
            );

            await withStubbedRemoveOnce(
                ".deleting",
                "Simulated disk error during eviction unlink",
                async () => {
                    assertEquals(
                        (await ctx.request("/api/wallpaper", {
                            method: "POST",
                            token: user.token,
                            body: makeImageForm(pngBytes(3, 30, 40), "w3.png"),
                        })).status,
                        500,
                    );
                },
            );

            assertEquals(
                (await stat(join(ctx.tempDir, `${w1.id}.bin`))).isFile(),
                true,
            );
            assertEquals(
                (await ctx.request(w1.url, { token: user.token })).status,
                STATUS_CODE.OK,
            );
        },
        { maxUserWallpapers: 2 },
    );
});

test("wallpaper: deleteWallpaper and quota eviction clear darkBackgroundImage when referenced", async () => {
    let tick = 1_700_000_000_000;
    await withWallpaperApp(
        "wallpaper-dark-slot-cleanup-",
        async (ctx) => {
            const user = await ctx.registerUser("dark_cleanup_user");
            const w1 = await uploadWallpaper(
                ctx,
                user.token,
                pngBytes(1),
                "w1.png",
            );
            const w2 = await uploadWallpaper(
                ctx,
                user.token,
                pngBytes(2),
                "w2.png",
            );

            assertEquals(
                (await patchPreferences(ctx, user.token, {
                    backgroundImage: w2.url,
                    darkWallpaperMode: "custom",
                    darkBackgroundImage: w1.url,
                })).status,
                STATUS_CODE.OK,
            );

            // Upload w3 -> evicts oldest w1; darkBackgroundImage clears, backgroundImage stays w2
            const w3 = await uploadWallpaper(
                ctx,
                user.token,
                pngBytes(3),
                "w3.png",
            );
            const afterEvict = await getPreferences(ctx, user.token);
            assertEquals(afterEvict.darkBackgroundImage, null);
            assertEquals(afterEvict.backgroundImage, w2.url);

            // Set w2 as darkBackgroundImage and delete w2 explicitly
            assertEquals(
                (await patchPreferences(ctx, user.token, {
                    backgroundImage: w3.url,
                    darkBackgroundImage: w2.url,
                })).status,
                STATUS_CODE.OK,
            );
            assertEquals(
                (await ctx.request(`/api/wallpaper/${w2.id}`, {
                    method: "DELETE",
                    token: user.token,
                })).status,
                STATUS_CODE.OK,
            );

            const afterDelete = await getPreferences(ctx, user.token);
            assertEquals(afterDelete.darkBackgroundImage, null);
            assertEquals(afterDelete.backgroundImage, w3.url);
        },
        { maxUserWallpapers: 2, now: () => ++tick },
    );
});

test("wallpaper: manifest-visible blobs stay readable during save eviction and delete, and rollback preserves concurrent preference updates", async () => {
    let tick = 1_700_000_000_000;
    await withWallpaperApp(
        "wallpaper-saga-order-",
        async (ctx) => {
            const user = await ctx.registerUser("saga_user");
            const w1 = await uploadWallpaper(
                ctx,
                user.token,
                pngBytes(1, 10, 20),
                "w1.png",
            );
            const w2 = await uploadWallpaper(
                ctx,
                user.token,
                pngBytes(2, 10, 20),
                "w2.png",
            );
            await patchPreferences(ctx, user.token, {
                backgroundImage: w1.url,
                darkWallpaperMode: "custom",
                darkBackgroundImage: w2.url,
                wallpaperCompositions: {
                    [w1.url]: { focalX: 0.2, focalY: 0.8 },
                },
            });

            // 1. During deleteWallpaper, when w1.bin is renamed to .deleting,
            // w1 must already be removed from manifest.json (no lockless-read 404 window).
            let manifestContainedW1DuringStage = false;
            const actualFs = await vi.importActual<
                typeof import("node:fs/promises")
            >("node:fs/promises");
            fsStubs.rename = async (oldPath, newPath) => {
                if (
                    oldPath.endsWith(`${w1.id}.bin`) &&
                    newPath.endsWith(`${w1.id}.bin.deleting`)
                ) {
                    const manifest = JSON.parse(
                        await readFile(join(ctx.tempDir, "manifest.json"), "utf8"),
                    ) as Array<{ id: string }>;
                    manifestContainedW1DuringStage = manifest.some(
                        (r) => r.id === w1.id,
                    );
                }
                return await actualFs.rename(oldPath, newPath);
            };
            try {
                // Also simulate a concurrent darkBackgroundImage update before unlink fails.
                let injectedConcurrent = false;
                fsStubs.rm = async (path, options) => {
                    if (
                        !injectedConcurrent &&
                        path.endsWith(`${w1.id}.bin.deleting`)
                    ) {
                        injectedConcurrent = true;
                        await patchPreferences(ctx, user.token, {
                            darkBackgroundImage: null,
                            wallpaperCompositions: {
                                [w2.url]: { focalX: 0.9, focalY: 0.1 },
                            },
                        });
                        throw new Error("Simulated unlink failure");
                    }
                    return await actualFs.rm(
                        path,
                        options as Parameters<typeof actualFs.rm>[1],
                    );
                };
                try {
                    const res = await ctx.request(w1.url, {
                        method: "DELETE",
                        token: user.token,
                    });
                    assertEquals(res.status, 500);
                } finally {
                    fsStubs.rm = null;
                }
            } finally {
                fsStubs.rename = null;
            }

            assertEquals(manifestContainedW1DuringStage, false);

            // Delta rollback must restore w1's cleared fields WITHOUT clobbering concurrent w2/dark changes.
            const prefs = await getPreferences(ctx, user.token);
            assertEquals(prefs.backgroundImage, w1.url);
            assertEquals(prefs.darkBackgroundImage, null);
            assertEquals(prefs.wallpaperPresentations?.[w1.url]?.composition, {
                focalX: 0.2,
                focalY: 0.8,
            });
            assertEquals(prefs.wallpaperPresentations?.[w2.url]?.composition, {
                focalX: 0.9,
                focalY: 0.1,
            });
        },
        { maxUserWallpapers: 2, now: () => ++tick },
    );
});
