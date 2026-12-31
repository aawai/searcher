import { writeFile } from "node:fs/promises";
import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    TEST_ORIGIN,
    type TestAppContext,
    withTempDir,
    withTestApp,
} from "../../testing/helpers.ts";

function withBodyPolicyCtx<T>(
    fn: (
        ctx: TestAppContext & { cookie: string; userId: string },
    ) => Promise<T>,
): Promise<T> {
    return withTempDir("body_policy_test_", async (tempDir) => {
        await writeFile(
            `${tempDir}/index.html`,
            "<!doctype html><html><body>ok</body></html>",
            "utf8",
        );
        return await withTestApp(
            async (ctx) => {
                const { cookie, user } = await ctx.seedUser("tester", {
                    displayName: "Tester",
                });
                return await fn({ ...ctx, cookie, userId: user.id });
            },
            { appOptions: { frontendPath: tempDir } },
        );
    });
}

function makeStream(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
    return new ReadableStream({
        start(controller) {
            for (const chunk of chunks) controller.enqueue(chunk);
            controller.close();
        },
    });
}

async function assert413(res: Response, message: string) {
    assertEquals(res.status, 413);
    assertEquals(await res.json(), { code: 413, message, status: false });
}

test("Contract: POST /api/ai/chat/stream with body > 64 KiB (e.g. 100 KiB) is allowed", async () => {
    await withBodyPolicyCtx(async ({ request, cookie }) => {
        const payload = JSON.stringify({
            requestKey: "large-message",
            message: "A".repeat(100 * 1024),
            conversationId: "test-conv",
        });
        const res = await request(`${TEST_ORIGIN}/api/ai/chat/stream`, {
            method: "POST",
            cookie,
            headers: {
                "content-type": "application/json",
                "content-length": String(
                    new TextEncoder().encode(payload).length,
                ),
            },
            body: payload,
        });
        assertEquals(res.status, 404);
        assertEquals((await res.json()).message, "对话不存在");
    });
});

test("Image references require multipart and allow 8 MiB plus form overhead", async () => {
    await withBodyPolicyCtx(async ({ request, cookie, userId }) => {
        const url = TEST_ORIGIN + "/api/ai/images/references";
        const headers = { "X-Expected-User-Id": userId };
        const form = new FormData();
        form.set(
            "file",
            new File([new Uint8Array(8 * 1024 * 1024)], "large.png"),
        );
        form.set("payload", "{}");
        const res = await request(url, {
            method: "POST",
            cookie,
            headers,
            body: form,
        });
        assertEquals(res.status, 400);
        assertEquals(
            (await res.json()).message,
            "请确认图片描述、数量和对话范围",
        );
        const json = await request(url, {
            method: "POST",
            cookie,
            body: "{}",
            headers: { ...headers, "content-type": "application/json" },
        });
        assertEquals(json.status, 415);
        const oversized = await request(url, {
            method: "POST",
            cookie,
            body: new Uint8Array(1),
            headers: {
                ...headers,
                "content-type": "multipart/form-data; boundary=boundary",
                "content-length": String(8 * 1024 * 1024 + 65537),
            },
        });
        await assert413(oversized, "参考图片超过 8 MB 上限");
    });
});

test("Contract: Normal endpoint > 64 KiB rejected with 413 and unified message", async () => {
    await withBodyPolicyCtx(async ({ request, cookie }) => {
        const largePayload = JSON.stringify({
            theme: "dark",
            extra: "B".repeat(65 * 1024),
        });
        const res = await request(`${TEST_ORIGIN}/api/preferences`, {
            method: "POST",
            cookie,
            headers: {
                "content-type": "application/json",
                "content-length": String(
                    new TextEncoder().encode(largePayload).length,
                ),
            },
            body: largePayload,
        });
        await assert413(res, "请求内容超过 64 KB 上限");
    });
});

test("Contract: POST /api/ai/chat/stream exceeding 32 MiB rejected with 413 and AI message", async () => {
    await withBodyPolicyCtx(async ({ request, cookie }) => {
        const res = await request(`${TEST_ORIGIN}/api/ai/chat/stream`, {
            method: "POST",
            cookie,
            headers: {
                "content-type": "application/json",
                "content-length": String(32 * 1024 * 1024 + 1),
            },
            body: new Uint8Array(10),
        });
        await assert413(res, "对话内容及附件超过 32 MB 上限");
    });
});

test("Contract: Without Content-Length (streamed), normal endpoint > 64 KiB rejected with 413", async () => {
    await withBodyPolicyCtx(async ({ request, cookie }) => {
        const chunk = new Uint8Array(35 * 1024);
        const res = await request(`${TEST_ORIGIN}/api/preferences`, {
            method: "POST",
            cookie,
            headers: { "content-type": "application/json" },
            body: makeStream([chunk, chunk]),
        });
        await assert413(res, "请求内容超过 64 KB 上限");
    });
});

test("Contract: Wrong Origin rejected with 403", async () => {
    await withBodyPolicyCtx(async ({ request, cookie }) => {
        const res = await request(`${TEST_ORIGIN}/api/ai/chat/stream`, {
            method: "POST",
            origin: "http://attacker.example",
            cookie,
            body: { theme: "dark" },
        });
        assertEquals(res.status, 403);
        assertEquals(
            (await res.json()).message,
            "Origin 校验失败，禁止跨站请求",
        );
    });
});

