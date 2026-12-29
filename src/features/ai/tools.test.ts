import { test, vi } from "vitest";
import { startHttpServer } from "@internal/fs/runtime.ts";
import { assertEquals, assertExists } from "@std/assert";
import type { DatabaseStore } from "../../db/database.ts";
import { webapps } from "../../db/schema.ts";
import { DocumentsService } from "../documents/service.ts";
import { withAiTestStore } from "./test-helpers.ts";
import {
    buildToolDefinitions,
    DOC_LOOKUP_PER_ITEM_MAX_CHARS,
    DOC_LOOKUP_TOTAL_MAX_CHARS,
    executeToolCall,
    extractFallbackSearchTerms,
    type LookupDocumentItem,
    READ_DOCUMENT_DEFAULT_MAX_CHARS,
    READ_DOCUMENT_MAX_CHARS,
    type ReadDocumentResult,
} from "./tools.ts";

const TWO_USERS = [
    { id: "u1", username: "user1", displayName: "User One" },
    { id: "u2", username: "user2", displayName: "User Two" },
];

function withTwoUserStore<T>(
    fn: (store: DatabaseStore) => Promise<T>,
): Promise<T> {
    return withAiTestStore(fn, TWO_USERS);
}

test("Tools: buildToolDefinitions respects opt-in flags", () => {
    assertEquals(
        buildToolDefinitions({
            documents: false,
            apps: false,
            webSearch: false,
        })
            .length,
        0,
    );
    assertEquals(
        buildToolDefinitions({ documents: true, apps: true }).map((t) =>
            t.function.name
        ),
        ["lookup_documents", "read_document", "lookup_apps"],
    );

    const withDocuments = buildToolDefinitions({ documents: true });
    assertEquals(
        withDocuments.map((t) => t.function.name),
        ["lookup_documents", "read_document"],
    );
    assertEquals(
        withDocuments[0].function.description.includes("all the user's notes"),
        true,
    );
    assertEquals(buildToolDefinitions({ documents: true }, false).length, 0);

    const prevSearxng = process.env["SEARXNG_URL"];
    try {
        (process.env["SEARXNG_URL"] = "https://search.example.com");
        assertEquals(
            buildToolDefinitions({ webSearch: true }).map((t) =>
                t.function.name
            ),
            ["web_search", "fetch_webpage"],
        );
    } finally {
        if (prevSearxng === undefined) (delete process.env["SEARXNG_URL"]);
        else (process.env["SEARXNG_URL"] = prevSearxng);
    }
});

test("Tools: lookup_documents searches owned live documents and returns compact preview with sources", async () => {
    await withTwoUserStore(async (store) => {
        const documents = new DocumentsService(store);
        const owned = await documents.create("u1", {
            title: null,
            body: "A short plan about stellar quartz.",
            isHomeFixed: true,
        });
        await documents.create("u2", {
            title: "Another Account",
            body: "A long-form plan about stellar quartz.",
        });
        const trashed = await documents.create("u1", {
            title: "Trashed Long Document",
            body: "A long-form plan about stellar quartz.",
        });
        await documents.softDelete("u1", trashed.id, trashed.version);

        const result = await executeToolCall(
            "lookup_documents",
            { query: "stellar quartz" },
            { userId: "u1", store, allowedTools: { documents: true } },
        );

        assertEquals(result.toolName, "documents");
        const matches = result.result as LookupDocumentItem[];
        assertEquals(matches.map((item) => item.id), [owned.id]);
        assertEquals(matches[0].title, owned.displayTitle);
        assertEquals(matches[0].preview, owned.body);
        assertEquals(matches[0].charCount, owned.body.length);
        assertEquals(matches[0].truncated, false);
        assertEquals("body" in matches[0], false);
        assertEquals(result.sources, [{
            type: "document",
            documentId: owned.id,
            version: owned.version,
            start: 0,
            end: owned.body.length,
            title: owned.displayTitle,
            snippet: matches[0].snippet,
        }]);
    });
});

