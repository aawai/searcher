import { expect, test, vi } from "vitest";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { withMounted } from "../../testing/react.ts";
import { errorEnvelopeResponse, okEnvelopeResponse } from "../../testing/helpers.ts";
import { createDocumentEventSubscriptions } from "./document-event-subscriptions.ts";
import type { DocumentLocalDraft } from "./document-session-types.ts";
import { DocumentDraftRecovery } from "./DocumentDraftRecovery.tsx";
import { clearRestrictedDraft, listNewDrafts } from "./local-drafts.ts";

const listeners = new Map<string, EventListener>();
const documentEvents = createDocumentEventSubscriptions(() => ({
    addEventListener: (type, listener) => listeners.set(type, listener),
    close: () => listeners.clear(),
}));

const auth = {
    authConfirmed: false,
    authSession: { userId: "alice", isCurrent: () => true, documentEvents },
};
vi.mock("../../app/state.tsx", async (load) => ({
    ...(await load<typeof import("../../app/state.tsx")>()),
    useAuthState: () => auth,
}));
vi.mock("./local-drafts.ts", async (load) => ({
    ...(await load<typeof import("./local-drafts.ts")>()),
    clearRestrictedDraft: vi.fn(async () => {}),
    listNewDrafts: vi.fn(async () => [
        {
            draftId: "draft",
            writer: "tab",
            title: "未同步标题",
            body: "未同步正文",
            updatedAt: 1,
        },
    ]),
}));

test("cached identity cannot read a draft and losing confirmation removes the open preview", async () => {
    const fetch = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(okEnvelopeResponse([]));
    const view = () => (
        <EscapeLayerProvider>
            <DocumentDraftRecovery userId="alice" onResume={vi.fn()} />
        </EscapeLayerProvider>
    );
    try {
        await withMounted(async ({ render, host, actFlush }) => {
            await render(view());
            expect(listNewDrafts).not.toHaveBeenCalled();
            auth.authConfirmed = true;
            auth.authSession.userId = "bob";
            await render(view());
            expect(listNewDrafts).not.toHaveBeenCalled();
            auth.authSession.userId = "alice";
            await render(view());
            await actFlush(() =>
                host
                    .querySelector<HTMLButtonElement>("[data-draft-open]")!
                    .click(),
            );
            expect(document.body.textContent).toContain("未同步正文");
            auth.authConfirmed = false;
            await render(view());
            expect(document.body.textContent).not.toContain("未同步正文");
            expect(host.textContent).not.toContain("未同步标题");
        });
    } finally {
        fetch.mockRestore();
    }
});

const frozen: DocumentLocalDraft = {
    userId: "alice", documentId: "", draftId: "pending", writer: "tab",
    title: "冻结标题", body: "冻结正文", updatedAt: 1, version: 1, revision: 1,
    target: { notebookId: null, isHomeFixed: false },
    operation: { kind: "create", revision: 1, input: { requestId: "request" } },
};
const receipt = { kind: "create", requestId: "request", documentId: "saved", version: 1 };

async function withRecovery(run: Parameters<typeof withMounted>[0]) {
    auth.authConfirmed = true;
    const previous = vi.mocked(listNewDrafts).getMockImplementation()!;
    vi.mocked(listNewDrafts).mockResolvedValue([frozen, {
        ...frozen, draftId: "offline", operation: undefined, title: "本机标题", body: "普通正文",
    }]);
    try {
        await withMounted(async (ctx) => {
            await ctx.render(<EscapeLayerProvider>
                <DocumentDraftRecovery userId="alice" onResume={vi.fn()} />
            </EscapeLayerProvider>);
            expect(ctx.host.textContent).toContain("本机标题");
            await run(ctx);
        });
    } finally {
        vi.mocked(listNewDrafts).mockImplementation(previous).mockClear();
        vi.mocked(clearRestrictedDraft).mockClear();
        auth.authConfirmed = false;
        vi.restoreAllMocks();
    }
}

test("offline recovery hides frozen records without deleting them and retries the receipt", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("offline"))
        .mockResolvedValueOnce(okEnvelopeResponse(null));
    await withRecovery(async ({ host, actFlush, mustQuery }) => {
        expect(host.textContent).not.toContain("冻结标题");
        expect(clearRestrictedDraft).not.toHaveBeenCalled();
        await actFlush(() => mustQuery<HTMLButtonElement>("button:not([data-draft-open])").click());
        expect(host.textContent).toContain("冻结标题");
    });
});

