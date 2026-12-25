import { readFile, writeFile } from "node:fs/promises";
import { test } from "vitest";
import {
    assert,
    assertEquals,
    assertNotEquals,
    assertRejects,
} from "@std/assert";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { join } from "node:path";
import type { UserDto } from "@shared/contracts.ts";
import { createApp } from "../../app.ts";
import { type DatabaseStore, openDatabase } from "../../db/database.ts";
import { migrateDatabase } from "../../db/migrate.ts";
import { userAvatars, users } from "../../db/schema.ts";
import { AuthService } from "../auth/service.ts";
import { SystemSettingsStore } from "../system/settings-store.ts";
import {
    AvatarAssetStore,
    computeSha256Hex,
} from "../../internal/storage/binary-asset-store.ts";
import {
    cookieHeader,
    expectOk,
    extractCookie,
    SVG_SAMPLE,
    TEST_ORIGIN,
    TEST_PASSWORD,
    type TestAppContext,
    type TestRequestOptions,
    withTempDir,
    withTestApp,
} from "../../testing/helpers.ts";
import { AvatarService } from "./service.ts";

interface AvatarMeta {
    avatarId: string;
    originalWidth: number;
    originalHeight: number;
    displaySize: number;
}

interface AvatarUploadData {
    avatar: AvatarMeta;
    avatarUrl: string;
}

function withAvatarApp<T>(fn: (ctx: TestAppContext) => Promise<T>): Promise<T> {
    return withTempDir("avatar_test_", async (tempDir) => {
        await writeFile(`${tempDir}/index.html`, "<!doctype html><html><body>ok</body></html>", "utf8");
        return await withTestApp(fn, { appOptions: { frontendPath: tempDir } });
    });
}

function makeAvatarForm(
    bytes: Uint8Array,
    filename: string,
    type: string,
    crop?: Record<string, string>,
): FormData {
    const form = new FormData();
    form.append("avatar", new File([bytes as BlobPart], filename, { type }));
    if (crop) {
        for (const [k, v] of Object.entries(crop)) form.append(k, v);
    }
    return form;
}

/** Creates a 400x200 PNG with left half solid red and right half solid blue. */
async function makeTwoTonePng(): Promise<Uint8Array> {
    const width = 400;
    const height = 200;
    const raw = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const idx = (y * width + x) * 4;
            const left = x < 200;
            raw[idx] = left ? 240 : 20;
            raw[idx + 1] = left ? 20 : 40;
            raw[idx + 2] = left ? 20 : 240;
            raw[idx + 3] = 255;
        }
    }
    return new Uint8Array(
        await sharp(raw, { raw: { width, height, channels: 4 } }).png()
            .toBuffer(),
    );
}

async function sampleCenterPixel(bytes: Uint8Array) {
    const sample = await sharp(bytes).raw().toBuffer({
        resolveWithObject: true,
    });
    const idx = (128 * 256 + 128) * sample.info.channels;
    return {
        width: sample.info.width,
        height: sample.info.height,
        r: sample.data[idx],
        b: sample.data[idx + 2],
    };
}

