import { assertEquals, assertExists } from "@std/assert";
import * as fflate from "fflate";
import { openDatabase } from "../../db/database.ts";
import { migrateDatabase } from "../../db/migrate.ts";
import { aiConversations, aiMessages } from "../../db/ai-schema.ts";
import {
    documentAssets,
    documentNotebooks,
    documents,
    webappGroups,
    webapps,
} from "../../db/schema.ts";
import { eq } from "drizzle-orm";
import { AuthService, SESSION_COOKIE_NAME } from "../auth/service.ts";
import { createApp } from "../../app.ts";
import { parseBookmarksHtml } from "./bookmarks-html.ts";
import { sanitizePathSegment } from "./service.ts";

const ORIGIN = "http://localhost:8000";

interface TestUser {
    id: string;
    cookie: string;
}

async function setupTestContext() {
    const tempDir = await Deno.makeTempDir({ prefix: "portability_test_" });
    await Deno.writeTextFile(
        `${tempDir}/index.html`,
        "<!doctype html><html><body>ok</body></html>",
    );

    const store = openDatabase(":memory:");
    await migrateDatabase(store);
    const fixedNow = 1735689600000; // 2025-01-01T00:00:00.000Z
    const auth = new AuthService({ store, origin: ORIGIN });
    const app = createApp(
        { store, auth, origin: ORIGIN, now: () => fixedNow },
        { frontendPath: tempDir },
    );

    async function registerUser(
        username: string,
        displayName: string,
    ): Promise<TestUser> {
        const res = await app.request(`${ORIGIN}/api/auth/register`, {
            method: "POST",
            headers: {
                origin: ORIGIN,
                "content-type": "application/json",
            },
            body: JSON.stringify({
                username,
                displayName,
                password: "Password123456!",
            }),
        });
        assertEquals(res.status, 200);
        const body = await res.json();
        const setCookie = res.headers.get("set-cookie") ?? "";
        const cookieMatch = setCookie.match(
            new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`),
        );
        const token = cookieMatch ? cookieMatch[1] : "";
        return {
            id: body.data.user.id as string,
            cookie: `${SESSION_COOKIE_NAME}=${token}`,
        };
    }

    return {
        app,
        store,
        registerUser,
        cleanup: async () => {
            await store.close();
            await Deno.remove(tempDir, { recursive: true });
        },
    };
}

function makeBookmarkForm(
    html: string,
    extra?: Record<string, string>,
): FormData {
    const form = new FormData();
    form.append(
        "file",
        new File([html], "bookmarks.html", { type: "text/html" }),
    );
    if (extra) {
        for (const [k, v] of Object.entries(extra)) {
            form.append(k, v);
        }
    }
    return form;
}

Deno.test("sanitizePathSegment: removes traversal, illegal chars, and Windows reserved names", () => {
    assertEquals(
        sanitizePathSegment("../../etc/passwd", "fallback"),
        "etc_passwd",
    );
    assertEquals(
        sanitizePathSegment('a/b\\c:d*e?f"g<h>i|j', "fallback"),
        "a_b_c_d_e_f_g_h_i_j",
    );
    assertEquals(sanitizePathSegment("CON", "fallback"), "CON_");
    assertEquals(sanitizePathSegment("   ...   ", "fallback"), "fallback");
});

Deno.test("Portability routes: require authentication (401 for guests)", async () => {
    const ctx = await setupTestContext();
    try {
        const exportRes = await ctx.app.request(
            `${ORIGIN}/api/portability/export`,
            { method: "GET" },
        );
        assertEquals(exportRes.status, 401);

        const previewRes = await ctx.app.request(
            `${ORIGIN}/api/portability/bookmarks/preview`,
            {
                method: "POST",
                headers: { origin: ORIGIN },
                body: makeBookmarkForm("<DL><p></DL>"),
            },
        );
        assertEquals(previewRes.status, 401);

        const importRes = await ctx.app.request(
            `${ORIGIN}/api/portability/bookmarks/import`,
            {
                method: "POST",
                headers: { origin: ORIGIN },
                body: makeBookmarkForm("<DL><p></DL>"),
            },
        );
        assertEquals(importRes.status, 401);
    } finally {
        await ctx.cleanup();
    }
});

Deno.test("Bookmarks preview & import: deduplicates existing/file URLs, reuses groups, ignores deleted apps, rejects invalid files", async () => {
    const ctx = await setupTestContext();
    try {
        const alice = await ctx.registerUser("alice", "Alice");
        const now = 1735689600000;

        // Seed an existing group "Dev", an active app, and a soft-deleted app
        await ctx.store.run(async (db) => {
            await db.insert(webappGroups).values({
                id: "g-dev",
                userId: alice.id,
                name: "Dev",
                sortOrder: 0,
                isHomeFixed: false,
                folderSize: "small",
                createdAt: now,
                updatedAt: now,
            }).run();

            await db.insert(webapps).values([
                {
                    id: "app-existing",
                    userId: alice.id,
                    name: "GitHub Existing",
                    url: "https://github.com/",
                    groupId: "g-dev",
                    iconAssetId: null,
                    iconSource: "website",
                    sortOrder: 0,
                    isHomeFixed: false,
                    openMode: "global",
                    deletedAt: null,
                    createdAt: now,
                    updatedAt: now,
                },
                {
                    id: "app-deleted",
                    userId: alice.id,
                    name: "Deleted App",
                    url: "https://deleted.example/",
                    groupId: null,
                    iconAssetId: null,
                    iconSource: "website",
                    sortOrder: 1,
                    isHomeFixed: false,
                    openMode: "global",
                    deletedAt: now,
                    createdAt: now,
                    updatedAt: now,
                },
            ]).run();
        });

        const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
    <DT><H3>Dev</H3>
    <DL><p>
        <DT><A HREF="https://github.com">GitHub Dup</A>
        <DT><A HREF="https://deno.com">Deno</A>
        <DT><A HREF="https://deno.com/">Deno Duplicate In File</A>
    </DL><p>
    <DT><H3>Reading</H3>
    <DL><p>
        <DT><A HREF="https://deleted.example">Restored By Import</A>
        <DT><A HREF="javascript:alert(1)">Bad XSS</A>
    </DL><p>
    <DT><A HREF="https://root.example">Root</A>
</DL><p>`;

        // 1. Preview should not write to DB
        const previewRes = await ctx.app.request(
            `${ORIGIN}/api/portability/bookmarks/preview`,
            {
                method: "POST",
                headers: { origin: ORIGIN, cookie: alice.cookie },
                body: makeBookmarkForm(html),
            },
        );
        assertEquals(previewRes.status, 200);
        const previewJson = await previewRes.json();
        assertEquals(previewJson.data.totalParsed, 5);
        assertEquals(previewJson.data.toImportCount, 3);
        assertEquals(previewJson.data.duplicateCount, 2);
        assertEquals(previewJson.data.invalidCount, 1);
        assertEquals(previewJson.data.existingGroups, ["Dev"]);
        assertEquals(previewJson.data.newGroups, ["Reading"]);

        // 2. Import writes new apps and groups
        const importRes = await ctx.app.request(
            `${ORIGIN}/api/portability/bookmarks/import`,
            {
                method: "POST",
                headers: { origin: ORIGIN, cookie: alice.cookie },
                body: makeBookmarkForm(html),
            },
        );
        assertEquals(importRes.status, 200);
        const importJson = await importRes.json();
        assertEquals(importJson.data, {
            importedCount: 3,
            createdGroupsCount: 1,
            duplicateCount: 2,
            invalidCount: 1,
            truncated: false,
        });

        // Verify DB state
        const { groups, apps } = await ctx.store.run(async (db) => {
            const g = await db.select().from(webappGroups).where(
                eq(webappGroups.userId, alice.id),
            ).all();
            const a = await db.select().from(webapps).where(
                eq(webapps.userId, alice.id),
            ).all();
            return { groups: g, apps: a };
        });

        assertEquals(groups.length, 2);
        const activeApps = apps.filter((a) => a.deletedAt === null);
        assertEquals(activeApps.length, 4); // 1 existing + 3 imported
        assertEquals(
            activeApps.find((a) => a.url === "https://deno.com/")?.groupId,
            "g-dev",
        );
        const readingGroup = groups.find((g) => g.name === "Reading");
        assertExists(readingGroup);
        assertEquals(
            activeApps.find((a) => a.url === "https://deleted.example/")
                ?.groupId,
            readingGroup.id,
        );
        assertEquals(
            activeApps.find((a) => a.url === "https://root.example/")?.groupId,
            null,
        );

        // 3. Re-importing same file should skip all as duplicates
        const secondImportRes = await ctx.app.request(
            `${ORIGIN}/api/portability/bookmarks/import`,
            {
                method: "POST",
                headers: { origin: ORIGIN, cookie: alice.cookie },
                body: makeBookmarkForm(html),
            },
        );
        assertEquals(secondImportRes.status, 200);
        const secondJson = await secondImportRes.json();
        assertEquals(secondJson.data.importedCount, 0);
        assertEquals(secondJson.data.createdGroupsCount, 0);
        assertEquals(secondJson.data.duplicateCount, 5);

        // 4. Empty file returns 400
        const emptyRes = await ctx.app.request(
            `${ORIGIN}/api/portability/bookmarks/import`,
            {
                method: "POST",
                headers: { origin: ORIGIN, cookie: alice.cookie },
                body: makeBookmarkForm(""),
            },
        );
        assertEquals(emptyRes.status, 400);

        // 5. Oversized > 5 MiB file returns 413
        const bigForm = new FormData();
        bigForm.append(
            "file",
            new File(
                [new Uint8Array(5 * 1024 * 1024 + 10)],
                "huge.html",
                { type: "text/html" },
            ),
        );
        const bigRes = await ctx.app.request(
            `${ORIGIN}/api/portability/bookmarks/import`,
            {
                method: "POST",
                headers: { origin: ORIGIN, cookie: alice.cookie },
                body: bigForm,
            },
        );
        assertEquals(bigRes.status, 413);
    } finally {
        await ctx.cleanup();
    }
});

