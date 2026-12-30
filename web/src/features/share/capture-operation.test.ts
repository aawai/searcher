import { afterAll, beforeAll, expect, test, vi } from "vitest";
import {
    DOCUMENT_BODY_MAX_LENGTH,
    type DocumentDto,
} from "@shared/documents.ts";
import { setupMockIndexedDB } from "../../lib/test-mock-idb.ts";
import { deleteLocal, getLocal, setLocal } from "../../lib/local.ts";
import {
    jsonResponse,
    makeDocumentDto,
    okEnvelopeResponse,
    withMockFetch,
} from "../../testing/helpers.ts";
import {
    enterDocumentReadOnly,
    exitDocumentReadOnly,
} from "../documents/document-readonly.ts";
import { markDraft } from "../documents/local-drafts.ts";
import {
    appendSeparator,
    createCapturePathResolver,
    completedCapture,
    forgetCapture,
    newCapture,
    pendingCaptures,
    replaceCapture,
    runCapture,
    undoBody,
    type CaptureSession,
} from "./capture-operation.ts";
import { sharedNote } from "./share-capture.ts";

const original = globalThis.indexedDB;
let abort: () => void;
beforeAll(() => {
    abort = setupMockIndexedDB().abortNextMockIndexedDBPut;
});
afterAll(() => {
    globalThis.indexedDB = original;
});
const session = (userId: string): CaptureSession => ({
    userId,
    isCurrent: () => true,
});
const doc = makeDocumentDto({
    id: "a",
    displayTitle: "预算",
    body: "原文  \n",
    version: 7,
    positionRevision: 2,
});
function target(base: DocumentDto = doc) {
    return {
        id: base.id,
        version: base.version,
        notebookId: null,
        path: "根目录 / 预算",
        position: { positionRevision: 2, notebookId: null, path: [] },
        offset: base.body.length,
        separator: appendSeparator(base.body),
    };
}
const note = { title: null, body: "正文" };

for (const source of ["manual", "ai"] as const) {
    test(`${source}: lost creation response survives restart and concurrent recovery without overwriting newer text`, async () => {
        const user = session(source);
        const item = newCapture(source, note, source);
        const requests: string[] = [];
        const fetcher = vi.fn(
            async (input: string | URL | Request, options?: RequestInit) => {
                requests.push(String(input));
                if (options?.method === "POST") {
                    expect(JSON.parse(String(options.body))).toMatchObject({
                        requestId: item.requestId,
                        source,
                        body: "正文",
                    });
                    throw new TypeError("response lost");
                }
                if (
                    String(input) ===
                    `/api/document-operations/create/${item.requestId}`
                ) {
                    return okEnvelopeResponse({
                        kind: "create",
                        documentId: "a",
                        requestId: item.requestId,
                        version: 1,
                    });
                }
                return okEnvelopeResponse(doc);
            },
        );
        await withMockFetch(fetcher as typeof fetch, async () => {
            await expect(runCapture(user, item)).rejects.toThrow();
            expect(await pendingCaptures("other")).toEqual([]);
            const [saved] = await pendingCaptures(source);
            const both = await Promise.all([
                runCapture(user, saved, true),
                runCapture(user, saved, true),
            ]);
            expect(
                both.map(({ doc, version }) => [doc.id, doc.body, version]),
            ).toEqual([
                ["a", doc.body, 1],
                ["a", doc.body, 1],
            ]);
            expect(
                requests.filter((url) => url === "/api/documents"),
            ).toHaveLength(1);
            await forgetCapture(saved);
            expect(await pendingCaptures(source)).toEqual([]);
            expect(newCapture(source, note, source).requestId).not.toBe(
                saved.requestId,
            );
        });
    });
}

