import { useLayoutEffect } from "react";
import { expect, test } from "vitest";
import { createDeferred } from "../../lib/deferred.ts";
import { readSnapshot, writeSnapshot } from "../../lib/offline-snapshot.ts";
import { setupMockIndexedDB } from "../../lib/test-mock-idb.ts";
import { okEnvelopeResponse, withMockFetch } from "../../testing/helpers.ts";
import { withMounted } from "../../testing/react.ts";
import { createDocumentEventSubscriptions } from "../documents/document-event-subscriptions.ts";
import { useHomeContinue } from "./useHomeCalm.ts";

function owner(userId: string) {
    return {
        userId,
        isCurrent: () => true,
        documentEvents: createDocumentEventSubscriptions(() => ({
            addEventListener() {},
            close() {},
        })),
    };
}

const candidate = {
    document: { id: "note", displayTitle: "secret", updatedAt: 1 },
    conversation: { id: "chat", title: "unfinished", updatedAt: 2 },
};
const lock = { id: "note", version: 2, updatedAt: 3 };

test("a restriction during offline hydration redacts the pending read before display", async () => {
    const original = globalThis.indexedDB;
    setupMockIndexedDB();
    const session = owner("offline");
    function Restrict() {
        useLayoutEffect(() => session.documentEvents.publishRestriction(lock), []);
        return null;
    }
    try {
        await writeSnapshot("offline", "home-continue", candidate);
        const offline = async () => { throw new TypeError("offline"); };
        await withMockFetch(offline as typeof fetch, () => withMounted(async (ctx) => {
            await ctx.render(<><Home session={session} /><Restrict /></>);
            expect(ctx.host.textContent).toBe("unfinished");
            expect(await readSnapshot("offline", "home-continue")).toEqual({
                ...candidate,
                document: null,
            });
        }));
    } finally {
        globalThis.indexedDB = original;
    }
});

function Home({ session, refresh = 0, enabled = true, authConfirmed = true }: {
    session: ReturnType<typeof owner>;
    refresh?: number;
    enabled?: boolean;
    authConfirmed?: boolean;
}) {
    const data = useHomeContinue({ session, enabled, authConfirmed, refreshKey: refresh });
    return <>{data?.document?.displayTitle}{data?.conversation?.title}</>;
}

test("authentication persists the fresh safe title, never the old offline result, when refresh fails", async () => {
    const original = globalThis.indexedDB;
    setupMockIndexedDB();
    const session = owner("early");
    const safe = { ...candidate, document: { ...candidate.document, displayTitle: "Public title" } };
    let first = true;
    const fetcher = async () => {
        if (!first) throw new TypeError("offline");
        first = false;
        return okEnvelopeResponse(safe);
    };
    try {
        await writeSnapshot("early", "home-continue", candidate);
        await withMockFetch(fetcher as typeof fetch, () => withMounted(async (ctx) => {
            await ctx.render(<Home session={session} authConfirmed={false} />);
            expect(ctx.host.textContent).toBe("Public titleunfinished");
            expect(await readSnapshot("early", "home-continue")).toEqual(candidate);
            await ctx.render(<Home session={session} refresh={1} />);
            expect(await readSnapshot("early", "home-continue")).toEqual(safe);
        }));
    } finally {
        globalThis.indexedDB = original;
    }
});

test("restriction removes live and offline titles, preserving chat despite late GET and account switches", async () => {
    const original = globalThis.indexedDB;
    setupMockIndexedDB();
    const alice = owner("alice");
    const bob = owner("bob");
    const late = createDeferred<Response>();
    let first = true;
    const fetcher = async () => {
        if (!first) return await late.promise;
        first = false;
        return okEnvelopeResponse(candidate);
    };
    const key = "home-continue";
    try {
        await writeSnapshot("bob", key, candidate);
        await withMockFetch(fetcher as typeof fetch, () => withMounted(async (ctx) => {
            await ctx.render(<Home session={alice} />);
            expect(ctx.host.textContent).toBe("secretunfinished");
            expect(await readSnapshot("alice", key)).toEqual(candidate);
            await ctx.render(<Home session={alice} refresh={1} />);
            await ctx.actFlush(() => alice.documentEvents.publishRestriction(lock));
            expect(ctx.host.textContent).toBe("unfinished");
            await ctx.actFlush(() => late.resolve(okEnvelopeResponse(candidate)));
            expect(ctx.host.textContent).toBe("unfinished");
            expect(await readSnapshot("alice", key)).toEqual({ ...candidate, document: null });
            expect(await readSnapshot("bob", key)).toEqual(candidate);
            await ctx.render(<Home session={bob} enabled={false} />);
            await ctx.actFlush(() => bob.documentEvents.publishRestriction(lock));
            expect(await readSnapshot("bob", key)).toEqual({ ...candidate, document: null });
        }));
    } finally {
        globalThis.indexedDB = original;
    }
});