test("Avatar: upload preserves original, crops selected region to 256x256 WebP, recrops, and removes", async () => {
    await withAvatarApp(async (ctx) => {
        const { token } = await ctx.registerUser("avataruser1");
        const pngBytes = await makeTwoTonePng();

        // 1. Upload cropping the left half (red)
        const uploaded = await ctx.ok<AvatarUploadData>("/api/account/avatar", {
            method: "POST",
            token,
            body: makeAvatarForm(pngBytes, "two-tone.png", "image/png", {
                cropX: "0",
                cropY: "0",
                cropSize: "1",
            }),
        });
        const firstId = uploaded.avatar.avatarId;
        assertEquals(uploaded.avatar.originalWidth, 400);
        assertEquals(uploaded.avatar.originalHeight, 200);
        assertEquals(uploaded.avatar.displaySize, 256);
        assertEquals(uploaded.avatarUrl, `/api/avatars/${firstId}`);

        // 2. Verify original bytes are preserved intact
        const origRes = await ctx.request(`/api/avatars/${firstId}/original`, {
            token,
        });
        assertEquals(origRes.status, 200);
        assertEquals(origRes.headers.get("content-type"), "image/png");
        assertEquals(new Uint8Array(await origRes.arrayBuffer()), pngBytes);

        // 3. Verify display image is 256x256 WebP and predominantly red
        const dispRes = await ctx.request(`/api/avatars/${firstId}`, { token });
        assertEquals(dispRes.status, 200);
        assertEquals(dispRes.headers.get("content-type"), "image/webp");
        const firstCenter = await sampleCenterPixel(
            new Uint8Array(await dispRes.arrayBuffer()),
        );
        assertEquals(firstCenter.width, 256);
        assertEquals(firstCenter.height, 256);
        assert(firstCenter.r > 180);
        assert(firstCenter.b < 80);

        // 4. Verify /api/auth/me, /api/auth/session, and PATCH /api/account keep avatarUrl
        for (const path of ["/api/auth/me", "/api/auth/session"]) {
            const { user } = await ctx.ok<{ user: { avatarUrl: string } }>(
                path,
                { token },
            );
            assertEquals(user.avatarUrl, `/api/avatars/${firstId}`);
        }
        const patched = await ctx.ok<{ user: { avatarUrl: string } }>(
            "/api/account",
            { method: "PATCH", token, body: { displayName: "Updated Name" } },
        );
        assertEquals(patched.user.avatarUrl, `/api/avatars/${firstId}`);

        // 5. Recrop to the right half (blue) using stored original
        const recrop = await ctx.ok<AvatarUploadData>(
            "/api/account/avatar/crop",
            { method: "PATCH", token, body: { x: 0.5, y: 0, size: 1 } },
        );
        const secondId = recrop.avatar.avatarId;
        assertNotEquals(secondId, firstId);

        const dispRes2 = await ctx.request(`/api/avatars/${secondId}`, {
            token,
        });
        assertEquals(dispRes2.status, 200);
        const secondCenter = await sampleCenterPixel(
            new Uint8Array(await dispRes2.arrayBuffer()),
        );
        assert(secondCenter.r < 80);
        assert(secondCenter.b > 180);

        // 6. Delete avatar
        const del = await ctx.ok<{ avatarUrl: string | null }>(
            "/api/account/avatar",
            { method: "DELETE", token },
        );
        assertEquals(del.avatarUrl, null);
        assertEquals(
            (await ctx.request(`/api/avatars/${secondId}`, { token })).status,
            404,
        );
    });
});

test("Avatar: EXIF orientation is normalized and cross-user/invalid requests are rejected", async () => {
    await withAvatarApp(async (ctx) => {
        const userA = await ctx.registerUser("avatar_owner");
        const userB = await ctx.registerUser("avatar_other");

        // 200x100 JPEG with EXIF Orientation 6 (90° CW -> oriented 100x200)
        const jpegWithExif = new Uint8Array(
            await sharp({
                create: {
                    width: 200,
                    height: 100,
                    channels: 3,
                    background: { r: 40, g: 180, b: 90 },
                },
            }).withMetadata({ orientation: 6 }).jpeg().toBuffer(),
        );

        const { avatar } = await ctx.ok<AvatarUploadData>(
            "/api/account/avatar",
            {
                method: "POST",
                token: userA.token,
                body: makeAvatarForm(
                    jpegWithExif,
                    "portrait.jpg",
                    "image/jpeg",
                ),
            },
        );
        assertEquals(avatar.originalWidth, 100);
        assertEquals(avatar.originalHeight, 200);

        // Auth & cross-user isolation checks
        assertEquals(
            (await ctx.request(`/api/avatars/${avatar.avatarId}`)).status,
            401,
        );
        assertEquals(
            (await ctx.request(`/api/avatars/${avatar.avatarId}`, {
                token: userB.token,
            })).status,
            404,
        );
        assertEquals(
            (await ctx.request(`/api/avatars/${avatar.avatarId}/original`, {
                token: userB.token,
            })).status,
            404,
        );

        // Reject SVG upload
        assertEquals(
            (await ctx.request("/api/account/avatar", {
                method: "POST",
                token: userA.token,
                body: makeAvatarForm(SVG_SAMPLE, "bad.svg", "image/svg+xml"),
            })).status,
            400,
        );
    });
});