test("Contract: AI chat still requires JSON Content-Type", async () => {
    await withBodyPolicyCtx(async ({ request, cookie }) => {
        const res = await request(`${TEST_ORIGIN}/api/ai/chat/stream`, {
            method: "POST",
            cookie,
            headers: { "content-type": "text/plain" },
            body: "theme=dark",
        });
        assertEquals(res.status, 415);
        assertEquals(
            (await res.json()).message,
            "不支持的 Content-Type，仅接受 application/json",
        );
    });
});

test("Contract: Wrong Content-Type on Upload endpoint rejected with 415", async () => {
    await withBodyPolicyCtx(async ({ request, cookie }) => {
        const res = await request(`${TEST_ORIGIN}/api/webapp-icons/upload`, {
            method: "POST",
            cookie,
            body: { icon: "invalid" },
        });
        assertEquals(res.status, 415);
        assertEquals(
            (await res.json()).message,
            "不支持的 Content-Type，仅接受 multipart/form-data",
        );
    });
});

test("Contract: WebApp Icons upload: > 2 MiB + 64 KiB rejected at bodyLimit level", async () => {
    await withBodyPolicyCtx(async ({ request, cookie }) => {
        const res = await request(`${TEST_ORIGIN}/api/webapp-icons/upload`, {
            method: "POST",
            cookie,
            headers: {
                "content-type": "multipart/form-data; boundary=----boundary",
                "content-length": String(2 * 1024 * 1024 + 64 * 1024 + 1),
            },
            body: new Uint8Array(10),
        });
        await assert413(res, "上传文件大小超过限制");
    });
});

test("Contract: WebApp Icons upload: within bodyLimit but icon file > 2 MiB rejected with business message", async () => {
    await withBodyPolicyCtx(async ({ request, cookie }) => {
        const form = new FormData();
        form.append(
            "icon",
            new File([new Uint8Array(2 * 1024 * 1024 + 10)], "icon.png", {
                type: "image/png",
            }),
        );
        const res = await request(`${TEST_ORIGIN}/api/webapp-icons/upload`, {
            method: "POST",
            cookie,
            body: form,
        });
        await assert413(res, "图标文件大小不能超过 2 MB");
    });
});

test("Contract: Wallpaper upload: > 50 MiB rejected at bodyLimit level", async () => {
    await withBodyPolicyCtx(async ({ request, cookie }) => {
        const res = await request(`${TEST_ORIGIN}/api/wallpaper`, {
            method: "POST",
            cookie,
            headers: {
                "content-type": "multipart/form-data; boundary=----boundary",
                "content-length": String(50 * 1024 * 1024 + 1),
            },
            body: new Uint8Array(10),
        });
        await assert413(res, "上传文件大小超过限制");
    });
});

test("Contract: Wallpaper upload: within 50 MiB but wallpaper file > 5 MiB rejected with business message", async () => {
    await withBodyPolicyCtx(async ({ request, cookie }) => {
        const form = new FormData();
        form.append(
            "image",
            new File([new Uint8Array(5 * 1024 * 1024 + 10)], "wallpaper.png", {
                type: "image/png",
            }),
        );
        const res = await request(`${TEST_ORIGIN}/api/wallpaper`, {
            method: "POST",
            cookie,
            body: form,
        });
        await assert413(res, "壁纸文件大小不能超过 5 MB");
    });
});

test("Contract: Admin backup upload: > 500 MiB plus multipart overhead rejected at bodyLimit level", async () => {
    await withBodyPolicyCtx(async ({ request, cookie }) => {
        const res = await request(`${TEST_ORIGIN}/api/admin/backup/validate`, {
            method: "POST",
            cookie,
            headers: {
                "content-type": "multipart/form-data; boundary=----boundary",
                "content-length": String(500 * 1024 * 1024 + 65537),
            },
            body: new Uint8Array(10),
        });
        await assert413(res, "备份文件超过 500 MB 上限");
    });
});

test("Contract: Without Content-Length (streamed), AI chat stream > 64 KiB is allowed", async () => {
    await withBodyPolicyCtx(async ({ request, cookie }) => {
        const enc = new TextEncoder();
        const chunk = enc.encode("A".repeat(50 * 1024));
        const res = await request(`${TEST_ORIGIN}/api/ai/chat/stream`, {
            method: "POST",
            cookie,
            headers: { "content-type": "application/json" },
            body: makeStream([
                enc.encode('{"message":"'),
                chunk,
                chunk,
                enc.encode(
                    '","conversationId":"test","requestKey":"streamed-message"}',
                ),
            ]),
        });
        assertEquals(res.status, 404);
        assertEquals((await res.json()).message, "对话不存在");
    });
});

test("Contract: streamed AI body above 32 MiB is rejected without Content-Length", async () => {
    await withBodyPolicyCtx(async ({ request, cookie }) => {
        const chunk = new Uint8Array(1024 * 1024);
        const res = await request(`${TEST_ORIGIN}/api/ai/chat/stream`, {
            method: "POST",
            cookie,
            headers: { "content-type": "application/json" },
            body: makeStream([
                ...Array.from({ length: 32 }, () => chunk),
                new Uint8Array(1),
            ]),
        });
        await assert413(res, "对话内容及附件超过 32 MB 上限");
    });
});

test("Contract: POST /api/account/avatar enforces 10 MiB + 64 KiB upload limit", async () => {
    await withBodyPolicyCtx(async ({ request, cookie }) => {
        const oversized = new Uint8Array(10 * 1024 * 1024 + 65 * 1024);
        const res = await request(`${TEST_ORIGIN}/api/account/avatar`, {
            method: "POST",
            cookie,
            headers: {
                "content-type": "multipart/form-data; boundary=----test",
                "content-length": String(oversized.length),
            },
            body: oversized,
        });
        await assert413(res, "头像图片超过 10 MB 上限");
    });
});
