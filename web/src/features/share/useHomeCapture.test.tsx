import { expect, test, vi } from "vitest";
import type { DocumentUpdatedEvent } from "@shared/documents.ts";
import { setLocal } from "../../lib/local.ts";
import { setupMockIndexedDB } from "../../lib/test-mock-idb.ts";
import {
    makeDocumentDto,
    okEnvelopeResponse,
    withMockFetch,
} from "../../testing/helpers.ts";
import { withMounted } from "../../testing/react.ts";
import { newCapture, pendingCaptures } from "./capture-operation.ts";

const user = { userId: "home-owner", isCurrent: () => true };

test("a dropped system share is offered only to its owner and recovers current content without a second creation", async () => {
    const original = globalThis.indexedDB;
    setupMockIndexedDB();
    const calls: string[] = [];
    let requestId = "";
    const fetcher = async (
        input: string | URL | Request,
        options?: RequestInit,
    ) => {
        const path = String(input);
        calls.push(path);
        if (options?.method === "POST") {
            requestId = JSON.parse(String(options.body)).requestId;
            throw new TypeError("lost");
        }
        if (path === `/api/document-operations/create/${requestId}`) {
            return okEnvelopeResponse({
                kind: "create",
                documentId: "shared",
                requestId,
                version: 1,
            });
        }
        return okEnvelopeResponse(
            makeDocumentDto({
                id: "shared",
                displayTitle: "新标题",
                version: 2,
            }),
        );
    };
    try {
        await withMockFetch(fetcher as typeof fetch, () =>
            withMounted(async (ctx) => {
                const { useHomeCapture } = await import("./useHomeCapture.tsx");
                const { EscapeLayerProvider } =
                    await import("../../components/ui/escape-layer-stack.tsx");
                function Home({ session }: { session: typeof user }) {
                    const capture = useHomeCapture(session, true, () => {});
                    return (
                        <>
                            <button
                                type="button"
                                onClick={() =>
                                    void capture.create({
                                        title: "剪藏",
                                        body: "https://example.com/\n\n> 原文",
                                    })
                                }
                            >
                                分享
                            </button>
                            {capture.controls}
                        </>
                    );
                }
                const renderHome = (session: typeof user) =>
                    ctx.render(
                        <EscapeLayerProvider>
                            <Home key={session.userId} session={session} />
                        </EscapeLayerProvider>,
                    );
                async function click(label: string) {
                    const button = Array.from(
                        ctx.document.querySelectorAll("button"),
                    ).find((item) => item.textContent?.includes(label));
                    expect(button).toBeDefined();
                    await ctx.actFlush(() => button!.click());
                    await ctx.actFlush(vi.dynamicImportSettled);
                }
                await renderHome(user);
                await click("分享");
                expect(requestId).toBeTruthy();
                expect(ctx.document.body.textContent).toContain("原文");
                await renderHome({ ...user, userId: "another" });
                expect(ctx.document.body.textContent).not.toContain("原文");
                expect(ctx.document.body.textContent).not.toContain(
                    "核对未同步",
                );
                await renderHome(user);
                await click("核对未同步");
                await click("核对并重试");
                expect(ctx.document.body.textContent).toContain("新标题");
                expect(calls).toEqual([
                    "/api/documents",
                    `/api/document-operations/create/${requestId}`,
                    "/api/documents/shared",
                ]);
                expect(await pendingCaptures(user.userId)).toEqual([]);
            }),
        );
    } finally {
        globalThis.indexedDB = original;
    }
});

test("choose another pending share, retain it through reselection, revoke a private target preview", async () => {
    const original = globalThis.indexedDB;
    setupMockIndexedDB();
    let update: (event: DocumentUpdatedEvent) => void = () => {};
    const session = {
        ...user,
        userId: "choose",
        documentEvents: {
            subscribeLock: () => () => {},
            subscribeAll: (listener: typeof update) => {
                update = listener;
                return () => {};
            },
        },
    };
    let isLocked = false;
    const fetcher = async (input: string | URL | Request) =>
        String(input).includes("document-operations")
            ? okEnvelopeResponse(null)
            : okEnvelopeResponse({
                  items: [
                      makeDocumentDto({
                          id: "preview",
                          snippet: "受限摘要",
                          isLocked,
                      }),
                  ],
              });
    try {
        await withMockFetch(fetcher as typeof fetch, () =>
            withMounted(async (ctx) => {
                const { useHomeCapture } = await import("./useHomeCapture.tsx");
                const { EscapeLayerProvider } =
                    await import("../../components/ui/escape-layer-stack.tsx");
                for (const body of ["第一条", "第二条"]) {
                    const item = newCapture(
                        session.userId,
                        { title: null, body },
                        "manual",
                    );
                    await setLocal("capture:choose:" + item.requestId, item);
                }
                function Home() {
                    return useHomeCapture(session, true, () => {}).controls;
                }
                async function click(label: string) {
                    const button = Array.from(
                        ctx.document.querySelectorAll("button"),
                    ).find((item) => item.textContent?.includes(label));
                    expect(button, label).toBeDefined();
                    await ctx.actFlush(() => button!.click());
                    await ctx.actFlush(vi.dynamicImportSettled);
                }
                await ctx.render(
                    <EscapeLayerProvider>
                        <Home />
                    </EscapeLayerProvider>,
                );
                await click("核对未同步");
                await click("第二条");
                expect(ctx.document.body.textContent).not.toContain("第一条");
                await click("核对后重选");
                await click("追加到文档");
                expect(ctx.document.body.textContent).toContain("受限摘要");
                isLocked = true;
                await ctx.actFlush(() => update({ documentId: "preview", version: 2, updatedAt: 123 }));
                expect(ctx.document.body.textContent).not.toContain("受限摘要");
                await click("取消");
                expect(
                    (await pendingCaptures("choose"))
                        .map((item) => item.note.body)
                        .sort(),
                ).toEqual(["第一条", "第二条"]);
                await click("核对未同步");
                await click("第一条");
                expect(ctx.document.body.textContent).toContain("第一条");
            }),
        );
    } finally {
        globalThis.indexedDB = original;
    }
});