async function withDiskAvatarApp<T>(
    prefix: string,
    fn: (ctx: {
        store: DatabaseStore;
        avatarDir: string;
        avatarAssets: AvatarAssetStore;
        request: (path: string, opts?: TestRequestOptions) => Promise<Response>;
        ok: <R>(path: string, opts?: TestRequestOptions) => Promise<R>;
        registerUser: (
            username: string,
        ) => Promise<{ user: UserDto; token: string }>;
    }) => Promise<T>,
): Promise<T> {
    return await withTempDir(prefix, async (tempDir) => {
        const dbPath = join(tempDir, "test.sqlite");
        const avatarDir = join(tempDir, "avatars");
        await writeFile(join(tempDir, "index.html"), "<!doctype html><html><body>ok</body></html>", "utf8");
        const avatarAssets = new AvatarAssetStore(avatarDir);
        const store = openDatabase(dbPath);
        await migrateDatabase(store);
        const auth = new AuthService({ store, origin: TEST_ORIGIN });
        const app = createApp(
            {
                store,
                auth,
                origin: TEST_ORIGIN,
                avatarAssets,
                settings: new SystemSettingsStore(":memory:"),
            },
            { frontendPath: tempDir },
        );
        const request = async (
            path: string,
            opts: TestRequestOptions = {},
        ): Promise<Response> => {
            const headers: Record<string, string> = {};
            if (opts.origin !== null) {
                headers.origin = opts.origin ?? TEST_ORIGIN;
            }
            if (opts.cookie) {
                headers.cookie = opts.cookie;
            } else if (opts.token) {
                headers.cookie = cookieHeader(opts.token);
            }
            let body: BodyInit | undefined;
            if (opts.body !== undefined) {
                if (opts.body instanceof FormData) {
                    body = opts.body;
                } else {
                    headers["content-type"] = "application/json";
                    body = JSON.stringify(opts.body);
                }
            }
            if (opts.headers) Object.assign(headers, opts.headers);
            return await app.request(path, {
                method: opts.method ?? "GET",
                headers,
                body,
            });
        };
        const ok = async <R>(path: string, opts?: TestRequestOptions) =>
            await expectOk<R>(await request(path, opts));
        const registerUser = async (username: string) => {
            const res = await request("/api/auth/register", {
                method: "POST",
                body: {
                    username,
                    displayName: `${username} Display`,
                    password: TEST_PASSWORD,
                },
            });
            const data = await expectOk<{ user: UserDto }>(res);
            const token = extractCookie(res);
            assert(token, "Missing session cookie after register");
            return { user: data.user, token };
        };
        try {
            return await fn({
                store,
                avatarDir,
                avatarAssets,
                request,
                ok,
                registerUser,
            });
        } finally {
            await store.close();
        }
    });
}

