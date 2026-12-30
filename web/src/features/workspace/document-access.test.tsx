import { afterEach, expect, test, vi } from "vitest";
import type * as AppState from "../../app/state.tsx";
import { TooltipProvider } from "../../components/ui/tooltip.tsx";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { sessionConfirmGate } from "../../lib/api.ts";
import { makeDocumentDto, okEnvelopeResponse } from "../../testing/helpers.ts";
import { withMounted } from "../../testing/react.ts";
import { setInputValue } from "../ask/test-helpers.ts";
import { createDocumentEventSubscriptions } from "../documents/document-event-subscriptions.ts";
import {
    enterDocumentReadOnly,
    exitDocumentReadOnly,
    READ_ONLY_MESSAGE,
} from "../documents/document-readonly.ts";
import { prepareTitleWrite } from "../documents/document-title-write.ts";
import { DocumentLockDialog } from "../documents/DocumentLockDialog.tsx";
import { clearCachedDocumentLockStatus } from "../documents/document-lock-api.ts";
import {
    PERSONAL_DEBOUNCE_MS,
    usePersonalSearch,
} from "../omnibox/usePersonalSearch.ts";
import { useDocumentActions } from "./DocumentLibraryActions.tsx";
import { useSidebarSearch } from "./DocumentSearchScope.tsx";
import { DocumentsSidebar } from "./DocumentsSidebar.tsx";

vi.mock("../../app/state.tsx", async (load) => ({
    ...(await load<typeof AppState>()),
    useAppState: () => ({ authSession }),
}));
const listeners = new Map<string, EventListener>();
const authSession = {
    userId: "reader",
    isCurrent: () => true,
    documentEvents: createDocumentEventSubscriptions(() => ({
        addEventListener: (type, listener) => listeners.set(type, listener),
        close: () => listeners.clear(),
    })),
};
const item = makeDocumentDto({ displayTitle: "旧摘录", snippet: "旧摘录" });
function restrict() {
    listeners.get("document.updated")!(
        new MessageEvent("document.updated", {
            data: JSON.stringify({
                documentId: item.id,
                version: 2,
                updatedAt: 2,
                restricted: true,
            }),
        }),
    );
}
afterEach(() => {
    sessionConfirmGate.resolve(false);
    clearCachedDocumentLockStatus();
    exitDocumentReadOnly(authSession.userId, item.id);
    vi.restoreAllMocks();
});

function Sidebar({ revision, query = "旧", editing = false }: { revision: number; query?: string; editing?: boolean }) {
    const search = useSidebarSearch({ type: "tree" });
    return (
        <EscapeLayerProvider>
            <TooltipProvider>
                <DocumentsSidebar
                    state={editing ? { view: "documents/edit", id: item.id } : { view: "documents/root" }}
                    userId={authSession.userId}
                    query={query}
                    search={search}
                    scope={{ type: "tree" }}
                    revision={revision}
                    eventSubscriptions={authSession.documentEvents}
                    noteNotebooks={{ current: new Map() }}
                    revealSearch={vi.fn()}
                    onQueryChange={vi.fn()}
                    onScopeChange={vi.fn()}
                    onOpenDocument={vi.fn()}
                    onNewDocument={vi.fn()}
                    onDocumentTrashed={vi.fn()}
                    onOpenTrash={vi.fn()}
                />
            </TooltipProvider>
        </EscapeLayerProvider>
    );
}

test("an already rendered position echo leaves the current notebook collapsed", async () => {
    await withMounted(async ({ render, actFlush, mustQuery, host }) => {
        const notebook = { id: "folder", name: "归档", parentId: null, hierarchyRevision: 1, sortOrder: 1 };
        const moved = { ...item, notebookId: notebook.id, positionRevision: 2 };
        vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
            const url = input.toString();
            if (url === "/api/document-notebooks") return okEnvelopeResponse([notebook]);
            if (url === "/api/documents/" + item.id) return okEnvelopeResponse(moved);
            return okEnvelopeResponse({ items: url.includes("notebookId=folder") ? [moved] : [], nextCursor: null });
        });
        await render(<Sidebar revision={1} query="" editing />);
        await actFlush(() => {});
        expect(host.textContent).toContain("旧摘录");
        const folder = () => mustQuery<HTMLElement>('[role="treeitem"][aria-label="归档"]');
        await actFlush(() => folder().click());
        expect(folder().getAttribute("aria-expanded")).toBe("false");
        await actFlush(() => {
            listeners.get("document.updated")!(new MessageEvent("document.updated", {
                data: JSON.stringify({ documentId: item.id, version: 1, updatedAt: 2, positionRevision: 2 }),
            }));
        }, 510);
        expect(folder().getAttribute("aria-expanded")).toBe("false");
        expect(host.textContent).not.toContain("旧摘录");
    });
});

