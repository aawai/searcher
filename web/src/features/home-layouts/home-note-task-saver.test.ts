import { test } from "vitest";
import { assertEquals } from "@std/assert";
import type { DocumentDto } from "@shared/documents.ts";
import { ApiError } from "../../lib/api.ts";
import {
    enterDocumentReadOnly,
    exitDocumentReadOnly,
} from "../documents/document-readonly.ts";
import { makeDocumentDto } from "../../testing/helpers.ts";
import {
    createHomeNoteTaskSaver,
    type HomeNoteTaskSaverDeps,
    TASK_SAVE_DEBOUNCE_MS,
} from "./home-note-task-saver.ts";

const paperFixture = (overrides: Partial<DocumentDto> = {}): DocumentDto =>
    makeDocumentDto({
        id: "p1",
        title: null,
        displayTitle: "笔记",
        snippet: "",
        isHomeFixed: true,
        createdAt: 0,
        updatedAt: 0,
        body: "",
        ...overrides,
    });

function createHarness(readBase: HomeNoteTaskSaverDeps["readBase"] = async (paper) => paper) {
    const saves: Array<{ version: number; body: string }> = [];
    const shown: Array<{ id: string; body: string }> = [];
    const rendered: DocumentDto[] = [];
    const conflicts: DocumentDto[] = [];
    const failures: unknown[] = [];
    const delays: number[] = [];
    const inFlight: Array<PromiseWithResolvers<DocumentDto>> = [];
    const timers: Array<{ run: () => void; cancelled: boolean }> = [];

    const deps: HomeNoteTaskSaverDeps = {
        currentUserId: () => "alice",
        readBase,
        save(document, body) {
            saves.push({ version: document.version, body });
            const deferred = Promise.withResolvers<DocumentDto>();
            inFlight.push(deferred);
            return deferred.promise;
        },
        render: (document) => rendered.push(document),
        show: (id, body) => shown.push({ id, body }),
        conflict: (latest) => conflicts.push(latest),
        failed: (error) => failures.push(error),
        schedule(run, delayMs) {
            delays.push(delayMs);
            const timer = { run, cancelled: false };
            timers.push(timer);
            return () => {
                timer.cancelled = true;
            };
        },
    };
    const saver = createHomeNoteTaskSaver(deps);
    return {
        saver,
        saves,
        shown,
        rendered,
        conflicts,
        failures,
        delays,
        inFlight,
        async runTimers() {
            for (const timer of timers.splice(0)) {
                if (!timer.cancelled) timer.run();
            }
            // Let readBase resolve before inspecting a pending save.
            await Promise.resolve();
        },
    };
}

test("编辑桥解绑后只将勾选重放到服务器正文，不提交带新版本号的旧稿", async () => {
    const draft = paperFixture({ id: "rebase", version: 8, body: "旧稿\n- [ ] a" });
    const server = { ...draft, body: "远端正文\n- [ ] a" };
    const h = createHarness(async () => server);
    h.saver.toggle(draft, 0, true);
    await h.runTimers();
    assertEquals(h.saves, [{ version: 8, body: "远端正文\n- [x] a" }]);

    h.inFlight[0].resolve({ ...server, version: 9, body: h.saves[0].body });
    await Promise.resolve();
    const renamed = { ...server, version: 9, body: "- [ ] b" };
    const other = createHarness(async () => renamed);
    other.saver.toggle(draft, 0, true);
    await other.runTimers();
    assertEquals(other.saves, []);
    assertEquals(other.conflicts, [renamed]);
});

test("延迟的 v2 保存成功不能吞掉新版 v3 上再次勾选同一待办", async () => {
    const first = paperFixture({ id: "late-patch", body: "- [ ] a" });
    const latest = { ...first, version: 3, body: "- [ ] a\n远端" };
    const h = createHarness();
    h.saver.toggle(first, 0, true);
    await h.runTimers();
    h.saver.toggle(latest, 0, true);
    h.inFlight[0].resolve({ ...first, version: 2, body: "- [x] a" });
    await Promise.resolve();
    await Promise.resolve();
    assertEquals(h.saves, [
        { version: 1, body: "- [x] a" },
        { version: 3, body: "- [x] a\n远端" },
    ]);
    const saved = { ...latest, version: 4, body: h.saves[1].body };
    h.inFlight[1].resolve(saved);
    await Promise.resolve();
    assertEquals(h.rendered, [saved]);
});