test("Avatar: disk offload stores raw bytes with null inline columns, supports 304 without disk read, cleans up files, and rolls back on DB failure", async () => {
    await withDiskAvatarApp("avatar_disk_", async (ctx) => {
        const { store, avatarDir, avatarAssets } = ctx;
        let diskReads = 0;
        const origReadBytes = avatarAssets.readBytes.bind(avatarAssets);
        avatarAssets.readBytes = async (ref: string) => {
            diskReads++;
            return await origReadBytes(ref);
        };

        const userA = await ctx.registerUser("disk_avatar_a");
        const userB = await ctx.registerUser("disk_avatar_b");
        const pngBytes = await makeTwoTonePng();
        const expectedOrigSha = await computeSha256Hex(pngBytes);

        // 1. Upload writes raw files to disk and leaves DB inline columns null.
        const uploaded = await ctx.ok<AvatarUploadData>(
            "/api/account/avatar",
            {
                method: "POST",
                token: userA.token,
                body: makeAvatarForm(pngBytes, "disk.png", "image/png", {
                    cropX: "0",
                    cropY: "0",
                    cropSize: "1",
                }),
            },
        );
        const firstId = uploaded.avatar.avatarId;
        const [row1] = await store.read((db) =>
            db.select().from(userAvatars).where(
                eq(userAvatars.avatarId, firstId),
            ).limit(1).all()
        );
        assertEquals(row1.originalData, null);
        assertEquals(row1.displayData, null);
        assertEquals(row1.originalStorageRef, `fs:${firstId}-orig.bin`);
        assertEquals(row1.displayStorageRef, `fs:${firstId}-disp.bin`);
        assertEquals(row1.originalSha256, expectedOrigSha);
        assert(row1.displaySha256 && row1.displaySha256.length > 0);
        assertEquals(
            new Uint8Array(
                await readFile(join(avatarDir, `${firstId}-orig.bin`)).then((b) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength)),
            ),
            pngBytes,
        );
        assertEquals(
            (await avatarAssets.listFiles()).sort(),
            [`${firstId}-disp.bin`, `${firstId}-orig.bin`],
        );

        // 2. Display & original return strong SHA-256 ETag and 304 skips disk read.
        diskReads = 0;
        const disp200 = await ctx.request(`/api/avatars/${firstId}`, {
            token: userA.token,
        });
        assertEquals(disp200.status, 200);
        const dispEtag = disp200.headers.get("etag");
        assertEquals(dispEtag, `"${row1.displaySha256}"`);
        assertEquals(diskReads, 1);
        await disp200.arrayBuffer();

        diskReads = 0;
        const disp304 = await ctx.request(`/api/avatars/${firstId}`, {
            token: userA.token,
            headers: { "if-none-match": dispEtag! },
        });
        assertEquals(disp304.status, 304);
        assertEquals(disp304.headers.get("etag"), dispEtag);
        assertEquals((await disp304.arrayBuffer()).byteLength, 0);
        assertEquals(diskReads, 0);

        const orig304 = await ctx.request(`/api/avatars/${firstId}/original`, {
            token: userA.token,
            headers: { "if-none-match": `"${expectedOrigSha}"` },
        });
        assertEquals(orig304.status, 304);
        assertEquals((await orig304.arrayBuffer()).byteLength, 0);
        assertEquals(diskReads, 0);

        // Auth/ownership still enforced with If-None-Match.
        assertEquals(
            (await ctx.request(`/api/avatars/${firstId}`, {
                headers: { "if-none-match": dispEtag! },
            })).status,
            401,
        );
        assertEquals(
            (await ctx.request(`/api/avatars/${firstId}`, {
                token: userB.token,
                headers: { "if-none-match": dispEtag! },
            })).status,
            404,
        );
        assertEquals(
            (await ctx.request(`/api/avatars/${firstId}/original`, {
                token: userB.token,
                headers: { "if-none-match": `"${expectedOrigSha}"` },
            })).status,
            404,
        );

        // 3. Recrop reuses original file and removes old display file.
        const recropped = await ctx.ok<AvatarUploadData>(
            "/api/account/avatar/crop",
            {
                method: "PATCH",
                token: userA.token,
                body: { x: 0.5, y: 0, size: 1 },
            },
        );
        const secondId = recropped.avatar.avatarId;
        assertEquals(
            (await avatarAssets.listFiles()).sort(),
            [`${firstId}-orig.bin`, `${secondId}-disp.bin`].sort(),
        );

        // 4. Remove deletes DB row and both disk files.
        await ctx.ok("/api/account/avatar", {
            method: "DELETE",
            token: userA.token,
        });
        assertEquals(await avatarAssets.listFiles(), []);

        // 5. DB failure during upload rolls back newly written disk files.
        await store.nativeTransaction((native) => {
            native.exec(`
                CREATE TRIGGER fail_avatar_insert
                BEFORE INSERT ON user_avatars
                BEGIN
                    SELECT RAISE(ABORT, 'simulated avatar failure');
                END;
            `);
        });
        const svc = new AvatarService(store, () => Date.now(), avatarAssets);
        await assertRejects(
            () => svc.upload(userA.user.id, pngBytes),
            Error,
        );
        assertEquals(await avatarAssets.listFiles(), []);
    });
});