test("clipboard quotes retain order and URL, replay only after null, undo removes exactly this insertion", async () => {
    let current = doc;
    const user = session("clip");
    const writes: { requestId: string; body: string; version: number }[] = [];
    const fetcher = async (
        url: string | URL | Request,
        options?: RequestInit,
    ) => {
        if (String(url).includes("document-operations"))
            return okEnvelopeResponse(null);
        if (options?.method === "PATCH") {
            const patch = JSON.parse(String(options.body));
            writes.push(patch);
            if (writes.length === 1) throw new TypeError("offline");
            current = {
                ...current,
                body: patch.body,
                version: current.version + 1,
            };
        }
        return okEnvelopeResponse(current);
    };
    await withMockFetch(fetcher as typeof fetch, async () => {
        const clip = (quote: string) =>
            newCapture(
                "clip",
                sharedNote(
                    new URLSearchParams({
                        mode: "append",
                        url: "https://example.org/",
                        quote,
                    }),
                )!,
                "manual",
                target(current),
            );
        const first = clip("甲");
        await expect(runCapture(user, first)).rejects.toThrow();
        const [saved] = await pendingCaptures("clip");
        expect(JSON.stringify(saved)).not.toContain("原文");
        await runCapture(user, saved, true);
        expect(writes[0]).toEqual(writes[1]);
        const afterFirst = current.body;
        const second = clip("乙");
        const result = await runCapture(user, second);
        expect(current.body).toBe(
            "原文  \n\n---\n\nhttps://example.org/\n\n> 甲\n\n---\n\nhttps://example.org/\n\n> 乙",
        );
        const undo = completedCapture(second, result.doc, result.version).undo!;
        current = {
            ...current,
            version: current.version + 1,
            body: current.body + "\n尾注",
        };
        await expect(runCapture(user, undo)).rejects.toThrow("已被修改");
        expect(writes).toHaveLength(3);
        expect(undoBody(current.body, undo.undo!)).toBe(afterFirst + "\n尾注");
        expect(() =>
            undoBody(current.body.replace("乙", "丙"), undo.undo!),
        ).toThrow("已变化");
    });
});

test("quota, owner change, active unsaved edits, read-only and disk draft prevent writes", async () => {
    const user = session("guard");
    const request = newCapture("guard", note, "manual", target());
    const calls: string[] = [];
    await withMockFetch(
        (async (input, init) => {
            calls.push(init?.method ?? "GET");
            return okEnvelopeResponse(doc);
        }) as typeof fetch,
        async () => {
            abort();
            await expect(runCapture(user, request)).rejects.toThrow(
                "存储不可用",
            );
            await expect(runCapture(session("other"), request)).rejects.toThrow(
                "原账户",
            );
            markDraft(user, "guard", "a", true);
            try {
                await expect(runCapture(user, request)).rejects.toThrow(
                    "本机修改",
                );
            } finally {
                markDraft(user, "guard", "a", false);
            }
            const sending = runCapture(user, request);
            await enterDocumentReadOnly("guard", "a", async () => true);
            exitDocumentReadOnly("guard", "a");
            await expect(sending).rejects.toThrow("只读");
            expect(calls).toEqual([]);
            await setLocal("text:document:draft:guard:a", { body: "未同步" });
            await expect(runCapture(user, request)).rejects.toThrow("本机草稿");
            await deleteLocal("text:document:draft:guard:a");
            const large = newCapture(
                "guard",
                { ...note, body: "a".repeat(DOCUMENT_BODY_MAX_LENGTH) },
                "manual",
                target(),
            );
            await expect(runCapture(user, large)).rejects.toThrow("正文超过");
            expect(calls).toEqual(["GET", "GET"]);
        },
    );
});

test("session expiry during preview blocks PATCH; late creation response cannot complete under a different account", async () => {
    let valid = true;
    const account = { userId: "expired", isCurrent: () => valid };
    const sent: string[] = [];
    await withMockFetch(
        (async (_input, options) => {
            sent.push(options?.method ?? "GET");
            valid = false;
            return okEnvelopeResponse(doc);
        }) as typeof fetch,
        async () => {
            const append = newCapture("expired", note, "manual", target());
            await expect(runCapture(account, append)).rejects.toThrow("原账户");
            valid = true;
            const create = newCapture("expired", note, "manual");
            await expect(runCapture(account, create)).rejects.toThrow("原账户");
            expect(sent).toEqual(["GET", "POST"]);
            expect(
                (await pendingCaptures("expired")).map(
                    (item) => item.requestId,
                ),
            ).toEqual(
                expect.arrayContaining([append.requestId, create.requestId]),
            );
        },
    );
});