test("防抖期间新版追加待办，合并两次勾选；改名不挪用旧勾选", async () => {
    const first = paperFixture({ id: "append", body: "- [ ] a" });
    const next = { ...first, version: 2, body: "- [ ] a\n- [ ] b" };
    const h = createHarness();
    assertEquals(h.saver.toggle(first, 0, true), true);
    assertEquals(h.saver.toggle(next, 1, true), true);
    assertEquals(h.shown.at(-1)?.body, "- [x] a\n- [x] b");
    await h.runTimers();
    assertEquals(h.saves, [{ version: 2, body: "- [x] a\n- [x] b" }]);
    h.inFlight[0].resolve({ ...next, version: 3, body: h.saves[0].body });
    await Promise.resolve();

    const renamed = { ...next, body: "- [ ] other\n- [ ] b" };
    const conflict = createHarness(async () => renamed);
    conflict.saver.toggle(first, 0, true);
    assertEquals(conflict.saver.toggle(renamed, 1, true), false);
    await conflict.runTimers();
    assertEquals(conflict.saves, []);
    assertEquals(conflict.conflicts, [renamed]);
});

test("只读撤回排队勾选，退出后不补发，其他文档和新操作可写", async () => {
    const h = createHarness();
    const a = paperFixture({ body: "- [ ] a" });
    const b = paperFixture({ id: "p2", body: "- [ ] b" });
    h.saver.toggle(a, 0, true);
    await enterDocumentReadOnly("alice", a.id, async () => true);
    try {
        assertEquals(h.saver.toggle(a, 0, true), false);
        assertEquals(h.saver.toggle(b, 0, true), true);
    } finally {
        exitDocumentReadOnly("alice", a.id);
    }
    await h.runTimers();
    assertEquals(h.rendered, [a]);
    assertEquals(h.saves, [{ version: 1, body: "- [x] b" }]);
    h.saver.toggle(a, 0, true);
    await h.runTimers();
    assertEquals(h.saves[1], { version: 1, body: "- [x] a" });
});
const conflictError = (latest: DocumentDto) =>
    new ApiError(409, "version conflict", latest);

test("切入只读时返回 409 不重试，撤回未提交的勾选", async () => {
    const h = createHarness();
    const paper = paperFixture({ id: "conflict-guard", body: "- [ ] a" });
    h.saver.toggle(paper, 0, true);
    await h.runTimers();
    const entering = enterDocumentReadOnly("alice", paper.id, async () => true);
    const latest = { ...paper, version: 2 };
    h.inFlight[0].reject(conflictError(latest));
    await entering;
    exitDocumentReadOnly("alice", paper.id);
    await h.runTimers();
    assertEquals(h.saves, [{ version: 1, body: "- [x] a" }]);
    assertEquals(h.rendered, [latest]);
});

test("toggle debounces, coalesces, advances server version, and ignores non-task indices", async () => {
    const h = createHarness();
    const paper = paperFixture({ body: "- [ ] a\n- [ ] b\n" });

    assertEquals(
        h.saver.toggle(paperFixture({ body: "plain" }), 0, true),
        false,
    );
    assertEquals([h.shown, h.delays], [[], []]);

    assertEquals(h.saver.toggle(paper, 0, true), true);
    assertEquals(h.shown, [{ id: "p1", body: "- [x] a\n- [ ] b\n" }]);
    assertEquals(h.saves, []);
    assertEquals(h.delays, [TASK_SAVE_DEBOUNCE_MS]);

    await h.runTimers();
    assertEquals(h.saves, [{ version: 1, body: "- [x] a\n- [ ] b\n" }]);

    const saved = paperFixture({ body: "- [x] a\n- [ ] b\n", version: 2 });
    h.inFlight[0].resolve(saved);
    await Promise.resolve();
    assertEquals(h.rendered.at(-1), saved);

    h.saver.toggle(saved, 1, true);
    await h.runTimers();
    assertEquals(h.saves[1], { version: 2, body: "- [x] a\n- [x] b\n" });

    // Coalescing within the debounce window
    const c = createHarness();
    c.saver.toggle(paper, 0, true);
    c.saver.toggle(paper, 1, true);
    c.saver.toggle(paper, 0, false);
    await c.runTimers();
    assertEquals(c.saves, [{ version: 1, body: "- [ ] a\n- [x] b\n" }]);
});

