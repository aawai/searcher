import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import type { DocumentPageDto } from "@shared/documents.ts";
import type { PersonalSearchDto } from "@shared/personal-search.ts";
import { openDocsHttp } from "./test-helpers.ts";

test("document search filters before paging and rejects cross-scope cursors", async () => {
    await using env = await openDocsHttp();
    const folder = await env.createNb("甲");
    const child = await env.createNb("乙", folder.id);
    const input = { title: "合同", body: "#年度 违约金", isFavorite: true };
    const parent = await env.createDoc({ ...input, notebookId: folder.id });
    const nested = await env.createDoc({ ...input, notebookId: child.id });
    await env.createDoc({ ...input, notebookId: folder.id, isFavorite: false });
    await env.createDoc({ ...input, notebookId: folder.id, body: "违约金" });
    await env.createDoc(input);
    await env.createDoc(input, 1);
    const base = `/api/documents/search?q=违约金&limit=1&favorite=1&tag=年度&notebookId=${folder.id}`;
    assertEquals(await env.listIds(base), [parent.id]);
    assertEquals(await env.listIds(base, 1), []);
    const path = `${base}&descendants=1`;
    const first = await env.ok<DocumentPageDto>(path);
    assert(first.nextCursor);
    assertEquals(first.total, 2);
    const cursor = `&cursor=${encodeURIComponent(first.nextCursor)}`;
    const last = await env.ok<DocumentPageDto>(path + cursor);
    assertEquals(last.nextCursor, null);
    assertEquals(
        [...first.items, ...last.items].map((row) => row.id).sort(),
        [parent.id, nested.id].sort(),
    );
    assertEquals(await env.status(base + cursor), 400);
    assertEquals(await env.status(path + cursor + "&sort=updated"), 400);
    assertEquals(await env.status(path + cursor, "GET", undefined, 1), 400);
    await env.deleteDoc(nested);
    assertEquals(await env.listIds(path), [parent.id]);
});

test("personal and sidebar hits distinguish titles and separated literal contexts", async () => {
    await using env = await openDocsHttp();
    const body =
        "甲(1)" +
        "段落".repeat(400) +
        "\n|第十条|违约金 200 元|\n```\n违约金\n```";
    const doc = await env.createDoc({ title: "合同", body });
    const q = encodeURIComponent("甲(1) 违约金");
    const page = await env.ok<DocumentPageDto>(`/api/documents/search?q=${q}`);
    const personal = await env.ok<PersonalSearchDto>(
        `/api/search/personal?q=${q}`,
    );
    assertEquals(personal.documents, page.items);
    const [row] = page.items;
    assertEquals(row.id, doc.id);
    assertEquals(row.match?.bodyTerms, ["甲(1)", "违约金"]);
    assertEquals(row.match?.version, doc.version);
    assertEquals(row.match?.excerpts.length, 2);
    assert(row.match?.excerpts[1].includes("违约金 200 元"));
    assert(!JSON.stringify(row).includes("段落".repeat(100)));
    const title = await env.ok<DocumentPageDto>("/api/documents/search?q=合同");
    assertEquals(title.items[0].match, {
        title: true,
        bodyTerms: [],
        excerpts: [],
        version: doc.version,
    });
});
