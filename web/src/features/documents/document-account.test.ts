import { expect, test, vi } from "vitest";
import { api, bindApiAccount, sessionConfirmGate } from "../../lib/api.ts";
import {
    makeDocumentDto,
    okEnvelopeResponse,
    withMockFetch,
} from "../../testing/helpers.ts";
import { submitDocumentOperation } from "./document-operations.ts";

const create = {
    kind: "create",
    input: {
        title: "草稿",
        body: "正文",
        source: "manual",
        requestId: "draft-op",
        isHomeFixed: false,
        isFavorite: false,
    },
} as const;

test("reconciliation binds receipt, create and result readback to the draft account", async () => {
    bindApiAccount("alice");
    const document = makeDocumentDto();
    const requests: Array<[string, string | null]> = [];
    let committed = false;
    await withMockFetch(
        async (input, init) => {
            const path = String(input);
            requests.push([
                path,
                new Headers(init?.headers).get("X-Expected-User-Id"),
            ]);
            if (path.includes("document-operations")) {
                return okEnvelopeResponse(
                    committed ? { documentId: document.id } : null,
                );
            }
            committed = true;
            return okEnvelopeResponse(document);
        },
        async () => {
            await submitDocumentOperation("alice", create, true);
            await submitDocumentOperation("alice", create, true);
        },
    );
    expect(requests).toEqual([
        ["/api/document-operations/create/draft-op", "alice"],
        ["/api/documents", "alice"],
        ["/api/document-operations/create/draft-op", "alice"],
        [`/api/documents/${document.id}`, "alice"],
    ]);
});

test("a delayed AI artifact list cannot expose document titles to a new session", async () => {
    bindApiAccount("alice");
    const pending = Promise.withResolvers<Response>();
    await withMockFetch((_input, init) => {
        expect(new Headers(init?.headers).get("X-Expected-User-Id")).toBe("alice");
        return pending.promise;
    }, async () => {
        const read = api("/api/ai/artifacts?documentId=doc-1");
        bindApiAccount("bob");
        pending.resolve(okEnvelopeResponse([{ title: "原账户的报告" }]));
        await expect(read).rejects.toMatchObject({ code: 401 });
    });
});

test("confirmation cannot carry queued writes or in-flight reads into a later login of the same owner", async () => {
    bindApiAccount("alice");
    const pending = Promise.withResolvers<Response>();
    const send = vi.fn(() => pending.promise);
    await withMockFetch(send, async () => {
        const read = api("/api/documents/before-login");
        sessionConfirmGate.hold();
        const write = api("/api/documents", { method: "POST" });
        bindApiAccount("alice");
        sessionConfirmGate.resolve(true);
        bindApiAccount("alice");
        pending.resolve(okEnvelopeResponse(makeDocumentDto()));
        await expect(write).rejects.toMatchObject({ code: 401 });
        await expect(read).rejects.toMatchObject({ code: 401 });
        expect(send).toHaveBeenCalledTimes(1);
    });
});

test("account switch rejects queued writes, stale callers and late document data", async () => {
    bindApiAccount("alice");
    const pending = Promise.withResolvers<Response>();
    const send = vi.fn(() => pending.promise);
    await withMockFetch(send, async () => {
        const read = api("/api/documents/old");
        sessionConfirmGate.hold();
        const write = submitDocumentOperation("alice", create);
        bindApiAccount("bob");
        sessionConfirmGate.resolve(true);
        await expect(write).rejects.toMatchObject({ code: 401 });
        await expect(
            submitDocumentOperation("alice", create, true),
        ).rejects.toMatchObject({ code: 401 });
        pending.resolve(okEnvelopeResponse(makeDocumentDto()));
        await expect(read).rejects.toMatchObject({ code: 401 });
        expect(send).toHaveBeenCalledTimes(1);
    });
});
