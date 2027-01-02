import { test, expect, vi } from "vitest";
import { getEventListeners } from "node:events";
import type { DatabaseStore } from "../../db/database.ts";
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

function withGallery(run: (gallery: {
    store: DatabaseStore;
    app: Hono<AppEnv>;
    service: AiService;
    aiBlobs: AiBlobStore;
    state: { current: typeof TEST_USER; firstPageOriginals: number };
}) => Promise<void>) {
    return withAiTestStore(async (store) => {
        const state = { current: TEST_USER, firstPageOriginals: 0 };
        const aiBlobs = new AiBlobStore(":memory:");
        const service = new AiService({
            store,
            aiBlobs,
            encryptionKey: TEST_KEY,
            fetchFn: createOpenAIMockFetch({ models: ["draw"] }),
        });
        const app = new Hono<AppEnv>();
        app.use("*", async (c, next) => {
            if (c.req.path.endsWith("/file") && c.req.query("view") !== "thumb")
                state.firstPageOriginals++;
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
                c.set("user", state.current);
                await next();
            },
        ]);
        await run({ store, app, service, aiBlobs, state });
    });
}

test("双槽占满时取消排队预览立即返回，不读取原图也不阻塞下一张", () =>
    withGallery(async ({ store, app, aiBlobs, service }) => {
        const owner = TEST_USER.id;
        const provider = await createTestProvider(service);
        const space = await new AiSpaceService(store).create(owner, { name: "queue" });
        await seedImageGallery(store, aiBlobs, owner, provider, space, 1);
        const url = "http://localhost/api/ai/images/image-0/file?view=";
        const gate = Promise.withResolvers<void>();
        const read = aiBlobs.readBytes.bind(aiBlobs);
        const reads = vi.spyOn(aiBlobs, "readBytes").mockImplementationOnce(async (ref) => {
            await gate.promise;
            return read(ref);
        });
        const locks = vi.spyOn(aiBlobs, "withLock");
        const first = app.request(url + "thumb");
        const second = app.request(url + "grid");
        const ctl = new AbortController();
        const request = new Request(url + "icon", { signal: ctl.signal });
        const queued = app.request(request);
        const following = app.request(url + "thumb");
        try {
            await vi.waitFor(() => {
                expect(locks).toHaveBeenCalledTimes(2);
                expect(getEventListeners(request.signal, "abort")).not.toHaveLength(0);
            });
            ctl.abort();
            expect((await queued).status).toBe(499);
            expect(locks).toHaveBeenCalledTimes(2);
        } finally {
            gate.resolve();
        }
        const results = await Promise.all([first, second, following]);
        expect(results.map((res) => res.status)).toEqual([200, 200, 200]);
        expect((await app.request(url + "thumb", { signal: ctl.signal })).status).toBe(499);
        expect(reads).toHaveBeenCalledTimes(3);
    }));

test("G3: 1000 image gallery only loads selected original and reclaims only unshared files", () =>
    withGallery(async ({ store, app, aiBlobs, service, state }) => {
        const owner = TEST_USER.id;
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
        const originalsAtFirstPage = state.firstPageOriginals;
        expect(originalsAtFirstPage).toBe(0);
        expect((await sharp(thumbs[0]).metadata()).width).toBe(360);
        const grid = await app.request(path + "/image-999/file?view=grid");
        expect(grid.headers.get("cache-control")).toBe("private, no-store");
        expect(await sharp(await grid.arrayBuffer()).metadata()).toMatchObject({
            width: 640, height: 427, format: "webp",
        });
        await store.nativeTransaction((db) => {
            db.prepare("UPDATE ai_images SET prompt=? WHERE id=?").run("Lake %", "image-999");
            db.prepare("UPDATE ai_conversations SET title=? WHERE id=?").run(
                "Lake Study", gallery.items[1].conversationId,
            );
        });
        const matches = await get<GalleryPage>("?q=lAkE");
        expect(matches.items.map((item) => item.imageId)).toEqual(["image-999", "image-998"]);
        expect(matches.bytes).toBe(original.length * 2);
        expect((await get<GalleryPage>("?q=%25")).total).toBe(1);
        expect((await get<GalleryPage>("?q=lake&to=1999&from=1998&spaceId=" + space.id)).total).toBe(1);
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
        state.current = ADMIN_USER;
        expect((await get<GalleryPage>("?q=lake")).total).toBe(0);
        expect((await app.request(path + selected + "/file?view=grid")).status).toBe(404);
        expect((await get<GalleryPage>("")).total).toBe(0);
        expect(
            (await app.request(path + selected + "/file?view=thumb")).status,
        ).toBe(404);
        state.current = TEST_USER;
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
        const [drawModel] = await service.refreshProviderModels(owner, provider.id, false);
        const editModel = await service.updateModel(
            owner,
            drawModel.id,
            { supportsImageGeneration: true, supportsImageEditing: true },
            false,
        );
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
                modelPk: editModel.id,
                configurationId: editModel.configurationId!,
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
        const payload = JSON.parse(String(form.get("payload")));
        form.set("payload", JSON.stringify({ ...payload, items: [] }));
        expect((await app.request(path + "/references", {
            method: "POST", headers: { "X-Expected-User-Id": owner }, body: form,
        })).status).toBe(400);
        expect(await storage()).toBe(reclaimed);
        form.set("payload", JSON.stringify({
            ...payload, count: 2, items: [{ size: "auto" }, { size: "9:16", prompt: "night" }],
        }));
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
        expect((await app.request(
            refPath.replace("view=thumb", "view=grid") + "&conversationId=" + reference.conversationId,
        )).status).toBe(404);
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
