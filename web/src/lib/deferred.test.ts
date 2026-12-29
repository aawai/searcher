import { assertEquals, assertRejects } from "@std/assert";
import { test } from "vitest";
import { createDeferred } from "./deferred.ts";

test("createDeferred resolves and rejects independently", async () => {
    const resolved = createDeferred<string>();
    resolved.resolve("ok");
    assertEquals(await resolved.promise, "ok");

    const rejected = createDeferred<number>();
    const err = new Error("boom");
    rejected.reject(err);
    await assertRejects(() => rejected.promise, Error, "boom");
});