test("a document update revokes an open undo comparison and invalidates late reads", async () => {
    let update: (event: DocumentUpdatedEvent) => void = () => {};
    const session = {
        ...user,
        documentEvents: {
            subscribeLock: () => () => {},
            subscribeAll: (listener: typeof update) => {
                update = listener;
                return () => {};
            },
        },
    };
    const pending = {
        ...newCapture(user.userId, { title: null, body: "追加" }, "manual", {
            id: "undo",
            version: 2,
            notebookId: null,
            path: "根目录 / 示例",
            offset: 2,
            separator: "",
            position: { notebookId: null, positionRevision: 1, path: [] },
        }),
        undo: { offset: 2, inserted: "追加" },
    };
    let invalidate = false;
    await withMockFetch(
        (async (input) => {
            if (String(input).includes("document-operations"))
                return okEnvelopeResponse(null);
            if (invalidate) update({ documentId: "undo", version: 2, updatedAt: 123 });
            return okEnvelopeResponse(
                makeDocumentDto({
                    id: "undo",
                    body: "前文追加后文",
                    version: 3,
                }),
            );
        }) as typeof fetch,
        () =>
            withMounted(async (ctx) => {
                const { CaptureDialog } = await import("./CaptureDialog.tsx");
                const { EscapeLayerProvider } =
                    await import("../../components/ui/escape-layer-stack.tsx");
                await ctx.render(
                    <EscapeLayerProvider>
                        <CaptureDialog
                            session={session}
                            source="manual"
                            pending={pending}
                            note={pending.note}
                            onClose={() => {}}
                            onOpenDocument={() => {}}
                        />
                    </EscapeLayerProvider>,
                );
                const compare = () =>
                    ctx.actFlush(() =>
                        ctx.document
                            .querySelector<HTMLButtonElement>(
                                '[data-capture-action="reconcile"]',
                            )!
                            .click(),
                    );
                await compare();
                expect(ctx.document.body.textContent).toContain("前文追加后文");
                await ctx.actFlush(() => update({ documentId: "undo", version: 2, updatedAt: 123 }));
                expect(ctx.document.body.textContent).not.toContain("前文");
                invalidate = true;
                await compare();
                expect(ctx.document.body.textContent).not.toContain("后文");
            }),
    );
});

test("undo comparison confirms the new location and revocation clears the successful derived title", async () => {
    const original = globalThis.indexedDB;
    setupMockIndexedDB();
    let update: (event: DocumentUpdatedEvent) => void = () => {};
    const session = {
        ...user,
        documentEvents: {
            subscribeLock: () => () => {},
            subscribeAll: (listener: typeof update) => {
                update = listener;
                return () => {};
            },
        },
    };
    const pending = {
        ...newCapture(user.userId, { title: null, body: "追加" }, "manual", {
            id: "moved", version: 2, notebookId: null, path: "根目录 / 旧摘要",
            offset: 2, separator: "",
            position: { notebookId: null, positionRevision: 1, path: [] },
        }),
        undo: { offset: 2, inserted: "追加" },
    };
    const patches: unknown[] = [];
    try {
        await setLocal("capture:home-owner:" + pending.requestId, pending);
        await withMockFetch(
            (async (input, options) => {
                if (String(input).includes("document-operations")) return okEnvelopeResponse(null);
                if (String(input).includes("document-notebooks")) return okEnvelopeResponse([
                    { id: "folder", name: "新目录", parentId: null, hierarchyRevision: 5 },
                ]);
                if (options?.method === "PATCH") patches.push(JSON.parse(String(options.body)));
                return okEnvelopeResponse(makeDocumentDto({
                    id: "moved", notebookId: "folder", positionRevision: 4,
                    title: null, displayTitle: "敏感首段", body: "原文追加", version: 3,
                }));
            }) as typeof fetch,
            () => withMounted(async (ctx) => {
                const { CaptureDialog } = await import("./CaptureDialog.tsx");
                const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
                await ctx.render(
                    <EscapeLayerProvider>
                        <CaptureDialog session={session} source="manual" pending={pending}
                            note={pending.note} onClose={() => {}} onOpenDocument={() => {}} />
                    </EscapeLayerProvider>,
                );
                const revoke = () => ctx.actFlush(() => update({ documentId: "moved", version: 4, updatedAt: 123 }));
                const click = (action: string) => ctx.actFlush(() =>
                    ctx.document.querySelector<HTMLButtonElement>('[data-capture-action="' + action + '"]')!.click(),
                );
                expect(ctx.document.body.textContent).toContain("敏感首段");
                await revoke();
                expect(ctx.document.body.textContent).not.toContain("敏感首段");
                await click("reconcile");
                expect(ctx.document.body.textContent).toContain("根目录 / 新目录 / 敏感首段");
                await click("confirm-undo");
                expect(patches).toMatchObject([{ body: "原文", version: 3, position: {
                    notebookId: "folder", positionRevision: 4,
                    path: [{ id: "folder", hierarchyRevision: 5 }],
                } }]);
                expect(ctx.document.body.textContent).toContain("已撤销此次追加");
                expect(ctx.document.body.textContent).toContain("敏感首段");
                await revoke();
                expect(ctx.document.body.textContent).not.toContain("敏感首段");
            }),
        );
    } finally {
        globalThis.indexedDB = original;
    }
});
