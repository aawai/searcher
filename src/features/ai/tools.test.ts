import { assertEquals, assertExists } from "@std/assert";
import { DatabaseSync } from "node:sqlite";
import { DatabaseStore, openDatabase } from "../../db/database.ts";
import { migrateDatabase } from "../../db/migrate.ts";
import { users } from "../../db/schema.ts";
import { DocumentsService } from "../documents/service.ts";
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

function createInMemoryStore(): DatabaseStore {
    const native = new DatabaseSync(":memory:");
    const store = new DatabaseStore(native);
    store.migrate([
        `CREATE TABLE users (
            id TEXT PRIMARY KEY, username TEXT NOT NULL, email TEXT,
            display_name TEXT NOT NULL, password_hash TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'user', disabled INTEGER NOT NULL DEFAULT 0,
            must_change_password INTEGER NOT NULL DEFAULT 0, auth_version INTEGER NOT NULL DEFAULT 1,
            soft_deleted_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
        );`,
        `CREATE TABLE webapps (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            group_id TEXT, name TEXT NOT NULL, url TEXT NOT NULL, icon_asset_id TEXT,
            icon_source TEXT DEFAULT 'manifest',
            sort_order INTEGER NOT NULL DEFAULT 0,
            is_home_fixed INTEGER NOT NULL DEFAULT 0,
            open_mode TEXT NOT NULL DEFAULT 'same_tab', deleted_at INTEGER,
            created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
        );`,
    ]);
    return store;
}

async function createDocumentsStore(): Promise<DatabaseStore> {
    const store = openDatabase(":memory:");
    await migrateDatabase(store);
    await store.run(async (db) => {
        await db.insert(users).values([
            {
                id: "u1",
                username: "user1",
                displayName: "User One",
                passwordHash: "h1",
                createdAt: 100,
                updatedAt: 100,
            },
            {
                id: "u2",
                username: "user2",
                displayName: "User Two",
                passwordHash: "h2",
                createdAt: 100,
                updatedAt: 100,
            },
        ]);
    });
    return store;
}

Deno.test("Tools: buildToolDefinitions respects opt-in flags", () => {
    const empty = buildToolDefinitions({
        documents: false,
        apps: false,
        webSearch: false,
    });
    assertEquals(empty.length, 0);

    const withApps = buildToolDefinitions({ documents: true, apps: true });
    assertEquals(withApps.map((tool) => tool.function.name), [
        "lookup_documents",
        "read_document",
        "lookup_apps",
    ]);

    const withDocuments = buildToolDefinitions({ documents: true });
    assertEquals(withDocuments.map((tool) => tool.function.name), [
        "lookup_documents",
        "read_document",
    ]);
    assertEquals(
        withDocuments[0].function.description.includes("all the user's notes"),
        true,
    );
    assertEquals(buildToolDefinitions({ documents: true }, false).length, 0);

    const prevSearxng = Deno.env.get("SEARXNG_URL");
    try {
        Deno.env.set("SEARXNG_URL", "https://search.example.com");
        const withWeb = buildToolDefinitions({ webSearch: true });
        assertEquals(withWeb.map((tool) => tool.function.name), [
            "web_search",
            "fetch_webpage",
        ]);
    } finally {
        if (prevSearxng === undefined) {
            Deno.env.delete("SEARXNG_URL");
        } else {
            Deno.env.set("SEARXNG_URL", prevSearxng);
        }
    }
});

Deno.test("Tools: lookup_documents searches owned live documents and returns compact preview with sources", async () => {
    const store = await createDocumentsStore();
    try {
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
            {
                userId: "u1",
                store,
                allowedTools: { documents: true },
            },
        );

        assertEquals(result.toolName, "documents");
        const matches = result.result as LookupDocumentItem[];
        assertEquals(matches.map((item) => item.id), [owned.id]);
        assertEquals(matches[0].title, owned.displayTitle);
        assertEquals(matches[0].preview, owned.body);
        assertEquals(matches[0].charCount, owned.body.length);
        assertEquals(matches[0].truncated, false);
        assertEquals("body" in matches[0], false);
        assertExists(result.sources);
        assertEquals(result.sources, [{
            type: "document",
            documentId: owned.id,
            title: owned.displayTitle,
            snippet: matches[0].snippet,
        }]);
    } finally {
        await store.close();
    }
});

Deno.test("Tools: lookup_documents bounds per-item preview and total response budget for long notes", async () => {
    const store = await createDocumentsStore();
    try {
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
            {
                userId: "u1",
                store,
                allowedTools: { documents: true },
            },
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
    } finally {
        await store.close();
    }
});

