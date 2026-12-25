import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { STATUS_CODE } from "@std/http/status";
import sharp from "sharp";
import { SystemSettingsStore } from "../system/settings-store.ts";
import { withTempDir, withTestApp } from "../../testing/helpers.ts";
import { WebAppIconService } from "./service.ts";

function makeIconForm(bytes: Uint8Array, name = "test.png"): FormData {
    const form = new FormData();
    form.append(
        "icon",
        new File([bytes as BlobPart], name, { type: "image/png" }),
    );
    return form;
}

test("WebAppIcons routes: upload, fetch, and serve", async () => {
    await withTempDir("searcher-icon-route-test-", (tempDir) =>
        withTestApp(
            async ({ request, ok, registerUser }) => {
                const { token } = await registerUser("icontester", {
                    displayName: "Icon Tester",
                    password: "Password123!",
                });

                assertEquals(
                    (await request("/api/webapp-icons/non-existent")).status,
                    STATUS_CODE.NotFound,
                );

                const imageBytes = new Uint8Array(
                    await sharp({
                        create: {
                            width: 180,
                            height: 180,
                            channels: 4,
                            background: "#dc1e28",
                        },
                    }).png().toBuffer(),
                );

                // Unauthenticated upload -> 401
                assertEquals(
                    (await request("/api/webapp-icons/upload", {
                        method: "POST",
                        body: makeIconForm(imageBytes),
                    })).status,
                    STATUS_CODE.Unauthorized,
                );

                // Authenticated upload -> 200
                const uploaded = await ok<{ id: string; url: string }>(
                    "/api/webapp-icons/upload",
                    { method: "POST", token, body: makeIconForm(imageBytes) },
                );
                assertEquals(typeof uploaded.id, "string");
                assertEquals(typeof uploaded.url, "string");

                // GET uploaded icon -> 200 WebP 160px with public Cache-Control
                const getRes = await request(uploaded.url);
                assertEquals(getRes.status, STATUS_CODE.OK);
                assertEquals(getRes.headers.get("content-type"), "image/webp");
                assertEquals(
                    getRes.headers.get("cache-control")?.includes("public"),
                    true,
                );
                const meta = await sharp(
                    new Uint8Array(await getRes.arrayBuffer()),
                ).metadata();
                assertEquals(meta.format, "webp");
                assertEquals(meta.width, 160);

                // Exact 2 MiB boundary succeeds; 2 MiB + 1 fails 413
                const boundaryBytes = new Uint8Array(2 * 1024 * 1024);
                boundaryBytes.set(imageBytes);
                assertEquals(
                    (await request("/api/webapp-icons/upload", {
                        method: "POST",
                        token,
                        body: makeIconForm(boundaryBytes, "boundary.png"),
                    })).status,
                    STATUS_CODE.OK,
                );
                assertEquals(
                    (await request("/api/webapp-icons/upload", {
                        method: "POST",
                        token,
                        body: makeIconForm(
                            new Uint8Array(2 * 1024 * 1024 + 1),
                            "large.png",
                        ),
                    })).status,
                    STATUS_CODE.ContentTooLarge,
                );

                // Cross-origin 403, wrong content-type 415, oversized JSON login 413
                assertEquals(
                    (await request("/api/webapp-icons/upload", {
                        method: "POST",
                        token,
                        origin: "https://untrusted.example",
                        body: makeIconForm(imageBytes),
                    })).status,
                    STATUS_CODE.Forbidden,
                );
                assertEquals(
                    (await request("/api/webapp-icons/upload", {
                        method: "POST",
                        token,
                        body: {},
                    })).status,
                    STATUS_CODE.UnsupportedMediaType,
                );
                assertEquals(
                    (await request("/api/auth/login", {
                        method: "POST",
                        body: { password: "a".repeat(64 * 1024) },
                    })).status,
                    STATUS_CODE.ContentTooLarge,
                );
            },
            {
                icons: new WebAppIconService(tempDir),
                settings: new SystemSettingsStore(":memory:"),
            },
        ));
});
