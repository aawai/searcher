import { test } from "vitest";
import { assertEquals } from "@std/assert";
import type { DocumentUpdatedEvent } from "../../shared/documents.ts";
import { DocumentsEvents, MAX_SSE_PER_USER } from "./events.ts";

function makeEvent(documentId: string, version = 1): DocumentUpdatedEvent {
    return {
        documentId,
        version,
        updatedAt: version,
    };
}

test("DocumentsEvents: removes failing listener on emit and clears empty bucket", () => {
    const events = new DocumentsEvents();
    const received: string[] = [];
    let failCalls = 0;
    let evictCalls = 0;

    events.on(
        "user-1",
        () => {
            failCalls++;
            throw new Error("controller closed");
        },
        () => {
            evictCalls++;
        },
    );
    events.on("user-1", (event) => {
        received.push(event.documentId);
    });

    events.emit("user-1", makeEvent("doc-1"));
    events.emit("user-1", makeEvent("doc-2"));

    assertEquals(failCalls, 1);
    assertEquals(evictCalls, 1);
    assertEquals(received, ["doc-1", "doc-2"]);

    // Failing the last remaining listener clears the user bucket cleanly.
    const soloEvents = new DocumentsEvents();
    let soloCalls = 0;
    soloEvents.on("user-2", () => {
        soloCalls++;
        throw new Error("closed");
    });
    soloEvents.emit("user-2", makeEvent("doc-3"));
    soloEvents.emit("user-2", makeEvent("doc-4"));
    assertEquals(soloCalls, 1);
});

test("DocumentsEvents: evicts oldest listener when per-user limit is exceeded", () => {
    assertEquals(MAX_SSE_PER_USER, 10);
    const events = new DocumentsEvents(3);
    const evicted: number[] = [];
    const seen = new Map<number, string[]>();

    for (let i = 1; i <= 4; i++) {
        seen.set(i, []);
        events.on(
            "user-1",
            (event) => {
                seen.get(i)!.push(event.documentId);
            },
            () => {
                evicted.push(i);
            },
        );
    }

    // Adding the 4th subscriber evicts subscriber 1.
    assertEquals(evicted, [1]);

    events.emit("user-1", makeEvent("doc-1"));
    assertEquals(seen.get(1), []);
    assertEquals(seen.get(2), ["doc-1"]);
    assertEquals(seen.get(3), ["doc-1"]);
    assertEquals(seen.get(4), ["doc-1"]);

    // Other users have independent limits.
    const otherSeen: string[] = [];
    events.on("user-2", (event) => {
        otherSeen.push(event.documentId);
    });
    events.emit("user-2", makeEvent("doc-other"));
    assertEquals(otherSeen, ["doc-other"]);
    assertEquals(evicted, [1]);
});