test("lookup_documents uses the retrieved version even when edited after search", async () => {
    await withTwoUserStore(async (store) => {
        const service = new DocumentsService(store);
        const old = await service.create("u1", {
            title: "Old plan",
            body: "obsolete quartz details",
        });
        const get = DocumentsService.prototype.get;
        const spy = vi.spyOn(DocumentsService.prototype, "get")
            .mockImplementationOnce(async (userId, id) => {
                await service.update(userId, id, {
                    version: old.version,
                    title: "Revised plan",
                    body: "new details only",
                });
                return get.call(service, userId, id);
            });
        try {
            const result = await executeToolCall(
                "lookup_documents",
                { query: "quartz" },
                { userId: "u1", store, allowedTools: { documents: true } },
            );
            const latest = await service.get("u1", old.id);
            assertEquals(latest.version, old.version + 1);
            const [match] = result.result as LookupDocumentItem[];
            assertEquals(match.preview, latest.body);
            assertEquals(match.snippet, latest.snippet);
            assertEquals(result.sources, [{
                type: "document",
                documentId: old.id,
                version: latest.version,
                start: 0,
                end: latest.body.length,
                title: latest.displayTitle,
                snippet: latest.snippet,
            }]);
        } finally {
            spy.mockRestore();
        }
    });
});

test("Tools: lookup_documents bounds per-item preview and total response budget for long notes", async () => {
    await withTwoUserStore(async (store) => {
        const documents = new DocumentsService(store);
        for (let i = 0; i < 5; i++) {
            await documents.create("u1", {
                title: `Large Note ${i}`,
                body: `nebula-${i} ` + "x".repeat(20_000),
            });
        }

        const result = await executeToolCall(
            "lookup_documents",
            { query: "nebula" },
            { userId: "u1", store, allowedTools: { documents: true } },
        );

        assertEquals(result.toolName, "documents");
        const matches = result.result as LookupDocumentItem[];
        assertEquals(matches.length, 5);

        let totalChars = 0;
        for (const item of matches) {
            assertEquals(
                item.preview.length <= DOC_LOOKUP_PER_ITEM_MAX_CHARS,
                true,
            );
            assertEquals(item.truncated, true);
            assertEquals(item.charCount > 20_000, true);
            totalChars += item.title.length + item.snippet.length +
                item.preview.length;
        }
        assertEquals(totalChars <= DOC_LOOKUP_TOTAL_MAX_CHARS, true);
    });
});

test("Tools: lookup_documents falls back to Chinese and multi-word keywords with owner isolation", async () => {
    const terms = extractFallbackSearchTerms(
        "请问我的数据库备份方案笔记在哪里",
    );
    assertEquals(terms.length > 0, true);
    assertEquals(terms.some((t) => t.includes("数据库") || t === "数据"), true);

    await withTwoUserStore(async (store) => {
        let tick = 1_000;
        const documents = new DocumentsService(store, () => (tick += 100));

        const partial = await documents.create("u1", {
            title: "日常记录",
            body: "今天整理了备份流程。",
        });
        const best = await documents.create("u1", {
            title: "数据库备份方案",
            body: "SQLite 数据库每日增量备份方案与恢复演练步骤。",
        });
        await documents.create("u2", {
            title: "数据库备份方案",
            body: "其他用户的数据库备份方案内容。",
        });
        const trashed = await documents.create("u1", {
            title: "已删除数据库备份方案",
            body: "数据库备份方案已删除。",
        });
        await documents.softDelete("u1", trashed.id, trashed.version);

        const zhRes = await executeToolCall(
            "lookup_documents",
            { query: "请问我的数据库备份方案笔记在哪里" },
            { userId: "u1", store, allowedTools: { documents: true } },
        );
        assertEquals(zhRes.toolName, "documents");
        const zhMatches = zhRes.result as LookupDocumentItem[];
        assertEquals(zhMatches.length >= 1, true);
        assertEquals(zhMatches[0].id, best.id);
        assertEquals(zhMatches.some((item) => item.id === partial.id), true);
        assertEquals(zhMatches.some((item) => item.id === trashed.id), false);
        assertEquals(
            zhMatches.every((item) =>
                item.id === best.id || item.id === partial.id
            ),
            true,
        );

        const enNote = await documents.create("u1", {
            title: "Docker Guide",
            body: "Steps for docker deployment on Linux servers.",
        });
        const enRes = await executeToolCall(
            "lookup_documents",
            { query: "please find my docker deployment checklist" },
            { userId: "u1", store, allowedTools: { documents: true } },
        );
        assertEquals(
            (enRes.result as LookupDocumentItem[]).map((item) => item.id),
            [enNote.id],
        );
    });
});