test("409 conflict replays unchanged row once, rolls back changed row or double 409, and handles 500", async () => {
    const paper = paperFixture({ body: "- [ ] a\n- [ ] b\n" });

    // Unchanged target row: replay and retry once
    const replay = createHarness();
    replay.saver.toggle(paper, 0, true);
    await replay.runTimers();
    const latestOk = paperFixture({
        body: "- [ ] a\n- [ ] b\nnew line\n",
        version: 2,
    });
    replay.inFlight[0].reject(conflictError(latestOk));
    await Promise.resolve();
    assertEquals(replay.conflicts, []);
    assertEquals(replay.saves[1], {
        version: 2,
        body: "- [x] a\n- [ ] b\nnew line\n",
    });
    const saved = paperFixture({
        body: "- [x] a\n- [ ] b\nnew line\n",
        version: 3,
    });
    replay.inFlight[1].resolve(saved);
    await Promise.resolve();
    assertEquals(replay.rendered.at(-1), saved);

    // Changed target row: roll back and report conflict
    const changed = createHarness();
    changed.saver.toggle(paper, 1, true);
    await changed.runTimers();
    const renamed = paperFixture({
        body: "- [ ] a\n- [ ] renamed\n",
        version: 2,
    });
    changed.inFlight[0].reject(conflictError(renamed));
    await Promise.resolve();
    assertEquals(changed.saves.length, 1);
    assertEquals(changed.rendered.at(-1), renamed);
    assertEquals(changed.conflicts, [renamed]);

    // Second 409 after retry: stops without looping
    const double409 = createHarness();
    double409.saver.toggle(paper, 0, true);
    await double409.runTimers();
    double409.inFlight[0].reject(
        conflictError(paperFixture({ body: "- [ ] a\n- [ ] b\n", version: 2 })),
    );
    await Promise.resolve();
    const second = paperFixture({ body: "- [ ] a\n- [ ] b\n", version: 3 });
    double409.inFlight[1].reject(conflictError(second));
    await Promise.resolve();
    assertEquals(double409.saves.length, 2);
    assertEquals(double409.conflicts, [second]);
    assertEquals(double409.rendered.at(-1), second);

    // Non-conflict 500 rolls back to last server state
    const errH = createHarness();
    const single = paperFixture({ body: "- [ ] a\n" });
    errH.saver.toggle(single, 0, true);
    await errH.runTimers();
    const failure = new ApiError(500, "boom");
    errH.inFlight[0].reject(failure);
    await Promise.resolve();
    assertEquals(errH.rendered.at(-1), single);
    assertEquals(errH.failures, [failure]);
    assertEquals(errH.conflicts, []);
});

