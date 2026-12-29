import { test, expect } from "vitest";
import { expectOk } from "../../testing/helpers.ts";
import { openDocsHttp } from "./test-helpers.ts";

test("browser creates, receipt lookups, imports and ordinary edits require the original account", async () => {
    await using env = await openDocsHttp();
    const owner = async (index: 0 | 1) =>
        (
            await env.ok<{ user: { id: string } }>(
                "/api/auth/me",
                "GET",
                undefined,
                index,
            )
        ).user.id;
    const alice = await owner(0);
    const bob = await owner(1);
    const b = await env.createDoc({ body: "B" }, 1);
    const browser = { "sec-fetch-site": "same-origin" };
    for (const headers of [
        browser,
        { ...browser, "X-Expected-User-Id": alice },
    ]) {
        for (const [path, method, body] of [
            ["/api/documents", "POST", { body: "do not create" }],
            ["/api/document-operations/create/old-operation", "GET"],
            ["/api/documents/tasks/quick-add", "POST", { text: "old task" }],
            ["/api/documents/inbox/ensure", "POST", {}],
            ["/api/portability/documents/preview", "POST", new FormData()],
            ["/api/portability/documents/import", "POST", {}],
            ["/api/ai/artifacts", "POST", {}],
            ["/api/ai/artifacts/undo", "POST", {}],
            ["/api/ai/artifacts/mark", "POST", {}],
            ["/api/ai/artifacts/old-relation", "DELETE", {}],
            ["/api/portability/documents/old-batch", "GET"],
            ["/api/portability/documents/old-batch/old-preview", "DELETE"],
            ["/api/portability/documents/old-batch/old-preview/ready", "DELETE"],
            ["/api/portability/documents/old-batch/old-preview/stop", "DELETE"],
            [`/api/documents/${b.id}`, "GET"],
            [
                `/api/documents/${b.id}`,
                "PATCH",
                { version: b.version, body: "do not edit" },
            ],
        ] as const) {
            const response = await env.req(path, method, body, 1, headers);
            expect(response.status, path).toBe(401);
            expect(response.headers.has("set-cookie")).toBe(false);
        }
    }
    const response = await env.req(
        `/api/documents/${b.id}`,
        "GET",
        undefined,
        1,
        { ...browser, "X-Expected-User-Id": bob },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect((await expectOk<{ body: string }>(response)).body).toBe("B");
});
