import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    createDocumentEventSubscriptions,
    type DocumentEventSource,
} from "./document-event-subscriptions.ts";

class FakeEventSource implements DocumentEventSource {
    readonly listeners = new Map<string, Set<EventListener>>();
    closed = false;

    addEventListener(type: string, listener: EventListener): void {
        const set = this.listeners.get(type) ?? new Set();
        set.add(listener);
        this.listeners.set(type, set);
    }

    close(): void {
        this.closed = true;
    }

    emit(data: unknown): void {
        const event = { data } as MessageEvent<unknown>;
        for (const listener of this.listeners.get("document.updated") ?? []) {
            listener(event);
        }
    }

    emitUpdate(documentId: string, version: number): void {
        this.emit(JSON.stringify({ documentId, version, updatedAt: 1 }));
    }
}

function createSubHarness(
    options?: Parameters<typeof createDocumentEventSubscriptions>[1],
) {
    const sources: FakeEventSource[] = [];
    const subscriptions = createDocumentEventSubscriptions(() => {
        const source = new FakeEventSource();
        sources.push(source);
        return source;
    }, options);
    return { sources, subscriptions };
}

test("only a live session's permanent unlock receipt marks a visibility change", () => {
    const { sources, subscriptions } = createSubHarness();
    const received: unknown[] = [];
    subscriptions.subscribeAll((event) => received.push(event));
    const receipt = { id: "b", version: 3, updatedAt: 1 };
    const update = { documentId: "b", version: 3, updatedAt: 1 };
    sources[0].emitUpdate("b", 2);
    subscriptions.publishUnlock(receipt);
    sources[0].emitUpdate("b", 3);
    subscriptions.dispose();
    subscriptions.publishUnlock(receipt);
    assertEquals(received, [
        { ...update, version: 2 },
        { ...update, permanentlyUnlocked: true },
        update,
    ]);
});

test("document updates preserve independent position and access changes", () => {
    const { sources, subscriptions } = createSubHarness();
    const received: unknown[] = [];
    subscriptions.subscribeAll((event) => received.push(event));
    const local: unknown[] = [];
    subscriptions.subscribe("a", (v, restricted) => local.push([v, restricted]));
    const base = { documentId: "a", version: 3, updatedAt: 1 };
    const events = [
        { ...base, positionRevision: 4 },
        { ...base, restricted: true },
    ];
    for (const event of events) sources[0].emit(JSON.stringify(event));
    assertEquals(received, events);
    assertEquals(local, [[3, undefined], [3, true]]);
    subscriptions.dispose();
});

test("documents/document-event-subscriptions: one source routes updates by document id", () => {
    const { sources, subscriptions } = createSubHarness();
    const first: number[] = [];
    const second: number[] = [];
    const another: number[] = [];

    subscriptions.subscribe("doc-1", (v) => first.push(v));
    subscriptions.subscribe("doc-1", (v) => second.push(v));
    subscriptions.subscribe("doc-2", (v) => another.push(v));

    assertEquals(sources.length, 1);
    sources[0].emitUpdate("doc-1", 2);
    sources[0].emitUpdate("doc-2", 7);

    assertEquals(first, [2]);
    assertEquals(second, [2]);
    assertEquals(another, [7]);
    subscriptions.dispose();
});

test("documents/document-event-subscriptions: only the final unsubscribe closes the source", () => {
    const { sources, subscriptions } = createSubHarness();
    const received: number[] = [];
    const unsub1 = subscriptions.subscribe("doc-1", (v) => received.push(v));
    const unsub2 = subscriptions.subscribe("doc-2", (v) => received.push(v));

    unsub1();
    assertEquals(sources.length, 1);
    assertEquals(sources[0].closed, false);
    sources[0].emitUpdate("doc-1", 3);
    sources[0].emitUpdate("doc-2", 4);
    assertEquals(received, [4]);

    unsub2();
    assertEquals(sources[0].closed, true);
    const unsub3 = subscriptions.subscribe("doc-1", (v) => received.push(v));
    assertEquals(sources.length, 2);
    sources[1].emitUpdate("doc-1", 5);
    assertEquals(received, [4, 5]);

    unsub3();
    subscriptions.dispose();
});