Deno.test("Tools: lookup_documents falls back to Chinese and multi-word keywords with owner isolation", async () => {
    const terms = extractFallbackSearchTerms(
        "请问我的数据库备份方案笔记在哪里",
    );
    assertEquals(terms.length > 0, true);
    assertEquals(terms.some((t) => t.includes("数据库") || t === "数据"), true);

    const store = await createDocumentsStore();
    try {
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
        // Another user's exact match must never leak in fallback search.
        await documents.create("u2", {
            title: "数据库备份方案",
            body: "其他用户的数据库备份方案内容。",
        });
        // Soft-deleted note must never appear in fallback search.
        const trashed = await documents.create("u1", {
            title: "已删除数据库备份方案",
            body: "数据库备份方案已删除。",
        });
        await documents.softDelete("u1", trashed.id, trashed.version);

        const zhRes = await executeToolCall(
            "lookup_documents",
            { query: "请问我的数据库备份方案笔记在哪里" },
            {
                userId: "u1",
                store,
                allowedTools: { documents: true },
            },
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

        // Multi-word English query with filler words
        const enNote = await documents.create("u1", {
            title: "Docker Guide",
            body: "Steps for docker deployment on Linux servers.",
        });
        const enRes = await executeToolCall(
            "lookup_documents",
            { query: "please find my docker deployment checklist" },
            {
                userId: "u1",
                store,
                allowedTools: { documents: true },
            },
        );
        const enMatches = enRes.result as LookupDocumentItem[];
        assertEquals(enMatches.map((item) => item.id), [enNote.id]);
    } finally {
        await store.close();
    }
});

Deno.test("Tools: read_document paginates owned notes and enforces owner isolation and opt-in", async () => {
    const store = await createDocumentsStore();
    try {
        const documents = new DocumentsService(store);
        const body = "A".repeat(4_000) + "B".repeat(4_000) + "C".repeat(1_000);
        const owned = await documents.create("u1", {
            title: "Long Spec",
            body,
        });
        const otherUserDoc = await documents.create("u2", {
            title: "Private U2",
            body: "Top secret for u2",
        });

        // Default page (offset 0, maxChars 4000)
        const page1Res = await executeToolCall(
            "read_document",
            { documentId: owned.id },
            {
                userId: "u1",
                store,
                allowedTools: { documents: true },
            },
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
        assertEquals(page1Res.sources[0].type, "document");

        // Second page with explicit offset and maxChars
        const page2Res = await executeToolCall(
            "read_document",
            { documentId: owned.id, offset: page1.nextOffset, maxChars: 6_000 },
            {
                userId: "u1",
                store,
                allowedTools: { documents: true },
            },
        );
        const page2 = page2Res.result as ReadDocumentResult;
        assertEquals(page2.offset, 4_000);
        assertEquals(page2.nextOffset, 9_000);
        assertEquals(page2.hasMore, false);
        assertEquals(page2.content, "B".repeat(4_000) + "C".repeat(1_000));

        // Clamping maxChars > 12000
        const hugeDoc = await documents.create("u1", {
            title: "Huge Spec",
            body: "Z".repeat(15_000),
        });
        const clampedRes = await executeToolCall(
            "read_document",
            { documentId: hugeDoc.id, offset: -50, maxChars: 50_000 },
            {
                userId: "u1",
                store,
                allowedTools: { documents: true },
            },
        );
        const clamped = clampedRes.result as ReadDocumentResult;
        assertEquals(clamped.offset, 0);
        assertEquals(clamped.content.length, READ_DOCUMENT_MAX_CHARS);
        assertEquals(clamped.hasMore, true);

        // Cross-user access must fail
        const forbidden = await executeToolCall(
            "read_document",
            { documentId: otherUserDoc.id },
            {
                userId: "u1",
                store,
                allowedTools: { documents: true },
            },
        );
        assertEquals(forbidden.toolName, "documents");
        assertEquals(forbidden.result, null);
        assertExists(forbidden.error);

        // Disabled opt-in must fail
        const disabled = await executeToolCall(
            "read_document",
            { documentId: owned.id },
            {
                userId: "u1",
                store,
                allowedTools: { documents: false },
            },
        );
        assertEquals(disabled.result, null);
        assertEquals(disabled.error?.includes("未在当前对话中启用"), true);
    } finally {
        await store.close();
    }
});

Deno.test("Tools: lookup_documents rejects disabled and missing session opt-in", async () => {
    const store = createInMemoryStore();
    try {
        for (const allowedTools of [{ documents: false }, undefined]) {
            const result = await executeToolCall(
                "lookup_documents",
                { query: "private" },
                {
                    userId: "u1",
                    store,
                    allowedTools,
                },
            );
            assertEquals(result.toolName, "documents");
            assertEquals(result.result, null);
            assertEquals(
                result.error?.includes("未在当前对话中启用"),
                true,
            );
        }
    } finally {
        await store.close();
    }
});

Deno.test("Tools: executeToolCall apps lookup returns read-only apps", async () => {
    const store = createInMemoryStore();
    try {
        await store.run(async (db) => {
            await db.run(
                `INSERT INTO users (id, username, display_name, password_hash, created_at, updated_at) VALUES ('u1', 'test', 'Test', 'h', 0, 0)`,
            );
            await db.run(
                `INSERT INTO webapps (id, user_id, name, url, created_at, updated_at) VALUES ('w1', 'u1', 'GitHub', 'https://github.com', 100, 100)`,
            );
        });

        const res = await executeToolCall("lookup_apps", { query: "git" }, {
            userId: "u1",
            store,
        });

        assertEquals(res.toolName, "apps");
        const list = res.result as Array<{ id: string; name: string }>;
        assertEquals(list.length, 1);
        assertEquals(list[0].name, "GitHub");
    } finally {
        await store.close();
    }
});

Deno.test("Tools: fetch_webpage extracts clean text with citation and enforces SSRF and opt-in", async () => {
    const store = createInMemoryStore();
    try {
        const mockFetch: typeof fetch = () =>
            Promise.resolve(
                new Response(
                    "<html><head><title>Deno Docs</title><style>p{}</style></head><body><script>bad()</script><main><h1>Deno</h1><p>Secure runtime.</p></main></body></html>",
                    {
                        status: 200,
                        headers: { "content-type": "text/html; charset=utf-8" },
                    },
                ),
            );

        const okRes = await executeToolCall(
            "fetch_webpage",
            { url: "https://example.com/deno" },
            {
                userId: "u1",
                store,
                allowedTools: { webSearch: true },
                searxngUrl: "https://search.example.com",
                fetchFn: mockFetch,
                allowDnsLookup: false,
            },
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

        // SSRF blocked
        const ssrfRes = await executeToolCall(
            "fetch_webpage",
            { url: "http://127.0.0.1:34567/api/auth/me" },
            {
                userId: "u1",
                store,
                allowedTools: { webSearch: true },
                searxngUrl: "https://search.example.com",
                fetchFn: mockFetch,
                allowDnsLookup: false,
            },
        );
        assertEquals(ssrfRes.toolName, "webSearch");
        assertEquals(ssrfRes.result, null);
        assertEquals(ssrfRes.error?.includes("私有或保留 IP"), true);

        // Disabled opt-in blocked
        const disabledRes = await executeToolCall(
            "fetch_webpage",
            { url: "https://example.com/deno" },
            {
                userId: "u1",
                store,
                allowedTools: { webSearch: false },
                searxngUrl: "https://search.example.com",
                fetchFn: mockFetch,
                allowDnsLookup: false,
            },
        );
        assertEquals(disabledRes.result, null);
        assertEquals(disabledRes.error?.includes("未在当前对话中启用"), true);
    } finally {
        await store.close();
    }
});

Deno.test("Tools: executeToolCall web search surfaces SearXNG HTTP failures as tool errors", async () => {
    const store = createInMemoryStore();
    try {
        const server = Deno.serve(
            { port: 0 },
            () => new Response("unavailable", { status: 503 }),
        );
        try {
            const addr = server.addr as Deno.NetAddr;
            const res = await executeToolCall(
                "web_search",
                { query: "deno runtime" },
                {
                    userId: "u1",
                    store,
                    searxngUrl: `http://127.0.0.1:${addr.port}`,
                },
            );
            assertEquals(res.toolName, "webSearch");
            assertEquals(res.result, null);
            assertEquals(res.error, "联网搜索请求失败（状态码 503）");
        } finally {
            await server.shutdown();
        }
    } finally {
        await store.close();
    }
});

Deno.test("Tools: executeToolCall web search reports an unreachable SearXNG as a tool error", async () => {
    const store = createInMemoryStore();
    const server = Deno.serve({ port: 0 }, () => new Response("ok"));
    const addr = server.addr as Deno.NetAddr;
    await server.shutdown();
    try {
        const res = await executeToolCall(
            "web_search",
            { query: "deno runtime" },
            {
                userId: "u1",
                store,
                searxngUrl: `http://127.0.0.1:${addr.port}`,
            },
        );
        assertEquals(res.toolName, "webSearch");
        assertEquals(res.result, null);
        assertEquals(res.sources, undefined);
        assertEquals(typeof res.error, "string");
    } finally {
        await store.close();
    }
});