test("receipt denial hides the draft and retries failed local cleanup without disclosing it", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(errorEnvelopeResponse("locked", 423));
    vi.mocked(clearRestrictedDraft).mockRejectedValueOnce(new Error("aborted"));
    await withRecovery(async ({ host, actFlush, mustQuery }) => {
        expect(host.textContent).not.toContain("冻结标题");
        expect(host.textContent).toContain("未能清除");
        await actFlush(() => mustQuery<HTMLButtonElement>("button:not([data-draft-open])").click());
        expect(clearRestrictedDraft).toHaveBeenCalledTimes(2);
        expect(host.textContent).not.toContain("未能清除");
        expect(host.textContent).not.toContain("冻结标题");
    });
});

test("a private unlocked receipt result cannot become a plaintext preview", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(okEnvelopeResponse(receipt))
        .mockResolvedValueOnce(okEnvelopeResponse({ id: "saved", isLocked: true, locked: false }));
    await withRecovery(({ host }) => {
        expect(host.textContent).not.toContain("冻结标题");
        expect(clearRestrictedDraft).toHaveBeenCalledWith("alice", "pending", "request");
    });
});

test("unrelated draft updates hide then restore the verified preview, never a replacement revision", async () => {
    let resolve!: (response: Response) => void;
    const pending = new Promise<Response>((done) => { resolve = done; });
    let receiptChecks = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (path) => {
        if (String(path).startsWith("/api/document-operations/")) {
            if (++receiptChecks === 2) return pending;
            return okEnvelopeResponse(receipt);
        }
        if (path === "/api/document-notebooks") return okEnvelopeResponse([]);
        return okEnvelopeResponse({ id: "saved", isLocked: false });
    });
    await withRecovery(async ({ document, actFlush, mustQuery }) => {
        await actFlush(() => mustQuery<HTMLButtonElement>("[data-draft-open]").click());
        expect(document.body.textContent).toContain("冻结正文");
        vi.mocked(listNewDrafts).mockResolvedValueOnce([
            { ...frozen, draftId: "another", operation: undefined, title: "其他稿件" }, frozen,
        ]);
        await actFlush(() => { window.dispatchEvent(new Event("focus")); });
        expect(document.body.textContent).not.toContain("冻结正文");
        await actFlush(() => resolve(okEnvelopeResponse(receipt)));
        expect(document.body.textContent).toContain("冻结正文");
        vi.mocked(listNewDrafts).mockResolvedValueOnce([
            { ...frozen, revision: 2, body: "替换正文" },
        ]);
        await actFlush(() => { window.dispatchEvent(new Event("focus")); });
        expect(document.body.textContent).not.toContain("冻结正文");
        expect(document.body.textContent).not.toContain("替换正文");
    });
});

test("restriction between receipt and document GET clears the draft and rejects late plaintext", async () => {
    let resolve!: (response: Response) => void;
    const pending = new Promise<Response>((done) => { resolve = done; });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(okEnvelopeResponse(receipt))
        .mockReturnValueOnce(pending).mockRejectedValue(new Error("offline"));
    await withRecovery(async ({ host, actFlush }) => {
        expect(host.textContent).not.toContain("冻结标题");
        await actFlush(() => listeners.get("document.updated")!(new MessageEvent("document.updated", {
            data: JSON.stringify({ documentId: "saved", version: 2, updatedAt: 2, restricted: true }),
        })));
        expect(clearRestrictedDraft).toHaveBeenCalledWith("alice", "pending", "request");
        await actFlush(() => resolve(okEnvelopeResponse({ id: "saved", isLocked: false })));
        expect(host.textContent).not.toContain("冻结标题");
    });
});

test("restriction after receipt removes the visible preview without relying on another GET", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(okEnvelopeResponse(receipt))
        .mockResolvedValueOnce(okEnvelopeResponse({ id: "saved", isLocked: false }))
        .mockResolvedValueOnce(okEnvelopeResponse([])).mockRejectedValue(new Error("offline"));
    await withRecovery(async ({ document, actFlush, mustQuery }) => {
        await actFlush(() => mustQuery<HTMLButtonElement>("[data-draft-open]").click());
        expect(document.body.textContent).toContain("冻结正文");
        await actFlush(() => listeners.get("document.updated")!(new MessageEvent("document.updated", {
            data: JSON.stringify({ documentId: "saved", version: 2, updatedAt: 2, restricted: true }),
        })));
        expect(document.body.textContent).not.toContain("冻结正文");
        expect(document.body.textContent).not.toContain("冻结标题");
        expect(clearRestrictedDraft).toHaveBeenCalledWith("alice", "pending", "request");
    });
});