Deno.test("Bookmark import: strict owner isolation between users", async () => {
    const ctx = await setupTestContext();
    try {
        const alice = await ctx.registerUser("alice", "Alice");
        const bob = await ctx.registerUser("bob", "Bob");

        const html =
            `<DL><p><DT><H3>SharedName</H3><DL><p><DT><A HREF="https://shared.example">Shared</A></DL><p></DL><p>`;

        const resA = await ctx.app.request(
            `${ORIGIN}/api/portability/bookmarks/import`,
            {
                method: "POST",
                headers: { origin: ORIGIN, cookie: alice.cookie },
                body: makeBookmarkForm(html),
            },
        );
        assertEquals(resA.status, 200);
        assertEquals((await resA.json()).data.importedCount, 1);

        // Bob imports the exact same file: must NOT be treated as duplicate of Alice's data
        const resB = await ctx.app.request(
            `${ORIGIN}/api/portability/bookmarks/import`,
            {
                method: "POST",
                headers: { origin: ORIGIN, cookie: bob.cookie },
                body: makeBookmarkForm(html),
            },
        );
        assertEquals(resB.status, 200);
        const bodyB = await resB.json();
        assertEquals(bodyB.data.importedCount, 1);
        assertEquals(bodyB.data.createdGroupsCount, 1);
        assertEquals(bodyB.data.duplicateCount, 0);
    } finally {
        await ctx.cleanup();
    }
});