test("exact serialized Markdown boundary accepts the separator and keeps every original character", async () => {
    const prefix = doc.body + appendSeparator(doc.body);
    const addition = "a".repeat(DOCUMENT_BODY_MAX_LENGTH - prefix.length);
    const request = newCapture(
        "boundary",
        { ...note, body: addition },
        "manual",
        target(),
    );
    let body = "";
    await withMockFetch(
        (async (_input, options) => {
            if (options?.method === "PATCH")
                body = JSON.parse(String(options.body)).body;
            return okEnvelopeResponse(doc);
        }) as typeof fetch,
        async () => {
            await runCapture(session("boundary"), request);
            expect(body).toBe(prefix + addition);
        },
    );
});

test("unknown receipt, deleted or private target and moved folder never trigger fallback writes", async () => {
    const user = session("denied");
    const item = newCapture("denied", note, "manual", target());
    for (const status of [404, 423, 503]) {
        const fetcher = vi.fn(async () =>
            jsonResponse({ status: false, message: "unavailable" }, status),
        );
        await withMockFetch(fetcher as typeof fetch, async () => {
            await expect(runCapture(user, item, true)).rejects.toThrow();
            expect(fetcher).toHaveBeenCalledTimes(1);
        });
    }
    for (const state of [
        { isLocked: true, locked: false },
        { positionRevision: 3 },
        { notebookId: "other" },
    ]) {
        const fetcher = vi.fn(async () =>
            okEnvelopeResponse({ ...doc, ...state }),
        );
        await withMockFetch(fetcher as typeof fetch, async () => {
            await expect(runCapture(user, item)).rejects.toThrow();
            expect(fetcher).toHaveBeenCalledTimes(1);
        });
    }
    const folders = ["甲", "乙"].map((name) => ({
        id: name,
        name,
        parentId: null,
        sortOrder: 0,
        hierarchyRevision: 1,
        createdAt: 1,
        updatedAt: 1,
    }));
    const path = createCapturePathResolver(folders);
    expect(folders.map(({ id }) => path({ ...doc, notebookId: id })))
        .toEqual(["根目录 / 甲 / 预算", "根目录 / 乙 / 预算"]);
    const nested = createCapturePathResolver([
        folders[0], { ...folders[1], parentId: "甲" },
    ]);
    expect(nested({ ...doc, notebookId: "乙" })).toBe("根目录 / 甲 / 乙 / 预算");
    expect(() => nested({ ...doc, notebookId: "missing" })).toThrow("文件夹已变化");
    const cycle = createCapturePathResolver([{ ...folders[0], parentId: "甲" }]);
    expect(() => cycle({ ...doc, notebookId: "甲" })).toThrow("文件夹已变化");
});

test("undo omits derived titles and checks folder revisions instead of display text", async () => {
    const body = "~~~\ncode\n~~~";
    const base = { ...doc, title: null, displayTitle: "无标题文档", body };
    const item = newCapture("derived", note, "manual", {
        ...target(base),
        path: "根目录 / 无标题文档",
    });
    const current = {
        ...base,
        displayTitle: note.body,
        version: 8,
        body: body + appendSeparator(body) + note.body,
    };
    const undo = completedCapture(item, current, 8).undo!;
    expect(undo.target?.path).toBeUndefined();
    const patches: string[] = [];
    await withMockFetch(
        (async (_, options) => {
            if (options?.method === "PATCH")
                patches.push(JSON.parse(String(options.body)).body);
            return okEnvelopeResponse(current);
        }) as typeof fetch,
        async () => {
            await runCapture(session("derived"), undo);
            const moved = newCapture("derived", note, "manual", {
                ...target(current),
                notebookId: "folder",
                path: "根目录 / 甲 / 正文",
                position: {
                    notebookId: "folder",
                    positionRevision: 2,
                    path: [{ id: "folder", hierarchyRevision: 1 }],
                },
            });
            await withMockFetch(
                (async (input, options) => {
                    if (options?.method === "PATCH")
                        patches.push(JSON.parse(String(options.body)).body);
                    return okEnvelopeResponse(
                        String(input).includes("notebooks")
                            ? [
                                  {
                                      id: "folder",
                                      parentId: null,
                                      name: "甲",
                                      hierarchyRevision: 2,
                                  },
                              ]
                            : { ...current, notebookId: "folder" },
                    );
                }) as typeof fetch,
                async () => {
                    await expect(
                        runCapture(session("derived"), moved),
                    ).rejects.toThrow("移动");
                },
            );
            expect(patches).toEqual([body]);
        },
    );
});