test("Tools: read_document paginates owned notes and enforces owner isolation and opt-in", async () => {
    await withTwoUserStore(async (store) => {
        const documents = new DocumentsService(store);
        const owned = await documents.create("u1", {
            title: "Long Spec",
            body: "A".repeat(4_000) + "B".repeat(4_000) + "C".repeat(1_000),
        });
        const otherUserDoc = await documents.create("u2", {
            title: "Private U2",
            body: "Top secret for u2",
        });
        const docCtx = {
            userId: "u1",
            store,
            allowedTools: { documents: true },
        };

        const page1Res = await executeToolCall(
            "read_document",
            { documentId: owned.id },
            docCtx,
        );
        assertEquals(page1Res.toolName, "documents");
        const page1 = page1Res.result as ReadDocumentResult;
        assertEquals(page1.id, owned.id);
        assertEquals(page1.title, "Long Spec");
        assertEquals(page1.offset, 0);
        assertEquals(page1.nextOffset, READ_DOCUMENT_DEFAULT_MAX_CHARS);
        assertEquals(page1.totalChars, 9_000);
        assertEquals(page1.hasMore, true);
        assertEquals(page1.content, "A".repeat(4_000));
        assertExists(page1Res.sources);
        assertEquals(page1Res.sources[0], {
            type: "document",
            documentId: owned.id,
            version: owned.version,
            start: 0,
            end: page1.nextOffset,
            title: owned.displayTitle,
            snippet: page1.content.slice(0, 200),
        });

        const page2 = (await executeToolCall(
            "read_document",
            { documentId: owned.id, offset: page1.nextOffset, maxChars: 6_000 },
            docCtx,
        )).result as ReadDocumentResult;
        assertEquals(page2.offset, 4_000);
        assertEquals(page2.nextOffset, 9_000);
        assertEquals(page2.hasMore, false);
        assertEquals(page2.content, "B".repeat(4_000) + "C".repeat(1_000));

        const hugeDoc = await documents.create("u1", {
            title: "Huge Spec",
            body: "Z".repeat(15_000),
        });
        const clamped = (await executeToolCall(
            "read_document",
            { documentId: hugeDoc.id, offset: -50, maxChars: 50_000 },
            docCtx,
        )).result as ReadDocumentResult;
        assertEquals(clamped.offset, 0);
        assertEquals(clamped.content.length, READ_DOCUMENT_MAX_CHARS);
        assertEquals(clamped.hasMore, true);

        const forbidden = await executeToolCall(
            "read_document",
            { documentId: otherUserDoc.id },
            docCtx,
        );
        assertEquals(forbidden.toolName, "documents");
        assertEquals(forbidden.result, null);
        assertExists(forbidden.error);

        const disabled = await executeToolCall(
            "read_document",
            { documentId: owned.id },
            { userId: "u1", store, allowedTools: { documents: false } },
        );
        assertEquals(disabled.result, null);
        assertEquals(disabled.error?.includes("未在当前对话中启用"), true);
    });
});