Deno.test("Portable ZIP export: packs notes with rewritten relative assets, bookmarks.html, main-branch conversations, and enforces owner isolation", async () => {
    const ctx = await setupTestContext();
    try {
        const alice = await ctx.registerUser("alice", "Alice");
        const bob = await ctx.registerUser("bob", "Bob");
        const now = 1735689600000;
        const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
        const bobPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 9, 9, 9]);

        await ctx.store.run(async (db) => {
            // Alice's webapps & groups
            await db.insert(webappGroups).values({
                id: "alice-g1",
                userId: alice.id,
                name: "Work",
                sortOrder: 0,
                isHomeFixed: false,
                folderSize: "small",
                createdAt: now,
                updatedAt: now,
            }).run();
            await db.insert(webapps).values([
                {
                    id: "alice-app1",
                    userId: alice.id,
                    name: "Docs",
                    url: "https://docs.example/",
                    groupId: "alice-g1",
                    iconAssetId: null,
                    iconSource: "website",
                    sortOrder: 0,
                    isHomeFixed: false,
                    openMode: "global",
                    deletedAt: null,
                    createdAt: now,
                    updatedAt: now,
                },
                {
                    id: "alice-app-del",
                    userId: alice.id,
                    name: "Deleted App",
                    url: "https://trashed.example/",
                    groupId: null,
                    iconAssetId: null,
                    iconSource: "website",
                    sortOrder: 1,
                    isHomeFixed: false,
                    openMode: "global",
                    deletedAt: now,
                    createdAt: now,
                    updatedAt: now,
                },
            ]).run();

            // Bob's webapp (must NOT leak into Alice's export)
            await db.insert(webapps).values({
                id: "bob-app1",
                userId: bob.id,
                name: "Bob Secret App",
                url: "https://bob-secret.example/",
                groupId: null,
                iconAssetId: null,
                iconSource: "website",
                sortOrder: 0,
                isHomeFixed: false,
                openMode: "global",
                deletedAt: null,
                createdAt: now,
                updatedAt: now,
            }).run();

            // Alice's 2-level notebooks & documents + asset
            await db.insert(documentNotebooks).values([
                {
                    id: "nb-root",
                    userId: alice.id,
                    parentId: null,
                    name: "Projects",
                    sortOrder: 0,
                    createdAt: now,
                    updatedAt: now,
                },
                {
                    id: "nb-sub",
                    userId: alice.id,
                    parentId: "nb-root",
                    name: "Q1/Plan",
                    sortOrder: 0,
                    createdAt: now,
                    updatedAt: now,
                },
            ]).run();

            await db.insert(documents).values([
                {
                    id: "doc-1",
                    userId: alice.id,
                    notebookId: "nb-sub",
                    title: "Architecture",
                    currentBody:
                        "Diagram:\n![arch](asset://asset-alice-1)\nExternal: ![x](asset://asset-bob-1)",
                    currentVersion: 1,
                    isFavorite: false,
                    isHomeFixed: false,
                    homeSortOrder: 0,
                    sortOrder: 0,
                    lastOpenedAt: null,
                    deletedAt: null,
                    createdAt: now,
                    updatedAt: now,
                },
                {
                    id: "doc-deleted",
                    userId: alice.id,
                    notebookId: null,
                    title: "Trashed Note",
                    currentBody: "Should not appear",
                    currentVersion: 1,
                    isFavorite: false,
                    isHomeFixed: false,
                    homeSortOrder: 0,
                    sortOrder: 1,
                    lastOpenedAt: null,
                    deletedAt: now,
                    createdAt: now,
                    updatedAt: now,
                },
                {
                    id: "doc-bob",
                    userId: bob.id,
                    notebookId: null,
                    title: "Bob Private Note",
                    currentBody: "![secret](asset://asset-bob-1)",
                    currentVersion: 1,
                    isFavorite: false,
                    isHomeFixed: false,
                    homeSortOrder: 0,
                    sortOrder: 0,
                    lastOpenedAt: null,
                    deletedAt: null,
                    createdAt: now,
                    updatedAt: now,
                },
            ]).run();

            await db.insert(documentAssets).values([
                {
                    id: "asset-alice-1",
                    documentId: "doc-1",
                    userId: alice.id,
                    mimeType: "image/png",
                    byteSize: fakePng.length,
                    sha256: "abc",
                    originalName: "arch.png",
                    storageRef: "ref-1",
                    data: fakePng as unknown as Buffer,
                    createdAt: now,
                },
                {
                    id: "asset-bob-1",
                    documentId: "doc-bob",
                    userId: bob.id,
                    mimeType: "image/png",
                    byteSize: bobPng.length,
                    sha256: "def",
                    originalName: "bob.png",
                    storageRef: "ref-2",
                    data: bobPng as unknown as Buffer,
                    createdAt: now,
                },
            ]).run();

            // Alice's AI conversations: 1 active with branches, 1 temporary (historyEnabled=false), 1 deleted
            await db.insert(aiConversations).values([
                {
                    id: "conv-main",
                    userId: alice.id,
                    title: "Design Chat",
                    historyEnabled: true,
                    temporaryDeletePending: false,
                    activeLeafMessageId: "m-main-2",
                    systemInstruction: null,
                    deletedAt: null,
                    createdAt: now,
                    updatedAt: now,
                },
                {
                    id: "conv-temp",
                    userId: alice.id,
                    title: "Temporary Chat",
                    historyEnabled: false,
                    temporaryDeletePending: false,
                    activeLeafMessageId: null,
                    systemInstruction: null,
                    deletedAt: null,
                    createdAt: now,
                    updatedAt: now,
                },
                {
                    id: "conv-del",
                    userId: alice.id,
                    title: "Deleted Chat",
                    historyEnabled: true,
                    temporaryDeletePending: false,
                    activeLeafMessageId: null,
                    systemInstruction: null,
                    deletedAt: now,
                    createdAt: now,
                    updatedAt: now,
                },
                {
                    id: "conv-bob",
                    userId: bob.id,
                    title: "Bob Secret Chat",
                    historyEnabled: true,
                    temporaryDeletePending: false,
                    activeLeafMessageId: null,
                    systemInstruction: null,
                    deletedAt: null,
                    createdAt: now,
                    updatedAt: now,
                },
            ]).run();

            await db.insert(aiMessages).values([
                {
                    id: "m-root",
                    conversationId: "conv-main",
                    parentMessageId: null,
                    role: "user",
                    content: "Hello AI",
                    providerId: null,
                    modelId: null,
                    status: "complete",
                    variantGroupId: null,
                    inputTokens: null,
                    outputTokens: null,
                    partsJson: null,
                    createdAt: now,
                },
                {
                    id: "m-alt-2",
                    conversationId: "conv-main",
                    parentMessageId: "m-root",
                    role: "assistant",
                    content: "OLD BRANCH REPLY",
                    providerId: null,
                    modelId: null,
                    status: "complete",
                    variantGroupId: null,
                    inputTokens: null,
                    outputTokens: null,
                    partsJson: null,
                    createdAt: now + 1,
                },
                {
                    id: "m-main-2",
                    conversationId: "conv-main",
                    parentMessageId: "m-root",
                    role: "assistant",
                    content: "ACTIVE BRANCH REPLY",
                    providerId: null,
                    modelId: null,
                    status: "complete",
                    variantGroupId: null,
                    inputTokens: null,
                    outputTokens: null,
                    partsJson: null,
                    createdAt: now + 2,
                },
                {
                    id: "m-bob",
                    conversationId: "conv-bob",
                    parentMessageId: null,
                    role: "user",
                    content: "Bob Secret Message",
                    providerId: null,
                    modelId: null,
                    status: "complete",
                    variantGroupId: null,
                    inputTokens: null,
                    outputTokens: null,
                    partsJson: null,
                    createdAt: now,
                },
            ]).run();
        });

        const exportRes = await ctx.app.request(
            `${ORIGIN}/api/portability/export`,
            {
                method: "GET",
                headers: { cookie: alice.cookie },
            },
        );
        assertEquals(exportRes.status, 200);
        assertEquals(exportRes.headers.get("content-type"), "application/zip");
        assertEquals(
            exportRes.headers.get("content-disposition"),
            'attachment; filename="searcher-data-2025-01-01.zip"',
        );

        const zipBytes = new Uint8Array(await exportRes.arrayBuffer());
        const files = fflate.unzipSync(zipBytes);
        const fileNames = Object.keys(files).sort();

        assertEquals(fileNames, [
            "bookmarks.html",
            "conversations/Design Chat.md",
            "notes/Projects/Q1_Plan/Architecture.md",
            "notes/Projects/Q1_Plan/assets/asset-alice-1.png",
        ]);

        const decoder = new TextDecoder();

        // Check bookmarks.html
        const bookmarksHtml = decoder.decode(files["bookmarks.html"]);
        const parsedBookmarks = parseBookmarksHtml(bookmarksHtml);
        assertEquals(parsedBookmarks.items, [
            { name: "Docs", url: "https://docs.example/", folder: "Work" },
        ]);
        assertEquals(bookmarksHtml.includes("bob-secret"), false);
        assertEquals(bookmarksHtml.includes("trashed.example"), false);

        // Check note markdown & rewritten relative image path (and Bob's asset NOT rewritten/leaked)
        const noteMd = decoder.decode(
            files["notes/Projects/Q1_Plan/Architecture.md"],
        );
        assertEquals(noteMd.includes("# Architecture"), true);
        assertEquals(
            noteMd.includes("![arch](./assets/asset-alice-1.png)"),
            true,
        );
        assertEquals(
            noteMd.includes("![x](asset://asset-bob-1)"),
            true,
        );
        assertEquals(
            files["notes/Projects/Q1_Plan/assets/asset-alice-1.png"],
            fakePng,
        );

        // Check AI conversation markdown (main branch only)
        const convMd = decoder.decode(files["conversations/Design Chat.md"]);
        assertEquals(convMd.includes("# Design Chat"), true);
        assertEquals(convMd.includes("Hello AI"), true);
        assertEquals(convMd.includes("ACTIVE BRANCH REPLY"), true);
        assertEquals(convMd.includes("OLD BRANCH REPLY"), false);
        assertEquals(convMd.includes("Bob Secret"), false);
    } finally {
        await ctx.cleanup();
    }
});
