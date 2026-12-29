import { test } from "vitest";
import { assertEquals, assertThrows } from "@std/assert";
import {
    captureDocumentWrite,
    enterDocumentReadOnly,
    exitDocumentReadOnly,
    isDocumentReadOnly,
    runDocumentWrite,
} from "./document-readonly.ts";

test("只读等待已发送请求，拒绝旧队列且不影响其他文档、账户", async () => {
    const request = Promise.withResolvers<void>();
    const queued = captureDocumentWrite("alice", "A");
    const sent = runDocumentWrite("alice", "A", () => request.promise);
    let prepared = false;
    const entering = enterDocumentReadOnly("alice", "A", async () => {
        prepared = true;
        return true;
    });
    assertEquals(queued(), false);
    assertEquals(prepared, false);
    request.resolve();
    await sent;
    assertEquals(await entering, true);
    const denied = captureDocumentWrite("alice", "A");
    try {
        assertEquals(prepared, true);
        assertEquals(isDocumentReadOnly("alice", "A"), true);
        assertEquals(captureDocumentWrite("bob", "A")(), true);
        assertEquals(captureDocumentWrite("alice", "B")(), true);
        assertThrows(
            () => runDocumentWrite("alice", "A", async () => 1),
            Error,
            "只读",
        );
    } finally {
        exitDocumentReadOnly("alice", "A");
    }
    assertEquals(queued(), false);
    assertEquals(denied(), false);
    assertEquals(captureDocumentWrite("alice", "A")(), true);
});

test("保存失败后仍可编辑", async () => {
    assertEquals(
        await enterDocumentReadOnly("bob", "B", async () => false),
        false,
    );
    assertEquals(isDocumentReadOnly("bob", "B"), false);
    assertEquals(await runDocumentWrite("bob", "B", async () => 42), 42);
});