test("a move while searching evicts the old tree page before returning to the directory", async () => {
    await withMounted(async ({ render, actFlush, host }) => {
        let moved = false;
        const refreshed = Promise.withResolvers<Response>();
        vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
            const url = String(input);
            if (url.startsWith("/api/documents?") && url.includes("scope=uncategorized")) {
                if (moved) return refreshed.promise;
                return okEnvelopeResponse({ items: [item], nextCursor: null });
            }
            return okEnvelopeResponse(url === "/api/document-notebooks" ? [] : { items: [], nextCursor: null });
        });
        await render(<Sidebar revision={1} query="" />);
        await actFlush(() => {});
        expect(host.textContent).toContain("旧摘录");
        await render(<Sidebar revision={1} />);
        moved = true;
        await actFlush(() => {
            listeners.get("document.updated")!(new MessageEvent("document.updated", {
                data: JSON.stringify({ documentId: item.id, version: 1, updatedAt: 2, positionRevision: 2 }),
            }));
        }, 510);
        await render(<Sidebar revision={1} query="" />);
        expect(host.textContent).not.toContain("旧摘录");
        await actFlush(() => refreshed.resolve(okEnvelopeResponse({ items: [], nextCursor: null })));
    });
});

test("restricted update clears tags when refresh fails and an old response arrives late", async () => {
    await withMounted(async ({ render, actFlush, host }) => {
        const pending = Promise.withResolvers<Response>();
        const tags = { items: [{ tag: "机密", count: 2 }] };
        let slow = false;
        let signal: AbortSignal | null | undefined;
        vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
            if (String(input) === "/api/documents/tags") {
                if (!slow) return okEnvelopeResponse(tags);
                if (signal) throw new Error("offline");
                signal = init?.signal;
                return pending.promise;
            }
            return okEnvelopeResponse(String(input) === "/api/document-notebooks" ? [] : { items: [], nextCursor: null });
        });
        await render(<Sidebar revision={1} query="" />);
        await actFlush(() => {});
        expect(host.textContent).toContain("#机密");
        slow = true;
        await render(<Sidebar revision={2} query="" />);
        await actFlush(restrict);
        expect(signal?.aborted).toBe(true);
        expect(host.textContent).not.toContain("#机密");
        await actFlush(() => pending.resolve(okEnvelopeResponse(tags)));
        expect(host.textContent).not.toContain("#机密");
    });
});

test("restricted update drops visible sidebar excerpts and rejects late same-query refresh", async () => {
    await withMounted(async ({ render, actFlush, host }) => {
        const pending = Promise.withResolvers<Response>();
        const results = { items: [item], nextCursor: null, total: 1 };
        let slow = false;
        let lateSignal: AbortSignal | null | undefined;
        vi.spyOn(globalThis, "fetch").mockImplementation(
            async (input, init) => {
                if (String(input).includes("/documents/search?")) {
                    if (!slow) return okEnvelopeResponse(results);
                    if (!lateSignal) {
                        lateSignal = init?.signal;
                        return pending.promise;
                    }
                }
                return okEnvelopeResponse(
                    String(input) === "/api/document-notebooks"
                        ? []
                        : { items: [] },
                );
            },
        );
        await render(<Sidebar revision={1} />);
        await actFlush(() => {});
        expect(host.textContent).toContain("旧摘录");
        slow = true;
        await render(<Sidebar revision={2} />);
        await actFlush(restrict);
        expect(lateSignal?.aborted).toBe(true);
        expect(host.textContent).not.toContain("旧摘录");
        await actFlush(() => pending.resolve(okEnvelopeResponse(results)));
        expect(host.textContent).not.toContain("旧摘录");
    });
});

test("home and palette personal search revoke cached and in-flight excerpts", async () => {
    function Results() {
        return usePersonalSearch("旧").personal?.documents[0]?.snippet ?? null;
    }
    await withMounted(async ({ render, actFlush, host }) => {
        const late = Promise.withResolvers<Response>();
        const data = { documents: [item] };
        const fetch = vi
            .spyOn(globalThis, "fetch")
            .mockResolvedValueOnce(okEnvelopeResponse(data))
            .mockReturnValueOnce(late.promise)
            .mockResolvedValue(okEnvelopeResponse({ documents: [] }));
        await render(<Results />);
        await actFlush(() => {}, PERSONAL_DEBOUNCE_MS + 10);
        expect(host.textContent).toBe("旧摘录");
        await actFlush(restrict);
        expect(host.textContent).toBe("");
        await actFlush(() => {}, PERSONAL_DEBOUNCE_MS + 10);
        expect(fetch).toHaveBeenCalledTimes(2);
        await actFlush(restrict);
        await actFlush(() => late.resolve(okEnvelopeResponse(data)));
        expect(host.textContent).toBe("");
    });
});

