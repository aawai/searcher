import { test, expect } from "vitest";
import { Hono } from "hono";
import { Routes } from "@internal/hono/routes.ts";
import { responseMiddleware } from "@internal/hono/middleware/response.ts";
import type { AppEnv, AppDeps } from "../../serve/env.ts";
import { AiBlobStore } from "../../internal/storage/binary-asset-store.ts";
import type { GalleryPage } from "../../shared/ai/image-studio.ts";
import { AiService } from "./service.ts";
import { registerImageStudioRoutes } from "./image-studio.route.ts";
import { seedImageGallery } from "../../testing/ai-gallery.ts";
import { usageReport } from "./usage-ledger.ts";
import { AiSpaceService } from "./space-service.ts";
import {
    TEST_USER,
    TEST_KEY,
    ADMIN_USER,
    createOpenAIMockFetch,
    createTestProvider,
    withAiTestStore,
} from "./test-helpers.ts";
import sharp from "sharp";

test("G3: 1000 image gallery only loads selected original and reclaims only unshared files", () =>
    withAiTestStore(async (store) => {
        const owner = TEST_USER.id;
        let current = TEST_USER;
        const aiBlobs = new AiBlobStore(":memory:");
        const service = new AiService({
            store,
            aiBlobs,
            encryptionKey: TEST_KEY,
            fetchFn: createOpenAIMockFetch({ models: ["draw"] }),
        });
        const app = new Hono<AppEnv>();
        let firstPageOriginals = 0;
        app.use("*", async (c, next) => {
            if (c.req.path.endsWith("/file") && c.req.query("view") !== "thumb")
                firstPageOriginals++;
            await next();
        });
        app.use("*", responseMiddleware);
        const routes = new Routes<AppEnv>();
        registerImageStudioRoutes(
            routes,
            {
                store,
                aiBlobs,
                auth: {} as AppDeps["auth"],
                origin: "http://localhost:8000",
            },
            service,
        );
        routes.mount(app, [
            async (c, next) => {
                c.set("user", current);
                await next();
            },
        ]);
        const provider = await createTestProvider(service);
        const space = await new AiSpaceService(store).create(owner, {
            name: "examples",
        });
        const original = await seedImageGallery(
            store,
            aiBlobs,
            owner,
            provider,
            space,
            1000,
        );
        const storage = () =>
            store.nativeTransaction(
                (db) => usageReport(db, owner).storageBytes,
            );
        const before = await storage();
        const path = "/api/ai/images";
        const get = async <T>(url: string, body?: unknown): Promise<T> => {
            const response = await app.request(
                path + url,
                body
                    ? {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify(body),
                      }
                    : {},
            );
            const result = await response.json();
            expect(response.status, JSON.stringify(result).slice(0, 150)).toBe(
                200,
            );
            return result.data;
        };
        const start = performance.now();
        const gallery = await get<GalleryPage>("");
        const firstPageMs = performance.now() - start;
        expect(gallery.total).toBe(1000);
        expect(gallery.items).toHaveLength(24);
        expect(gallery.bytes).toBe(before);
        expect(JSON.stringify(gallery)).not.toContain("base64");
        const thumbs = await Promise.all(
            gallery.items.slice(0, 6).map(async (i) => {
                const res = await app.request(
                    path + "/" + i.imageId + "/file?view=thumb",
                );
                expect(res.headers.get("content-type")).toBe("image/webp");
                return res.arrayBuffer();
            }),
        );
        const firstSixMs = performance.now() - start;
        const originalsAtFirstPage = firstPageOriginals;
        expect(originalsAtFirstPage).toBe(0);
        expect((await sharp(thumbs[0]).metadata()).width).toBe(360);
        const cursor = await get<GalleryPage>("?cursor=" + gallery.next);
        expect(cursor.items[0].imageId).toBe("image-975");
        expect(
            (
                await get<GalleryPage>(
                    "?from=1996&model=draw&conversation=album&spaceId=" +
                        space.id,
                )
            ).total,
        ).toBe(2);
        const selected = "/image-999";
        const t = performance.now();
        expect(await get(selected + "/versions")).toHaveLength(2);
        const downloaded = await app.request(
            path + selected + "/file?view=download",
        );
        expect(new Uint8Array(await downloaded.arrayBuffer())).toEqual(
            original,
        );
        const switchMs = performance.now() - t;
        current = ADMIN_USER;
        expect((await get<GalleryPage>("")).total).toBe(0);
        expect(
            (await app.request(path + selected + "/file?view=thumb")).status,
        ).toBe(404);
        current = TEST_USER;
        await get(selected + "/source", {
            confirmed: true,
            spaceId: space.id,
            title: "sample",
        });
        const saved = await storage();
        expect(saved).toBe(before);
        await get(selected + "/remove", {
            confirmed: true,
            children: 0,
            copies: 1,
        });
        expect(await storage()).toBe(before);
        await get("/image-998/remove", {
            confirmed: true,
            children: 0,
            copies: 0,
        });
        const reclaimed = await storage();
        expect(reclaimed).toBe(before - original.length);
        const form = new FormData();
        form.append(
            "file",
            new File([original], "local.png", { type: "image/png" }),
        );
        form.append(
            "payload",
            JSON.stringify({
                prompt: "edit",
                count: 1,
                edit: true,
                sourceId: "upload",
                size: "1024x1024",
                modelPk: "draw",
                configurationId: "v",
                conversationId: null,
                historyEnabled: false,
                spaceId: null,
                expectedBranchRevision: 0,
                expectedActiveLeafMessageId: null,
                expectedRevision: 0,
            }),
        );
        const rejected = await app.request(path + "/references", {
            method: "POST",
            headers: { "X-Expected-User-Id": owner },
            body: form,
        });
        expect(rejected.status).toBe(400);
        expect(await storage()).toBe(reclaimed);
        form.append("confirmed", "true");
        const upload = await app.request(path + "/references", {
            method: "POST",
            headers: { "X-Expected-User-Id": owner },
            body: form,
        });
        expect(upload.status).toBe(200);
        const { data: reference } = await upload.json();
        const refPath =
            path +
            "/" +
            encodeURIComponent(reference.sourceId) +
            "/file?view=thumb&reference=true";
        expect((await app.request(refPath)).status).toBe(404);
        expect(
            (
                await app.request(
                    refPath + "&conversationId=" + reference.conversationId,
                )
            ).status,
        ).toBe(200);
        expect(
            await get("/references?conversationId=" + reference.conversationId),
        ).toContainEqual(expect.objectContaining({ id: reference.sourceId }));
        await service.purgeTemporaryConversation(
            owner,
            reference.conversationId,
        );
        expect(
            (
                await app.request(
                    refPath + "&conversationId=" + reference.conversationId,
                )
            ).status,
        ).toBe(404);
        console.info(
            "G3 gallery",
            JSON.stringify({
                firstPageMs,
                firstSixMs,
                switchMs,
                thumbRequests: thumbs.length,
                thumbBytes: thumbs.reduce((n, b) => n + b.byteLength, 0),
                firstPageOriginals: originalsAtFirstPage,
                selectedOriginalBytes: original.length,
                before,
                saved,
                reclaimed,
            }),
        );
    }));
