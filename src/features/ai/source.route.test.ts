import { expect, test } from "vitest";
import { Hono } from "hono";
import { Routes } from "@internal/hono/routes.ts";
import { responseMiddleware } from "@internal/hono/middleware/response.ts";
import type { AppEnv, AppDeps } from "../../serve/env.ts";
import { AiBlobStore } from "../../internal/storage/binary-asset-store.ts";
import { AiService } from "./service.ts";
import { registerSourceRoutes } from "./source.route.ts";
import { readLimits, updateLimits } from "./usage-ledger.ts";
import {
    availableVersions, freezeSources, guardSources, readSourceChunk,
    savedSource, sourceHistory, listSources,
} from "./source-read.ts";
import {
    ADMIN_USER,
    TEST_KEY,
    TEST_USER,
    withAiTestStore,
} from "./test-helpers.ts";

test("source HTTP: multipart upload commits before indexing; exporting and downloading require a live owner link", () =>
    withAiTestStore(async (store) => {
        const service = new AiService({
            store,
            encryptionKey: TEST_KEY,
            aiBlobs: new AiBlobStore(":memory:"),
        });
        const routes = new Routes<AppEnv>();
        const app = new Hono<AppEnv>();
        app.use("*", responseMiddleware);
        let user = TEST_USER;
        registerSourceRoutes(
            routes,
            { store, origin: "http://localhost", auth: {} as AppDeps["auth"] },
            service,
        );
        routes.mount(app, [
            async (c, next) => {
                c.set("user", user);
                await next();
            },
        ]);
        await store.nativeTransaction((db) =>
            db
                .prepare(
                    `INSERT INTO ai_spaces(id,user_id,name,created_at,updated_at) VALUES('A',?,'行程',1,1)`,
                )
                .run(user.id),
        );
        const path = "/api/ai/spaces/A/sources";
        const text = "原件\n末尾唯一条款";
        const form = new FormData();
        form.set("file", new File([text], "合同.md"));
        form.set(
            "input",
            JSON.stringify({ title: "合同.md", text, kind: "file" }),
        );
        try {
            const response = await app.request(path + "/upload", {
                method: "POST",
                body: form,
            });
            const result = await response.json();
            expect(result).toMatchObject({ status: true });
            const { sourceId, versionId, taskId } = result.data;
            expect((await service.tasks.wait(user.id, taskId)).status).toBe(
                "succeeded",
            );
            const download =
                path + "/" + sourceId + "/" + versionId + "/download";
            const detail = "/api/ai/sources/" + sourceId + "/" + versionId;
            expect(await (await app.request(download)).text()).toBe(text);
            const exported = await (await app.request(path + "/export")).json();
            expect(exported[0].chunks[0].text).toBe(text);
            const version = exported[0].version;
            const size = Buffer.byteLength(text) * 2;
            expect(version.size).toBe(Buffer.byteLength(text));
            const list = await (await app.request(path)).json();
            expect(list.data).toMatchObject({ used: size, storage: { used: size } });
            const scope = await store.nativeTransaction((db) =>
                freezeSources(db, user.id, "A", [version]),
            );
            await service.aiBlobs.remove(`fs:${version.assetId}.bin`);
            await store.nativeTransaction((db) => {
                expect(availableVersions(db, user.id)).toEqual([]);
                expect(listSources(db, user.id, "A").items[0].current).toMatchObject({
                    available: false, assetId: null, gaps: [expect.stringContaining("原件缺失")],
                });
                expect(sourceHistory(db, user.id, sourceId)[0].available).toBe(false);
                expect(() => freezeSources(db, user.id, "A", [version])).toThrow("原件缺失");
                expect(() => savedSource(db, user.id, "A", {
                    type: "source", id: sourceId, versionId, policy: "snapshot",
                    revision: version.revision,
                })).toThrow("原件缺失");
                expect(() => guardSources(db, scope)).toThrow("原件缺失");
                expect(() => readSourceChunk(db, scope, exported[0].chunks[0].chunkId)).toThrow("原件缺失");
            });
            expect((await app.request(detail)).status).toBe(404);
            expect((await app.request(download)).status).toBe(404);
            expect(await (await app.request(path + "/export")).json()).toEqual([]);
            await service.aiBlobs.write(version.assetId, Buffer.from(text));
            await store.nativeTransaction((db) => {
                expect(freezeSources(db, user.id, "A", [version]).versions[0].available).toBe(true);
                const key = "user:" + user.id;
                const { limits, revision } = readLimits(db, key);
                updateLimits(db, key, { ...limits, maxStorageBytes: size + 5 }, revision);
            });
            const extra = new FormData();
            extra.set("file", new File(["甲"], "extra.txt"));
            extra.set("input", JSON.stringify({ title: "extra.txt", kind: "file", text: "甲" }));
            expect((await app.request(path + "/upload", { method: "POST", body: extra })).status).toBe(409);
            const after = await (await app.request(path)).json();
            expect(after.data).toMatchObject({ used: size, storage: { used: size } });
            expect(after.data.items.map((item: { id: string }) => item.id)).toEqual([sourceId]);
            await store.nativeTransaction((db) => {
                db.prepare("UPDATE ai_source_versions SET extractor='legacy-file' WHERE id=?").run(versionId);
                expect(() => guardSources(db, scope)).toThrow("未经核验");
                expect(availableVersions(db, user.id)).toEqual([]);
                db.prepare("UPDATE ai_source_versions SET extractor='verified-file-v1' WHERE id=?").run(versionId);
            });
            user = ADMIN_USER;
            for (const target of [download, detail, path + "/export"])
                expect((await app.request(target)).status).toBe(404);
            user = TEST_USER;
            for (const body of [
                { revision: version.revision },
                { revision: version.revision, pendingId: null, extra: true },
            ]) {
                const invalid = await app.request(path + "/" + sourceId, {
                    method: "DELETE",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(body),
                });
                expect(invalid.status).toBe(400);
            }
            expect(
                (
                    await app.request(path + "/" + sourceId, {
                        method: "DELETE",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                            revision: exported[0].version.revision,
                            pendingId: null,
                        }),
                    })
                ).status,
            ).toBe(200);
            expect((await app.request(download)).status).toBe(404);
            expect((await app.request(detail)).status).toBe(404);
            expect(await (await app.request(path + "/export")).json()).toEqual(
                [],
            );
        } finally {
            await service.tasks.shutdown();
        }
    }));