test("read-only stops rename entry and cancels a pending title GET across exit", async () => {
    const start = vi.fn();
    let rename!: (title: string) => Promise<void>;
    function Actions() {
        const actions = useDocumentActions({
            item,
            notebooks: [],
            onChanged: vi.fn(),
            onStartRename: start,
        });
        rename = actions.renameCommit;
        return <button onClick={actions.rename}>重命名</button>;
    }
    await withMounted(async ({ render, actFlush, mustQuery }) => {
        const late = Promise.withResolvers<Response>();
        const fetch = vi
            .spyOn(globalThis, "fetch")
            .mockReturnValueOnce(late.promise);
        await render(<Actions />);
        const pending = rename("修改标题");
        await actFlush(async () => {
            await enterDocumentReadOnly(
                authSession.userId,
                item.id,
                async () => true,
            );
        });
        mustQuery("button").click();
        expect(start).not.toHaveBeenCalled();
        await expect(rename("只读修改")).rejects.toThrow(READ_ONLY_MESSAGE);
        await actFlush(() => exitDocumentReadOnly(authSession.userId, item.id));
        late.resolve(okEnvelopeResponse(item));
        await expect(pending).rejects.toThrow(READ_ONLY_MESSAGE);
        expect(fetch).toHaveBeenCalledTimes(1);
        fetch.mockImplementation(async () => okEnvelopeResponse(item));
        await rename("新请求");
        expect(fetch.mock.calls.at(-1)?.[1]?.method).toBe("PATCH");
    });
});

test("an untitled document can be locked read-only without submitting a title", async () => {
    await enterDocumentReadOnly(authSession.userId, item.id, async () => true);
    await withMounted(async ({ render, actFlush, mustQuery }) => {
        const fetch = vi
            .spyOn(globalThis, "fetch")
            .mockResolvedValueOnce(
                okEnvelopeResponse({
                    hasPassword: true,
                    unlocked: true,
                    encryptionAvailable: true,
                }),
            )
            .mockResolvedValueOnce(okEnvelopeResponse(item));
        await render(
            <EscapeLayerProvider>
                <DocumentLockDialog
                    open
                    onOpenChange={vi.fn()}
                    mode="lock"
                    documentId={item.id}
                    currentTitle={null}
                    currentVersion={1}
                    onCompleted={vi.fn()}
                />
            </EscapeLayerProvider>,
        );
        await actFlush(() => {});
        expect(
            mustQuery<HTMLInputElement>('[data-doc-lock-input="title"]')
                .disabled,
        ).toBe(true);
        await actFlush(() =>
            mustQuery('[data-doc-lock-action="confirm"]').click(),
        );
        expect(fetch.mock.calls[1]?.[0]).toBe(`/api/documents/${item.id}/lock`);
        expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toEqual({
            version: 1,
        });
    });
});

test("切换锁定目标后读取状态失败不能沿用上一个目标的授权", async () => {
    vi.spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(okEnvelopeResponse({
            hasPassword: true,
            unlocked: true,
            encryptionAvailable: true,
        }))
        .mockRejectedValueOnce(new Error("状态读取失败"));
    await withMounted(async ({ render, mustQuery }) => {
        const show = (documentId: string) => render(
            <EscapeLayerProvider>
                <DocumentLockDialog
                    open
                    mode="lock"
                    documentId={documentId}
                    currentTitle="目标文档"
                    onCompleted={vi.fn()}
                    onOpenChange={vi.fn()}
                />
            </EscapeLayerProvider>,
        );
        const selector = '[data-doc-lock-action="confirm"]';
        await show(item.id);
        expect(mustQuery<HTMLButtonElement>(selector).disabled).toBe(false);
        await show("next");
        expect(mustQuery<HTMLButtonElement>(selector).disabled).toBe(true);
    });
});