test("in-flight queueing, takePending handoff, and restorePending recovery", async () => {
    const h1 = createHarness();
    const pair = paperFixture({ body: "- [ ] a\n- [ ] b\n" });
    h1.saver.toggle(pair, 0, true);
    await h1.runTimers();
    h1.saver.toggle(pair, 1, true);
    await h1.runTimers();
    assertEquals(h1.saves.length, 1);
    h1.inFlight[0].resolve(
        paperFixture({ body: "- [x] a\n- [ ] b\n", version: 2 }),
    );
    await Promise.resolve();
    assertEquals(h1.saves[1], { version: 2, body: "- [x] a\n- [x] b\n" });

    // takePending cancels pending timer, awaits in-flight PATCH, and restores on demand
    const h = createHarness();
    const paper = paperFixture({ body: "- [ ] a\n- [ ] b\n- [ ] c\n" });
    h.saver.toggle(paper, 0, true);
    assertEquals(await h.saver.takePending("p1"), [
        { index: 0, text: "a", checked: true },
    ]);
    await h.runTimers();
    assertEquals(h.saves, []);

    h.saver.toggle(paper, 0, true);
    await h.runTimers();
    h.saver.toggle(paper, 1, true);
    const pendingPromise = h.saver.takePending("p1");
    h.saver.toggle(paper, 2, true);
    const saved = paperFixture({
        body: "- [x] a\n- [ ] b\n- [ ] c\n",
        version: 2,
    });
    h.inFlight[0].resolve(saved);
    const unsent = [
        { index: 1, text: "b", checked: true },
        { index: 2, text: "c", checked: true },
    ];
    assertEquals(await pendingPromise, unsent);
    assertEquals(h.saves.length, 1);
    assertEquals(h.rendered.at(-1), {
        ...saved,
        body: "- [x] a\n- [x] b\n- [x] c\n",
    });

    h.saver.restorePending("p1", unsent);
    await h.runTimers();
    assertEquals(h.saves.length, 2);
    assertEquals(h.saves[1], {
        version: 2,
        body: "- [x] a\n- [x] b\n- [x] c\n",
    });
});

test("restorePending during an in-flight PATCH preserves both tasks and respects chronological order on the same task", async () => {
    // Different tasks: t1 (a=true) restored while t2 (b=true) is in flight
    const diff = createHarness();
    const pair = paperFixture({ body: "- [ ] a\n- [ ] b\n" });
    diff.saver.toggle(pair, 0, true);
    const t1 = await diff.saver.takePending("p1");
    diff.saver.toggle(pair, 1, true);
    await diff.runTimers();
    assertEquals(diff.saves, [{ version: 1, body: "- [ ] a\n- [x] b\n" }]);

    diff.saver.restorePending("p1", t1);
    diff.inFlight[0].resolve(
        paperFixture({ body: "- [ ] a\n- [x] b\n", version: 2 }),
    );
    await Promise.resolve();
    assertEquals(diff.saves.length, 2);
    assertEquals(diff.saves[1], { version: 2, body: "- [x] a\n- [x] b\n" });
    diff.inFlight[1].resolve(
        paperFixture({ body: "- [x] a\n- [x] b\n", version: 3 }),
    );
    await Promise.resolve();
    assertEquals(diff.rendered.at(-1)?.body, "- [x] a\n- [x] b\n");

    // Same task: older t1 (a=true) restored while newer t2 (a=false) is in flight -> t2 wins, no redundant PATCH
    const same = createHarness();
    const single = paperFixture({ body: "- [ ] a\n" });
    same.saver.toggle(single, 0, true);
    const oldT1 = await same.saver.takePending("p1");
    same.saver.toggle(single, 0, false);
    await same.runTimers();
    assertEquals(same.saves, [{ version: 1, body: "- [ ] a\n" }]);

    same.saver.restorePending("p1", oldT1);
    same.inFlight[0].resolve(paperFixture({ body: "- [ ] a\n", version: 2 }));
    await Promise.resolve();
    assertEquals(same.saves.length, 1);
    assertEquals(same.rendered.at(-1)?.body, "- [ ] a\n");
});

test("concurrent takePending calls awaiting the same in-flight PATCH only hand off toggles once", async () => {
    const h = createHarness();
    const paper = paperFixture({ body: "- [ ] a\n- [ ] b\n" });
    h.saver.toggle(paper, 0, true);
    await h.runTimers();
    h.saver.toggle(paper, 1, true);

    const p1 = h.saver.takePending("p1");
    const p2 = h.saver.takePending("p1");
    h.inFlight[0].reject(new ApiError(500, "boom"));
    const [r1, r2] = await Promise.all([p1, p2]);
    assertEquals(r1, [
        { index: 0, text: "a", checked: true },
        { index: 1, text: "b", checked: true },
    ]);
    assertEquals(r2, []);
});
