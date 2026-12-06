import { assert, assertEquals, assertNotEquals } from "@std/assert";
import sharp from "sharp";
import {
    SVG_SAMPLE,
    type TestAppContext,
    withTempDir,
    withTestApp,
} from "../../testing/helpers.ts";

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
        await Deno.writeTextFile(
            `${tempDir}/index.html`,
            "<!doctype html><html><body>ok</body></html>",
        );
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

Deno.test("Avatar: upload preserves original, crops selected region to 256x256 WebP, recrops, and removes", async () => {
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

Deno.test("Avatar: EXIF orientation is normalized and cross-user/invalid requests are rejected", async () => {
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
