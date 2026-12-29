import { expect, test } from "vitest";
import { TEST_USER, withAiTestStore } from "./test-helpers.ts";
import { AiTaskService } from "./task-service.ts";
import { indexKind, sourceIndexer } from "./source-index.ts";
import {
    freezeSources,
    readSourceBatch,
    stageSource,
    listSources,
    guardSources,
} from "./source-service.ts";

test("source index: cancel after checkpoint, keep old edition, resume once with intact ranges", () =>
    withAiTestStore(async (store) => {
        const user = TEST_USER.id;
        const jobs = new AiTaskService({ store });
        const executor = sourceIndexer(store, Date.now);
        const checkpoint = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        let pause = false;
        jobs.register(indexKind, {
            ...executor,
            execute: async (ctx) =>
                executor.execute({
                    ...ctx,
                    async checkpoint(progress) {
                        await ctx.checkpoint(progress);
                        if (pause) {
                            checkpoint.resolve();
                            await resume.promise;
                        }
                    },
                }),
        });
        const submit = async (payload: unknown) =>
            (
                await jobs.submit(user, {
                    kind: indexKind,
                    requestKey: crypto.randomUUID(),
                    payload,
                })
            ).taskId;
        try {
            const initial = await store.nativeTransaction((db) => {
                db.prepare(
                    `INSERT INTO ai_spaces(id,user_id,name,created_at,updated_at) VALUES('a',?,'规则',0,0)`,
                ).run(user);
                return stageSource(
                    db,
                    user,
                    "a",
                    { kind: "text", title: "手册", text: "原有约定" },
                    1,
                );
            });
            expect((await jobs.wait(user, await submit(initial))).status).toBe(
                "succeeded",
            );
            const text = "每段约定\n".repeat(16000) + "最后一项";
            const { scope, next } = await store.nativeTransaction((db) => {
                const current = listSources(db, user, "a").items[0].current!;
                const scope = freezeSources(db, user, "a", [current]);
                const next = stageSource(
                    db,
                    user,
                    "a",
                    { kind: "text", title: "手册", text, replace: current },
                    2,
                );
                return { scope, next };
            });
            pause = true;
            const active = await submit(next);
            await checkpoint.promise;
            await jobs.cancel(user, active);
            pause = false;
            resume.resolve();
            expect((await jobs.wait(user, active)).status).toBe("cancelled");
            await store.nativeTransaction((db) => {
                expect(
                    readSourceBatch(db, scope, initial.versionId)[0].text,
                ).toBe("原有约定");
                expect(() => freezeSources(db, user, "a", [next])).toThrow();
                expect(
                    listSources(db, user, "a").items[0].pending?.status,
                ).toBe("cancelled");
            });
            expect((await jobs.wait(user, await submit(next))).status).toBe(
                "succeeded",
            );
            await store.nativeTransaction((db) => {
                expect(() => guardSources(db, scope)).toThrow();
                const current = listSources(db, user, "a").items[0].current!;
                const updated = freezeSources(db, user, "a", [current]);
                const content = readSourceBatch(
                    db,
                    updated,
                    current.versionId,
                    0,
                    current.chunks,
                );
                expect(content.map((c) => c.text).join("")).toBe(text);
                expect(content.at(-1)?.end).toBe(text.length);
            });
        } finally {
            resume.resolve();
            await jobs.shutdown();
        }
    }));