test("Avatar: legacy inline BLOB fallback serves 200/304 and migrates to disk on recrop", async () => {
    await withDiskAvatarApp("avatar_legacy_", async (ctx) => {
        const { store, avatarAssets } = ctx;
        const pngBytes = await makeTwoTonePng();
        const dispBytes = new Uint8Array(
            await sharp(pngBytes).resize(256, 256).webp().toBuffer(),
        );
        const legacyId = crypto.randomUUID();

        const user = await ctx.registerUser("legacy_avatar_user");
        const [userRow] = await store.read((db) =>
            db.select({ id: users.id }).from(users).where(
                eq(users.username, "legacy_avatar_user"),
            ).limit(1).all()
        );
        await store.nativeTransaction((native) => {
            native.prepare(`
                INSERT INTO user_avatars (
                    user_id, avatar_id,
                    original_mime_type, original_byte_size, original_width, original_height,
                    original_storage_ref, original_sha256, original_data,
                    display_mime_type, display_byte_size, display_size,
                    display_storage_ref, display_sha256, display_data,
                    crop_x, crop_y, crop_size, updated_at
                ) VALUES (?, ?, 'image/png', ?, 400, 200, NULL, NULL, ?, 'image/webp', ?, 256, NULL, NULL, ?, 0, 0, 1, ?)
            `).run(
                userRow.id,
                legacyId,
                pngBytes.byteLength,
                pngBytes,
                dispBytes.byteLength,
                dispBytes,
                Date.now(),
            );
        });

        // Legacy row serves 200 and 304 using avatarId as fallback ETag.
        const res200 = await ctx.request(`/api/avatars/${legacyId}`, {
            token: user.token,
        });
        assertEquals(res200.status, 200);
        assertEquals(res200.headers.get("etag"), `"${legacyId}"`);
        assertEquals(new Uint8Array(await res200.arrayBuffer()), dispBytes);

        const res304 = await ctx.request(`/api/avatars/${legacyId}`, {
            token: user.token,
            headers: { "if-none-match": `"${legacyId}"` },
        });
        assertEquals(res304.status, 304);
        assertEquals((await res304.arrayBuffer()).byteLength, 0);

        const orig200 = await ctx.request(`/api/avatars/${legacyId}/original`, {
            token: user.token,
        });
        assertEquals(orig200.status, 200);
        assertEquals(new Uint8Array(await orig200.arrayBuffer()), pngBytes);

        // Recrop migrates legacy original + new display to disk and nulls inline columns.
        const recropped = await ctx.ok<AvatarUploadData>(
            "/api/account/avatar/crop",
            {
                method: "PATCH",
                token: user.token,
                body: { x: 0.5, y: 0, size: 1 },
            },
        );
        const newId = recropped.avatar.avatarId;
        const [row] = await store.read((db) =>
            db.select().from(userAvatars).where(
                eq(userAvatars.userId, userRow.id),
            ).limit(1).all()
        );
        assertEquals(row.originalData, null);
        assertEquals(row.displayData, null);
        assertEquals(row.originalStorageRef, `fs:${newId}-orig.bin`);
        assertEquals(row.displayStorageRef, `fs:${newId}-disp.bin`);
        assertEquals(
            (await avatarAssets.listFiles()).sort(),
            [`${newId}-disp.bin`, `${newId}-orig.bin`],
        );
    });
});
