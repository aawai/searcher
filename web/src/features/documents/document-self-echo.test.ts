import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { DocumentSelfEchoRegistry } from "./document-self-echo.ts";

test("DocumentSelfEchoRegistry: records, matches, expires by TTL, and isolates users", () => {
    let now = 1_000;
    const registry = new DocumentSelfEchoRegistry({
        maxEntries: 3,
        ttlMs: 100,
        now: () => now,
    });

    registry.record("u1", "doc-1", 2);
    assertEquals(registry.has("u1", "doc-1", 2), true);
    assertEquals(registry.has("u1", "doc-1", 3), false);
    assertEquals(registry.has("u2", "doc-1", 2), false);

    // TTL expiration.
    now = 1_101;
    assertEquals(registry.has("u1", "doc-1", 2), false);
    assertEquals(registry.size, 0);

    // Bounded FIFO eviction.
    registry.record("u1", "d1", 1);
    registry.record("u1", "d2", 1);
    registry.record("u1", "d3", 1);
    registry.record("u1", "d4", 1);
    assertEquals(registry.size, 3);
    assertEquals(registry.has("u1", "d1", 1), false);
    assertEquals(registry.has("u1", "d4", 1), true);

    registry.record("u2", "d5", 1);
    registry.clearUser("u1");
    assertEquals(registry.has("u1", "d4", 1), false);
    assertEquals(registry.has("u2", "d5", 1), true);
});
