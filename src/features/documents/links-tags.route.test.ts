import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import type {
    DocumentBacklinksDto,
    DocumentPageDto,
    DocumentTagsDto,
} from "../../shared/documents.ts";
import { createTestClock } from "../../testing/helpers.ts";
import { openDocsHttp } from "./test-helpers.ts";

function tickingClock(start = 1_700_000_000_000, step = 1000): () => number {
    const clock = createTestClock(start);
    return () => {
        clock.advance(step);
        return clock.now();
    };
}

test("Documents knowledge-graph HTTP: tags aggregation, owner isolation, and soft-delete filtering", async () => {
    await using env = await openDocsHttp();
    assertEquals((await env.anon("/api/documents/tags")).status, 401);

    const docA = await env.createDoc({
        title: "设计规范",
        body:
            "整理 #design-system 与 #工作，忽略 #123 与 https://a.com#x 与 `#code`。",
    });
    const docB = await env.createDoc({
        title: "周报",
        body: "本周完成 #工作 #周报\n```\n#ignored-in-fence\n```",
    });
    const docDeleted = await env.createDoc({
        title: "已删除笔记",
        body: "包含 #工作 与 #已删除",
    });
    assertEquals((await env.deleteDoc(docDeleted)).status, 200);
    await env.createDoc({ title: "他人笔记", body: "#secret-tag #工作" }, 1);

    assertEquals((await env.ok<DocumentTagsDto>("/api/documents/tags")).items, [
        { tag: "工作", count: 2 },
        { tag: "design-system", count: 1 },
        { tag: "周报", count: 1 },
    ]);
    assertEquals(
        (await env.ok<DocumentTagsDto>(
            "/api/documents/tags",
            "GET",
            undefined,
            1,
        )).items,
        [
            { tag: "secret-tag", count: 1 },
            { tag: "工作", count: 1 },
        ],
    );

    assertEquals(
        new Set(
            await env.listIds(
                `/api/documents?scope=tag&tag=${encodeURIComponent("工作")}`,
            ),
        ),
        new Set([docA.id, docB.id]),
    );
    assertEquals(
        await env.listIds(
            `/api/documents?scope=tag&tag=${
                encodeURIComponent("#DESIGN-SYSTEM")
            }`,
        ),
        [docA.id],
    );
    assertEquals(
        await env.listIds("/api/documents?scope=tag&tag=ignored-in-fence"),
        [],
    );
    assertEquals(await env.status("/api/documents?scope=tag"), 400);
    assertEquals(await env.status("/api/documents?scope=tag&tag=%23"), 400);
});

test("Documents knowledge-graph HTTP: tag list pagination with cursor", async () => {
    await using env = await openDocsHttp(tickingClock());
    const d1 = await env.createDoc({ title: "第一篇", body: "#归档" });
    const d2 = await env.createDoc({ title: "第二篇", body: "#归档" });
    const d3 = await env.createDoc({ title: "第三篇", body: "#归档" });
    const base = `/api/documents?scope=tag&tag=${
        encodeURIComponent("归档")
    }&limit=2`;

    const page1 = await env.ok<DocumentPageDto>(base);
    assertEquals(page1.items.map((i) => i.id), [d3.id, d2.id]);
    assert(page1.nextCursor);

    const page2 = await env.ok<DocumentPageDto>(
        `${base}&cursor=${encodeURIComponent(page1.nextCursor)}`,
    );
    assertEquals(page2.items.map((i) => i.id), [d1.id]);
    assertEquals(page2.nextCursor, null);
});

test("Documents knowledge-graph HTTP: backlinks and outlinks resolution with owner isolation", async () => {
    await using env = await openDocsHttp(tickingClock());
    const hub = await env.createDoc({
        title: "知识中心",
        body:
            "连接 [[项目计划|Plan]]、[[不存在的笔记]] 以及自身 [[知识中心]] #索引",
    });
    const plan = await env.createDoc({
        title: "项目计划",
        body: `详见 [知识中心](/documents/${hub.id}) 的总体架构，代码里 \`[[知识中心]]\` 不算。`,
    });
    const deletedRef = await env.createDoc({
        title: "已删除引用",
        body: `指向 [知识中心](/documents/${hub.id})`,
    });
    assertEquals((await env.deleteDoc(deletedRef)).status, 200);
    await env.createDoc(
        { title: "外部笔记", body: `引用 [知识中心](/documents/${hub.id})` },
        1,
    );

    const hubGraph = await env.ok<DocumentBacklinksDto>(
        `/api/documents/${hub.id}/backlinks`,
    );
    assertEquals(hubGraph.tags, ["索引"]);
    assertEquals(hubGraph.outlinks, []);
    assertEquals(hubGraph.backlinks.map((i) => i.id), [plan.id]);
    assert(hubGraph.backlinks[0].snippet.includes("详见 知识中心 的总体架构"));

    assertEquals(
        await env.status(
            `/api/documents/${hub.id}/backlinks`,
            "GET",
            undefined,
            1,
        ),
        404,
    );
    assertEquals(
        await env.status(`/api/documents/${deletedRef.id}/backlinks`),
        404,
    );
});