test("a concurrent send blocks handoff, rejected writes can be replaced once, stale windows cannot replay", async () => {
    const user = session("handoff");
    const first = newCapture("handoff", note, "manual");
    const next = newCapture("handoff", note, "manual", target());
    let posts = 0;
    await withMockFetch(
        (async (_, options) => {
            if (options?.method !== "POST") return okEnvelopeResponse(null);
            posts++;
            await expect(replaceCapture(user, first, next)).rejects.toThrow(
                "待核实",
            );
            return jsonResponse({ status: false, message: "too big" }, 413);
        }) as typeof fetch,
        async () => {
            await expect(runCapture(user, first)).rejects.toThrow("too big");
            await replaceCapture(user, first, next);
            await expect(runCapture(user, first, true)).rejects.toThrow(
                "其他窗口",
            );
            expect(await pendingCaptures("handoff")).toEqual([next]);
            expect(posts).toBe(1);
        },
    );
});

test("unknown PATCH requires an obsolete version and a subsequent empty receipt before handoff", async () => {
    const user = session("lost-patch");
    const first = newCapture("lost-patch", note, "manual", {
        ...target(), path: "根目录 / 敏感首段",
    });
    const next = newCapture("lost-patch", note, "manual");
    const key = "capture:lost-patch:" + first.requestId;
    let version = doc.version;
    let committed = true;
    const calls: string[] = [];
    await withMockFetch(
        (async (input, options) => {
            if (options?.method === "PATCH") throw new TypeError("offline");
            if (String(input).includes("document-operations")) {
                calls.push("receipt");
                return okEnvelopeResponse(committed ? {
                    kind: "update", documentId: doc.id, version, requestId: first.requestId,
                } : null);
            }
            calls.push("version");
            return okEnvelopeResponse({ ...doc, version });
        }) as typeof fetch,
        async () => {
            await expect(runCapture(user, first)).rejects.toThrow();
            const stored = await getLocal<typeof first>(key);
            expect(JSON.stringify(stored)).not.toContain("敏感首段");
            await setLocal(key, { ...stored, target: { ...target(), path: "旧敏感标题" } });
            const [saved] = await pendingCaptures("lost-patch");
            expect(JSON.stringify(await getLocal(key))).not.toContain("旧敏感标题");
            await expect(replaceCapture(user, saved, next)).rejects.toThrow("待核实");
            version++;
            await expect(replaceCapture(user, saved, next)).rejects.toThrow("已保存");
            committed = false;
            calls.length = 0;
            await replaceCapture(user, saved, next);
            expect(calls).toEqual(["version", "receipt"]);
            expect(await pendingCaptures("lost-patch")).toEqual([next]);
        },
    );
});

test("a lost append can be saved elsewhere after locking without fetching private content", async () => {
    const user = session("private-handoff");
    const first = newCapture("private-handoff", note, "manual", target());
    const next = newCapture("private-handoff", note, "manual");
    const requests: string[] = [];
    let locked = false;
    let id = "different";
    let committed = true;
    await withMockFetch(
        (async (input, options) => {
            if (options?.method === "PATCH") {
                locked = true;
                throw new TypeError("offline");
            }
            if (!locked) return okEnvelopeResponse(doc);
            const path = String(input);
            requests.push(path);
            if (path === "/api/documents/a/revision")
                return okEnvelopeResponse({
                    id,
                    version: doc.version + 1,
                    positionRevision: doc.positionRevision,
                });
            if (path.includes("document-operations"))
                return okEnvelopeResponse(committed ? {
                    kind: "update",
                    documentId: doc.id,
                    version: doc.version + 1,
                    requestId: first.requestId,
                } : null);
            throw new Error("unexpected private content read");
        }) as typeof fetch,
        async () => {
            await expect(runCapture(user, first)).rejects.toThrow();
            const [saved] = await pendingCaptures("private-handoff");
            await expect(replaceCapture(user, saved, next)).rejects.toThrow("目标不一致");
            id = doc.id;
            await expect(replaceCapture(user, saved, next)).rejects.toThrow("已保存");
            committed = false;
            await replaceCapture(user, saved, next);
            expect(requests).toEqual([
                "/api/documents/a/revision",
                "/api/documents/a/revision",
                "/api/document-operations/update/" + first.requestId,
                "/api/documents/a/revision",
                "/api/document-operations/update/" + first.requestId,
            ]);
            expect(await pendingCaptures("private-handoff")).toEqual([next]);
        },
    );
});