test("Tools: lookup_documents rejects disabled/missing opt-in and lookup_apps returns read-only apps", async () => {
    await withTwoUserStore(async (store) => {
        for (const allowedTools of [{ documents: false }, undefined]) {
            const result = await executeToolCall(
                "lookup_documents",
                { query: "private" },
                { userId: "u1", store, allowedTools },
            );
            assertEquals(result.toolName, "documents");
            assertEquals(result.result, null);
            assertEquals(result.error?.includes("未在当前对话中启用"), true);
        }

        await store.run((db) =>
            db.insert(webapps).values({
                id: "w1",
                userId: "u1",
                name: "GitHub",
                url: "https://github.com",
                createdAt: 100,
                updatedAt: 100,
            }).run()
        );
        const res = await executeToolCall("lookup_apps", { query: "git" }, {
            userId: "u1",
            store,
        });
        assertEquals(res.toolName, "apps");
        const list = res.result as Array<{ id: string; name: string }>;
        assertEquals(list.length, 1);
        assertEquals(list[0].name, "GitHub");
    });
});

test("Tools: fetch_webpage extracts clean text with citation and enforces SSRF and opt-in", async () => {
    await withTwoUserStore(async (store) => {
        const mockFetch: typeof fetch = () =>
            Promise.resolve(
                new Response(
                    "<html><head><title>Deno Docs</title><style>p{}</style></head><body><script>bad()</script><main><h1>Deno</h1><p>Secure runtime.</p></main></body></html>",
                    { headers: { "content-type": "text/html; charset=utf-8" } },
                ),
            );
        const baseCtx = {
            userId: "u1",
            store,
            searxngUrl: "https://search.example.com",
            fetchFn: mockFetch,
            allowDnsLookup: false,
        };

        const okRes = await executeToolCall(
            "fetch_webpage",
            { url: "https://example.com/deno" },
            { ...baseCtx, allowedTools: { webSearch: true } },
        );
        assertEquals(okRes.toolName, "webSearch");
        assertEquals(okRes.error, undefined);
        assertEquals(okRes.result, {
            url: "https://example.com/deno",
            title: "Deno Docs",
            content: "Deno\nSecure runtime.",
            charCount: 20,
            truncated: false,
        });
        assertEquals(okRes.sources, [{
            type: "web",
            title: "Deno Docs",
            url: "https://example.com/deno",
            snippet: "Deno\nSecure runtime.",
        }]);

        const ssrfRes = await executeToolCall(
            "fetch_webpage",
            { url: "http://127.0.0.1:34567/api/auth/me" },
            { ...baseCtx, allowedTools: { webSearch: true } },
        );
        assertEquals(ssrfRes.toolName, "webSearch");
        assertEquals(ssrfRes.result, null);
        assertEquals(ssrfRes.error?.includes("私有或保留 IP"), true);

        const disabledRes = await executeToolCall(
            "fetch_webpage",
            { url: "https://example.com/deno" },
            { ...baseCtx, allowedTools: { webSearch: false } },
        );
        assertEquals(disabledRes.result, null);
        assertEquals(disabledRes.error?.includes("未在当前对话中启用"), true);
    });
});

test("Tools: executeToolCall web search surfaces SearXNG HTTP failures and unreachable errors", async () => {
    await withTwoUserStore(async (store) => {
        const failServer = await startHttpServer(
            () => new Response("unavailable", { status: 503 }),
            { port: 0 },
        );
        try {
            const res = await executeToolCall(
                "web_search",
                { query: "deno runtime" },
                {
                    userId: "u1",
                    store,
                    searxngUrl: `http://127.0.0.1:${failServer.port}`,
                },
            );
            assertEquals(res.toolName, "webSearch");
            assertEquals(res.result, null);
            assertEquals(res.error, "联网搜索请求失败（状态码 503）");
        } finally {
            await failServer.shutdown();
        }

        const deadServer = await startHttpServer(
            () => new Response("ok"),
            { port: 0 },
        );
        const deadPort = deadServer.port;
        await deadServer.shutdown();
        const unreachable = await executeToolCall(
            "web_search",
            { query: "deno runtime" },
            {
                userId: "u1",
                store,
                searxngUrl: `http://127.0.0.1:${deadPort}`,
            },
        );
        assertEquals(unreachable.toolName, "webSearch");
        assertEquals(unreachable.result, null);
        assertEquals(unreachable.sources, undefined);
        assertEquals(typeof unreachable.error, "string");
    });
});
