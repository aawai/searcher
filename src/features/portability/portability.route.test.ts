import { test } from "vitest";
import { assertEquals, assertExists } from "@std/assert";
import * as fflate from "fflate";
import { eq } from "drizzle-orm";
import { aiConversations, aiMessages } from "../../db/ai-schema.ts";
import {
    documentAssets,
    documentNotebooks,
    documents,
    webappGroups,
    webapps,
} from "../../db/schema.ts";
import { type TestAppContext, withTestApp } from "../../testing/helpers.ts";
import { DocumentAssetStore } from "../documents/asset-store.ts";
import { parseBookmarksHtml } from "./bookmarks-html.ts";
import { AiBlobStore } from "../../internal/storage/binary-asset-store.ts";
import { insertAsset, withStagedAsset } from "../ai/asset-service.ts";
import { PortabilityService, sanitizePathSegment } from "./service.ts";
import { digest, type Manifest } from "./package.ts";
import { plan } from "./import-plan.ts";

const FIXED_NOW = 1735689600000; // 2025-01-01T00:00:00.000Z
const TS = { createdAt: FIXED_NOW, updatedAt: FIXED_NOW };

const withPortabilityApp = (
    fn: (ctx: TestAppContext, assetStore: DocumentAssetStore) => Promise<void>,
) => {
    const assetStore = new DocumentAssetStore(":memory:");
    return withTestApp((ctx) => fn(ctx, assetStore), {
        now: () => FIXED_NOW,
        documentAssets: assetStore,
    });
};

function makeBookmarkForm(
    html: string | Uint8Array,
    filename = "bookmarks.html",
): FormData {
    const form = new FormData();
    const part: BlobPart = typeof html === "string"
        ? html
        : new Uint8Array(html);
    form.append("file", new File([part], filename, { type: "text/html" }));
    return form;
}

test("sanitizePathSegment: removes traversal, illegal chars, and Windows reserved names", () => {
    const cases: Array<[string, string]> = [
        ["../../etc/passwd", "etc_passwd"],
        ['a/b\\c:d*e?f"g<h>i|j', "a_b_c_d_e_f_g_h_i_j"],
        ["CON", "CON_"],
        ["   ...   ", "fallback"],
    ];
    for (const [input, expected] of cases) {
        assertEquals(sanitizePathSegment(input, "fallback"), expected);
    }
});

test("Portability routes: require authentication (401 for guests)", async () => {
    await withPortabilityApp(async (ctx) => {
        const checks: Array<[string, string, FormData?]> = [
            ["GET", "/api/portability/export"],
            [
                "POST",
                "/api/portability/bookmarks/preview",
                makeBookmarkForm("<DL><p></DL>"),
            ],
            [
                "POST",
                "/api/portability/bookmarks/import",
                makeBookmarkForm("<DL><p></DL>"),
            ],
        ];
        for (const [method, path, body] of checks) {
            const res = await ctx.request(path, { method, body });
            assertEquals(res.status, 401, `${method} ${path}`);
        }
    });
});