test("documents/document-event-subscriptions: ignores malformed and invalid updates", () => {
    const { sources, subscriptions } = createSubHarness();
    const received: number[] = [];
    subscriptions.subscribe("doc-1", (v) => received.push(v));

    const invalidPayloads = [
        "not json",
        "null",
        "[]",
        JSON.stringify({ version: 1, updatedAt: 1 }),
        JSON.stringify({ documentId: 3, version: 1, updatedAt: 1 }),
        JSON.stringify({ documentId: "doc-1", version: "2" }),
        JSON.stringify({ documentId: "doc-1", version: 1.5 }),
        JSON.stringify({ documentId: "doc-1", version: 0, updatedAt: 1 }),
        JSON.stringify({
            documentId: "doc-1",
            version: Number.MAX_SAFE_INTEGER + 1,
        }),
    ];
    for (const payload of invalidPayloads) {
        sources[0].emit(payload);
    }

    assertEquals(received, []);
    subscriptions.dispose();
});

test("documents/document-event-subscriptions: logout disposal and account switch isolate old events", () => {
    const prev = createSubHarness();
    const prevVersions: number[] = [];
    prev.subscriptions.subscribe("same-note-id", (v) => prevVersions.push(v));
    const previousSource = prev.sources[0];
    previousSource.emitUpdate("same-note-id", 2);
    prev.subscriptions.dispose();

    const next = createSubHarness();
    const nextVersions: number[] = [];
    next.subscriptions.subscribe("same-note-id", (v) => nextVersions.push(v));

    previousSource.emitUpdate("same-note-id", 3);
    next.sources[0].emitUpdate("same-note-id", 8);

    assertEquals(previousSource.closed, true);
    assertEquals(prevVersions, [2]);
    assertEquals(nextVersions, [8]);
    next.subscriptions.dispose();
});

test("documents/document-event-subscriptions: scheduleConnect defers EventSource and cancels on early unsubscribe or dispose", () => {
    let pendingConnect: (() => void) | null = null;
    let cancelCount = 0;
    const { sources, subscriptions } = createSubHarness({
        scheduleConnect(connect) {
            pendingConnect = connect;
            return () => {
                cancelCount++;
                pendingConnect = null;
            };
        },
    });

    const received: number[] = [];
    const unsub1 = subscriptions.subscribe("doc-1", (v) => received.push(v));
    const unsub2 = subscriptions.subscribeAll(() => {});
    assertEquals(sources.length, 0);
    assertEquals(pendingConnect !== null, true);

    unsub1();
    assertEquals(cancelCount, 0);
    unsub2();
    assertEquals(cancelCount, 1);
    assertEquals(sources.length, 0);

    const unsub3 = subscriptions.subscribe("doc-1", (v) => received.push(v));
    assertEquals(sources.length, 0);
    pendingConnect!();
    assertEquals(sources.length, 1);
    sources[0].emitUpdate("doc-1", 4);
    assertEquals(received, [4]);

    unsub3();
    assertEquals(sources[0].closed, true);

    subscriptions.subscribe("doc-2", () => {});
    assertEquals(pendingConnect !== null, true);
    subscriptions.dispose();
    assertEquals(cancelCount, 2);
    assertEquals(sources.length, 1);
});

test("documents/document-event-subscriptions: subscribeLock delivers valid lock events and ignores malformed payloads", () => {
    const { sources, subscriptions } = createSubHarness();
    const events: string[] = [];
    const unsub = subscriptions.subscribeLock((ev) =>
        events.push(ev.documentId ?? ev.type),
    );
    assertEquals(sources.length, 1);

    const emitLock = (data: unknown) => {
        const event = { data } as MessageEvent<unknown>;
        for (const listener of sources[0].listeners.get("document.lock.updated") ?? []) {
            listener(event);
        }
    };
    emitLock("not-json");
    emitLock(JSON.stringify({ type: "unknown", updatedAt: 1 }));
    emitLock(JSON.stringify({ type: "relocked", updatedAt: "bad" }));
    emitLock(JSON.stringify({ type: "relocked", updatedAt: 123 }));
    emitLock(JSON.stringify({ type: "policy_changed", updatedAt: 456 }));
    emitLock(
        JSON.stringify({
            type: "relocked",
            updatedAt: 789,
            documentId: "first",
        }),
    );

    assertEquals(events, ["relocked", "policy_changed", "first"]);
    unsub();
    assertEquals(sources[0].closed, true);
    subscriptions.dispose();
});