test.each([true, false])("侧栏撤权移除目标行后，已确认的锁定只在原会话内继续：会话有效 %s", async (current) => {
    const grant = Promise.withResolvers<boolean>();
    const leave = vi.fn(() => grant.promise);
    const unregister = authSession.documentEvents.registerPrivateLeave!("previous", leave);
    const isCurrent = vi.spyOn(authSession, "isCurrent");
    const onCompleted = vi.fn();
    const onOpenChange = vi.fn();
    const fetch = vi.spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(okEnvelopeResponse({
            hasPassword: true,
            autoLockPolicy: "on_leave",
            unlocked: true,
            unlockedDocumentId: "previous",
            encryptionAvailable: true,
        }))
        .mockResolvedValueOnce(okEnvelopeResponse({ ...item, isLocked: true }));
    try {
        await withMounted(async ({ render, actFlush, mustQuery, env }) => {
            await render(
                <EscapeLayerProvider>
                    <DocumentLockDialog
                        open
                        mode="lock"
                        documentId={item.id}
                        currentTitle="目标文档"
                        onCompleted={onCompleted}
                        onOpenChange={onOpenChange}
                    />
                </EscapeLayerProvider>,
            );
            await actFlush(() => {
                const input = mustQuery<HTMLInputElement>('[data-doc-lock-input="password"]');
                expect(env.document.activeElement).toBe(input);
                setInputValue(input, "sample-password", env.win);
            });
            await actFlush(() => mustQuery('[data-doc-lock-action="confirm"]').click());
            expect(leave).toHaveBeenCalledOnce();
            await render(null);
            isCurrent.mockReturnValue(current);
            await actFlush(() => grant.resolve(true));
            expect(fetch).toHaveBeenCalledTimes(current ? 2 : 1);
            if (current) {
                expect(fetch.mock.calls[1]?.[0]).toBe(`/api/documents/${item.id}/lock`);
                expect(fetch.mock.calls[1]?.[1]?.method).toBe("POST");
            }
            expect(onCompleted).not.toHaveBeenCalled();
            expect(onOpenChange).not.toHaveBeenCalled();
        });
    } finally {
        unregister();
    }
});

test.each(["unmount", "target", "logout", "revision"])("首次密码设置等待期间发生 %s 时重新核验锁定归属", async (change) => {
    const setup = Promise.withResolvers<Response>();
    const isCurrent = vi.spyOn(authSession, "isCurrent");
    const verify = vi.fn(() => 1);
    vi.spyOn(authSession.documentEvents, "prepareLock").mockResolvedValue(verify);
    const onCompleted = vi.fn();
    const onOpenChange = vi.fn();
    const fetch = vi.spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(okEnvelopeResponse({ hasPassword: false, encryptionAvailable: true }))
        .mockImplementationOnce(() => setup.promise)
        .mockImplementation(async () => okEnvelopeResponse({ ...item, isLocked: true }));
    await withMounted(async ({ render, actFlush, mustQuery, env }) => {
        const show = (documentId: string) => render(
            <EscapeLayerProvider>
                <DocumentLockDialog
                    open
                    mode="lock"
                    documentId={documentId}
                    currentTitle="目标文档"
                    currentVersion={1}
                    onCompleted={onCompleted}
                    onOpenChange={onOpenChange}
                />
            </EscapeLayerProvider>,
        );
        await show(item.id);
        for (const field of ["new-password", "confirm-password"]) {
            await actFlush(() => {
                const input = mustQuery<HTMLInputElement>('[data-doc-lock-input="' + field + '"]');
                input.focus();
                setInputValue(input, "sample-password", env.win);
            });
        }
        await actFlush(() => mustQuery('[data-doc-lock-action="confirm"]').click());
        expect(fetch.mock.calls[1]?.[0]).toBe("/api/documents/lock/setup");
        if (change === "target") await show("next");
        else await render(null);
        if (change === "logout") isCurrent.mockReturnValue(false);
        if (change === "revision") verify.mockReturnValue(2);
        await actFlush(() => setup.resolve(okEnvelopeResponse({ hasPassword: true, unlocked: true })));
        const locks = fetch.mock.calls.filter(([, init]) => init?.method === "POST").slice(1);
        expect(locks).toHaveLength(change === "unmount" ? 1 : 0);
        if (change === "unmount") {
            expect(locks[0]?.[0]).toBe(`/api/documents/${item.id}/lock`);
            const body = locks[0]?.[1]?.body;
            if (typeof body !== "string") throw new Error("缺少锁定请求的 JSON 正文");
            expect(JSON.parse(body)).toEqual({ version: 1 });
        }
        expect(onCompleted).not.toHaveBeenCalled();
        expect(onOpenChange).not.toHaveBeenCalled();
    });
});

test("lock title and rename queued at session confirmation do not replay after read-only", async () => {
    sessionConfirmGate.hold();
    const send = vi.fn(async () => item);
    const queued = prepareTitleWrite(authSession, item.id)(send);
    await enterDocumentReadOnly(authSession.userId, item.id, async () => true);
    expect(() => prepareTitleWrite(authSession, item.id)).toThrow(
        READ_ONLY_MESSAGE,
    );
    exitDocumentReadOnly(authSession.userId, item.id);
    sessionConfirmGate.resolve(true);
    await expect(queued).rejects.toThrow(READ_ONLY_MESSAGE);
    expect(send).not.toHaveBeenCalled();
});