test("Bookmarks preview & import: deduplicates existing/file URLs, reuses groups, ignores deleted apps, rejects invalid files", async () => {
    await withPortabilityApp(async (ctx) => {
        const alice = await ctx.seedUser("alice", { displayName: "Alice" });
        await ctx.store.run(async (db) => {
            await db.insert(webappGroups).values({
                id: "g-dev",
                userId: alice.user.id,
                name: "Dev",
                ...TS,
            }).run();
            await db.insert(webapps).values([
                {
                    id: "app-existing",
                    userId: alice.user.id,
                    name: "GitHub Existing",
                    url: "https://github.com/",
                    groupId: "g-dev",
                    ...TS,
                },
                {
                    id: "app-deleted",
                    userId: alice.user.id,
                    name: "Deleted App",
                    url: "https://deleted.example/",
                    sortOrder: 1,
                    deletedAt: FIXED_NOW,
                    ...TS,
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

        // 1. Preview does not write to DB
        const preview = await ctx.ok<{
            totalParsed: number;
            toImportCount: number;
            duplicateCount: number;
            invalidCount: number;
            existingGroups: string[];
            newGroups: string[];
        }>("/api/portability/bookmarks/preview", {
            method: "POST",
            token: alice.token,
            body: makeBookmarkForm(html),
        });
        assertEquals(preview.totalParsed, 5);
        assertEquals(preview.toImportCount, 3);
        assertEquals(preview.duplicateCount, 2);
        assertEquals(preview.invalidCount, 1);
        assertEquals(preview.existingGroups, ["Dev"]);
        assertEquals(preview.newGroups, ["Reading"]);

        // 2. Import writes new apps and groups
        const imported = await ctx.ok<Record<string, unknown>>(
            "/api/portability/bookmarks/import",
            {
                method: "POST",
                token: alice.token,
                body: makeBookmarkForm(html),
            },
        );
        assertEquals(imported, {
            importedCount: 3,
            createdGroupsCount: 1,
            duplicateCount: 2,
            invalidCount: 1,
            truncated: false,
        });

        const { groups, apps } = await ctx.store.run(async (db) => ({
            groups: await db.select().from(webappGroups)
                .where(eq(webappGroups.userId, alice.user.id)).all(),
            apps: await db.select().from(webapps)
                .where(eq(webapps.userId, alice.user.id)).all(),
        }));
        assertEquals(groups.length, 2);
        const activeApps = apps.filter((a) => a.deletedAt === null);
        assertEquals(activeApps.length, 4);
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

        // 3. Re-importing skips all as duplicates
        const second = await ctx.ok<{
            importedCount: number;
            createdGroupsCount: number;
            duplicateCount: number;
        }>("/api/portability/bookmarks/import", {
            method: "POST",
            token: alice.token,
            body: makeBookmarkForm(html),
        });
        assertEquals(second.importedCount, 0);
        assertEquals(second.createdGroupsCount, 0);
        assertEquals(second.duplicateCount, 5);

        // 4. Empty file -> 400; oversized > 5 MiB -> 413
        assertEquals(
            (await ctx.request("/api/portability/bookmarks/import", {
                method: "POST",
                token: alice.token,
                body: makeBookmarkForm(""),
            })).status,
            400,
        );
        assertEquals(
            (await ctx.request("/api/portability/bookmarks/import", {
                method: "POST",
                token: alice.token,
                body: makeBookmarkForm(
                    new Uint8Array(5 * 1024 * 1024 + 10),
                    "huge.html",
                ),
            })).status,
            413,
        );
    });
});

test("Bookmark import: strict owner isolation between users", async () => {
    await withPortabilityApp(async (ctx) => {
        const alice = await ctx.seedUser("alice", { displayName: "Alice" });
        const bob = await ctx.seedUser("bob", { displayName: "Bob" });
        const html =
            `<DL><p><DT><H3>SharedName</H3><DL><p><DT><A HREF="https://shared.example">Shared</A></DL><p></DL><p>`;

        const resA = await ctx.ok<{ importedCount: number }>(
            "/api/portability/bookmarks/import",
            {
                method: "POST",
                token: alice.token,
                body: makeBookmarkForm(html),
            },
        );
        assertEquals(resA.importedCount, 1);

        const resB = await ctx.ok<{
            importedCount: number;
            createdGroupsCount: number;
            duplicateCount: number;
        }>("/api/portability/bookmarks/import", {
            method: "POST",
            token: bob.token,
            body: makeBookmarkForm(html),
        });
        assertEquals(resB.importedCount, 1);
        assertEquals(resB.createdGroupsCount, 1);
        assertEquals(resB.duplicateCount, 0);
    });
});

test("Only personal ZIPs isolate AI files when the optional manifest is removed", async () => {
    await withPortabilityApp(async (ctx) => {
        const { token } = await ctx.seedUser("plainexport");
        const res = await ctx.request("/api/portability/export", { token });
        const files = new Map(Object.entries(
            fflate.unzipSync(new Uint8Array(await res.arrayBuffer())),
        ));
        const options = { batchId: crypto.randomUUID() };
        files.set("sources/source.md", fflate.strToU8("source"));
        files.set("conversations/chat.md", fflate.strToU8("chat"));
        assertEquals(plan(files, options).preview.warnings, [
            "没有可迁入的 Markdown 文档",
        ]);
        files.delete("documents.json");
        assertEquals(plan(files, options).preview.items, []);
        files.set("notes/A.md", fflate.strToU8("[file](../sources/source.md)"));
        const personal = plan(files, options).preview.items;
        assertEquals(personal.map((item) => item.status), ["failed"]);
        files.set("bookmarks.html", fflate.strToU8("<h1>Bookmarks</h1>"));
        assertEquals([...plan(files, options).sources.keys()].sort(), [
            "conversations/chat.md", "notes/A.md", "sources/source.md",
        ]);
    });
});

test("Portable ZIP verifies source originals against the linked version digest", async () => {
    await withPortabilityApp(async ({ store, seedUser }) => {
        const owner = (await seedUser("sourceowner")).user.id;
        const blobs = new AiBlobStore(":memory:");
        const service = new PortabilityService(store, Date.now, undefined, blobs);
        const bytes = new TextEncoder().encode("original");
        await withStagedAsset(store, blobs, bytes, "text/plain", (asset) => store.nativeTransaction((db) => {
            insertAsset(db, owner, asset, { kind: "source", id: "version" });
            db.prepare("INSERT INTO ai_spaces(id,user_id,name,created_at,updated_at) VALUES('space',?,'Space',1,1)").run(owner);
            db.prepare("INSERT INTO ai_sources(id,user_id,space_id,title,revision,current_id,updated_at) VALUES('source',?,'space','Source',1,'version',1)").run(owner);
            db.prepare("INSERT INTO ai_source_versions(id,user_id,title,kind,asset_id,digest,size,characters,gaps,extractor,created_at) VALUES('version',?,'Source','file',?,?,?,?,'[]','markdown-v1',1)")
                .run(owner, asset.id, asset.sha256, asset.size, bytes.length);
            db.exec("INSERT INTO ai_source_links(source_id,version_id,version) VALUES('source','version',1)");
        }));
        const originals = async () => Object.keys(fflate.unzipSync(await service.exportUserDataZip(owner)))
            .filter((path) => path.startsWith("sources/"));
        assertEquals((await originals()).length, 1);
        await store.nativeTransaction((db) => db.exec("UPDATE ai_source_versions SET digest='wrong'"));
        assertEquals(await originals(), []);
    });
});

test.each([null, "side"])("Portable ZIP export: packs notes with rewritten relative assets, bookmarks.html, main-branch conversations, and enforces owner isolation (active leaf: %s)", async (activeLeafMessageId) => {
    await withPortabilityApp(async (ctx, assetStore) => {
        const alice = await ctx.seedUser("alice", { displayName: "Alice" });
        const bob = await ctx.seedUser("bob", { displayName: "Bob" });
        const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
        const bobPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 9, 9, 9]);
        const ref1 = await assetStore.write("asset-alice-1", fakePng);
        const ref1b = await assetStore.write("asset-alice-2", fakePng);
        const ref2 = await assetStore.write("asset-bob-1", bobPng);

        await ctx.store.run(async (db) => {
            await db.insert(webappGroups).values({
                id: "alice-g1",
                userId: alice.user.id,
                name: "Work",
                ...TS,
            }).run();
            await db.insert(webapps).values([
                {
                    id: "alice-app1",
                    userId: alice.user.id,
                    name: "Docs",
                    url: "https://docs.example/",
                    groupId: "alice-g1",
                    ...TS,
                },
                {
                    id: "alice-app-del",
                    userId: alice.user.id,
                    name: "Deleted App",
                    url: "https://trashed.example/",
                    sortOrder: 1,
                    deletedAt: FIXED_NOW,
                    ...TS,
                },
                {
                    id: "bob-app1",
                    userId: bob.user.id,
                    name: "Bob Secret App",
                    url: "https://bob-secret.example/",
                    ...TS,
                },
            ]).run();

            await db.insert(documentNotebooks).values([
                {
                    id: "nb-root",
                    userId: alice.user.id,
                    name: "Projects",
                    ...TS,
                },
                {
                    id: "nb-sub",
                    userId: alice.user.id,
                    parentId: "nb-root",
                    name: "Q1/Plan",
                    ...TS,
                },
            ]).run();

            await db.insert(documents).values([
                {
                    id: "doc-1",
                    userId: alice.user.id,
                    notebookId: "nb-sub",
                    title: "Architecture",
                    currentBody:
                        'Diagram:\n![arch](asset://asset-alice-1)\nExternal: ![x](asset://asset-bob-1)\n\n<table><tbody><tr><td colspan="2"><img src="asset://asset-alice-2" alt="cell" width="200" /></td></tr></tbody></table>',
                    ...TS,
                },
                {
                    id: "doc-locked",
                    userId: alice.user.id,
                    title: "Private title",
                    currentBody: "Locked body",
                    isLocked: true,
                    ...TS,
                },
                {
                    id: "doc-deleted",
                    userId: alice.user.id,
                    title: "Trashed Note",
                    currentBody: "Should not appear",
                    sortOrder: 1,
                    deletedAt: FIXED_NOW,
                    ...TS,
                },
                {
                    id: "doc-bob",
                    userId: bob.user.id,
                    title: "Bob Private Note",
                    currentBody: "![secret](asset://asset-bob-1)",
                    ...TS,
                },
            ]).run();

            await db.insert(documentAssets).values([
                {
                    id: "asset-alice-1",
                    documentId: "doc-1",
                    userId: alice.user.id,
                    mimeType: "image/png",
                    byteSize: fakePng.length,
                    sha256: "abc",
                    originalName: "arch.png",
                    storageRef: ref1,
                    createdAt: FIXED_NOW,
                },
                {
                    id: "asset-alice-2",
                    documentId: "doc-1",
                    userId: alice.user.id,
                    mimeType: "image/png",
                    byteSize: fakePng.length,
                    sha256: "abc2",
                    originalName: "cell.png",
                    storageRef: ref1b,
                    createdAt: FIXED_NOW,
                },
                {
                    id: "asset-bob-1",
                    documentId: "doc-bob",
                    userId: bob.user.id,
                    mimeType: "image/png",
                    byteSize: bobPng.length,
                    sha256: "def",
                    originalName: "bob.png",
                    storageRef: ref2,
                    createdAt: FIXED_NOW,
                },
            ]).run();

            await db.insert(aiConversations).values([
                {
                    id: "conv-main",
                    userId: alice.user.id,
                    title: "Design Chat",
                    activeLeafMessageId,
                    ...TS,
                },
                {
                    id: "empty-main",
                    userId: alice.user.id,
                    title: "No main",
                    ...TS,
                },
                {
                    id: "conv-temp",
                    userId: alice.user.id,
                    title: "Temporary Chat",
                    historyEnabled: false,
                    ...TS,
                },
                {
                    id: "conv-del",
                    userId: alice.user.id,
                    title: "Deleted Chat",
                    deletedAt: FIXED_NOW,
                    ...TS,
                },
                {
                    id: "conv-bob",
                    userId: bob.user.id,
                    title: "Bob Secret Chat",
                    ...TS,
                },
            ]).run();

            await db.insert(aiMessages).values([
                {
                    id: "m-root",
                    conversationId: "conv-main",
                    role: "user",
                    content: "Hello AI",
                    partsJson: JSON.stringify([
                        { type: "attachment", id: "x".repeat(79) + "𠮷", mimeType: "text/csv", data: "unicode" },
                        { type: "attachment", id: "code", name: "demo.ts", mimeType: "text/typescript", data: "let x: number" },
                        { type: "attachment", id: "script", name: "demo.mjs", mimeType: "application/javascript", data: "export {}" },
                        { type: "attachment", id: "style", name: "demo.css", mimeType: "text/css", data: "body {}" },
                        { type: "attachment", id: "extract", name: "report.pdf", mimeType: "text/markdown", data: "# Extract" },
                        { type: "attachment", id: "note", mimeType: "text/markdown", data: "# 你好" },
                        { type: "attachment", id: "../NOTE", mimeType: "text/markdown", data: "second" },
                        { type: "attachment", id: "table", mimeType: "text/csv", data: "列,值\n1,2" },
                        { type: "attachment", id: "unheld", mimeType: "image/png", data: "data:image/png;base64,AA==" },
                    ]),
                    createdAt: FIXED_NOW,
                },
                {
                    id: "m-alt-2",
                    conversationId: "conv-main",
                    parentMessageId: "m-root",
                    role: "assistant",
                    content: "OLD BRANCH REPLY",
                    createdAt: FIXED_NOW + 1,
                },
                {
                    id: "m-main-2",
                    conversationId: "conv-main",
                    parentMessageId: "m-root",
                    role: "assistant",
                    content: "ACTIVE BRANCH REPLY",
                    createdAt: FIXED_NOW + 2,
                },
                {
                    id: "side", conversationId: "conv-main", role: "assistant",
                    sideThreadId: "thread", content: "SIDE", createdAt: FIXED_NOW + 3,
                },
                {
                    id: "pending", conversationId: "conv-main", role: "assistant",
                    status: "streaming", content: "PENDING", createdAt: FIXED_NOW + 4,
                },
                {
                    id: "system", conversationId: "empty-main", role: "system",
                    content: "SECRET", createdAt: FIXED_NOW,
                },
                {
                    id: "m-bob",
                    conversationId: "conv-bob",
                    role: "user",
                    content: "Bob Secret Message",
                    createdAt: FIXED_NOW,
                },
            ]).run();
        });

        const exportRes = await ctx.request("/api/portability/export", {
            token: alice.token,
        });
        assertEquals(exportRes.status, 200);
        assertEquals(exportRes.headers.get("content-type"), "application/zip");
        assertEquals(
            exportRes.headers.get("content-disposition"),
            'attachment; filename="searcher-data-2025-01-01.zip"',
        );

        const files = fflate.unzipSync(
            new Uint8Array(await exportRes.arrayBuffer()),
        );
        assertEquals(exportRes.headers.get("X-Missing-Assets"), "1");
        const manifest: Manifest = JSON.parse(
            new TextDecoder().decode(files["documents.json"]),
        );
        assertEquals(manifest.documents.map((doc) => doc.title), ["Architecture"]);
        assertEquals(manifest.documents[0].unresolved, 1);
        const first = digest("asset:asset-alice-1");
        const second = digest("asset:asset-alice-2");
        assertEquals(Object.keys(files).sort(), [
            "bookmarks.html",
            "conversations/Design Chat.md",
            "conversations/No main.md",
            "conversations/assets/NOTE (2).md",
            "conversations/assets/demo.css",
            "conversations/assets/demo.mjs",
            "conversations/assets/demo.ts",
            "conversations/assets/note.md",
            "conversations/assets/report.pdf.md",
            "conversations/assets/table.csv",
            "conversations/assets/" + "x".repeat(79) + ".csv",
            "documents.json",
            "notes/Projects/Q1_Plan/Architecture.md",
            ...[first, second].sort().map((id) =>
                `notes/Projects/Q1_Plan/assets/${id}.png`
            ),
        ]);

        const decoder = new TextDecoder();
        const bookmarksHtml = decoder.decode(files["bookmarks.html"]);
        assertEquals(parseBookmarksHtml(bookmarksHtml).items, [
            { name: "Docs", url: "https://docs.example/", folder: "Work" },
        ]);
        assertEquals(bookmarksHtml.includes("bob-secret"), false);
        assertEquals(bookmarksHtml.includes("trashed.example"), false);

        const noteMd = decoder.decode(
            files["notes/Projects/Q1_Plan/Architecture.md"],
        );
        assertEquals(noteMd.includes("# Architecture"), true);
        assertEquals(
            noteMd.includes(`![arch](./assets/${first}.png)`),
            true,
        );
        assertEquals(
            noteMd.includes(`src="./assets/${second}.png"`),
            true,
        );
        assertEquals(noteMd.includes("asset-bob-1"), false);
        assertEquals(
            files[`notes/Projects/Q1_Plan/assets/${first}.png`],
            fakePng,
        );
        assertEquals(
            files[`notes/Projects/Q1_Plan/assets/${second}.png`],
            fakePng,
        );

        const convMd = decoder.decode(files["conversations/Design Chat.md"]);
        assertEquals(convMd.includes("# Design Chat"), true);
        assertEquals(convMd.includes("x".repeat(79) + ".csv"), true);
        assertEquals(decoder.decode(files["conversations/No main.md"]).trim(), "# No main");
        assertEquals(/SIDE|PENDING/.test(convMd), false);
        assertEquals(convMd.includes("Hello AI"), true);
        for (const name of ["demo.ts", "demo.mjs", "demo.css"]) {
            assertEquals(convMd.includes(`[附件](<assets/${name}>)`), true);
        }
        assertEquals(convMd.includes("[附件](<assets/report.pdf.md>)"), true);
        assertEquals(decoder.decode(files["conversations/assets/report.pdf.md"]), "# Extract");
        assertEquals(convMd.includes("[附件](<assets/note.md>)"), true);
        assertEquals(convMd.includes("[附件](<assets/NOTE%20(2).md>)"), true);
        assertEquals(decoder.decode(files["conversations/assets/NOTE (2).md"]), "second");
        assertEquals(convMd.includes("[附件](<assets/table.csv>)"), true);
        assertEquals(decoder.decode(files["conversations/assets/note.md"]), "# 你好");
        assertEquals(decoder.decode(files["conversations/assets/table.csv"]), "列,值\n1,2");
        assertEquals(convMd.includes("ACTIVE BRANCH REPLY"), true);
        assertEquals(convMd.includes("OLD BRANCH REPLY"), false);
        assertEquals(convMd.includes("Bob Secret"), false);
    });
});

test("Portable ZIP export: packs fs-backed referenced and unreferenced document attachments with original extensions", async () => {
    await withTestApp(async (ctx) => {
        const alice = await ctx.seedUser("alice_att", {
            displayName: "Alice Att",
        });
        const docRes = await ctx.ok<{ id: string; version: number }>(
            "/api/documents",
            { method: "POST", token: alice.token, body: { title: "Specs" } },
        );
        const pdfBytes = new TextEncoder().encode("%PDF-1.7\nspec\n");
        const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
        const upload = async (bytes: Uint8Array<ArrayBuffer>, name: string, type: string) => {
            const form = new FormData();
            form.set("file", new File([bytes], name, { type }));
            return await ctx.ok<{ assetId: string }>(`/api/documents/${docRes.id}/assets`, {
                method: "POST",
                token: alice.token,
                body: form,
            });
        };
        const pdf = await upload(pdfBytes, "design.pdf", "application/pdf");
        const archive = await upload(zipBytes, "assets.zip", "application/zip");
        const old = await upload(pdfBytes, "old.pdf", "application/pdf");
        const oldVersion = await ctx.ok<{ version: number }>(
            `/api/documents/${docRes.id}`,
            {
                method: "PATCH",
                token: alice.token,
                body: {
                    version: docRes.version,
                    origin: "manual",
                    body: `[old.pdf](asset://${old.assetId})`,
                },
            },
        );
        await ctx.ok(`/api/documents/${docRes.id}`, {
            method: "PATCH",
            token: alice.token,
            body: {
                version: oldVersion.version,
                body: `[design.pdf](asset://${pdf.assetId} "attachment")`,
            },
        });
        const removed = await ctx.ok<{ retained: boolean }>(
            `/api/documents/${docRes.id}/assets/${old.assetId}`,
            {
                method: "DELETE",
                token: alice.token,
            },
        );
        assertEquals(removed.retained, true);

        const exportRes = await ctx.request("/api/portability/export", {
            token: alice.token,
        });
        assertEquals(exportRes.status, 200);
        const files = fflate.unzipSync(new Uint8Array(await exportRes.arrayBuffer()));
        const pdfName = digest(`asset:${pdf.assetId}`);
        const zipName = digest(`asset:${archive.assetId}`);
        assertEquals(Object.keys(files).filter((p) => p.startsWith("notes/assets/")).length, 2);
        assertEquals(files[`notes/assets/${pdfName}.pdf`], pdfBytes);
        assertEquals(files[`notes/assets/${zipName}.zip`], zipBytes);

        const md = new TextDecoder().decode(files["notes/Specs.md"]);
        assertEquals(
            md.includes(`[design.pdf](./assets/${pdfName}.pdf "attachment")`),
            true,
        );
        assertEquals(md.includes("## 附件"), true);
        assertEquals(
            md.includes(`- [assets.zip](./assets/${zipName}.zip)`),
            true,
        );
    });
});
