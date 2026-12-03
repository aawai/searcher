import { assert, assertEquals } from "@std/assert";
import { createApp } from "../../app.ts";
import { openDatabase } from "../../db/database.ts";
import { migrateDatabase } from "../../db/migrate.ts";
import type { Envelope } from "../../shared/contracts.ts";
import type {
    DocumentBacklinksDto,
    DocumentDto,
    DocumentPageDto,
    DocumentTagsDto,
} from "../../shared/documents.ts";
import { AuthService, SESSION_COOKIE_NAME } from "../auth/service.ts";

const origin = "http://localhost:8000";

async function setup(now?: () => number) {
    const store = openDatabase(":memory:");
    await migrateDatabase(store);
    const auth = new AuthService({ store, origin });
    const app = createApp({ store, auth, origin, now });
    const cookies: string[] = [];
    for (const username of ["kg_owner", "kg_other"]) {
        const response = await app.request("/api/auth/register", {
            method: "POST",
            headers: { origin, "content-type": "application/json" },
            body: JSON.stringify({
                username,
                displayName: username,
                password: "Password123456!",
            }),
        });
        assertEquals(response.status, 200);
        const token = response.headers.get("set-cookie")?.match(
            new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`),
        )?.[1];
        assert(token);
        cookies.push(`${SESSION_COOKIE_NAME}=${token}`);
    }
    return {
        store,
        app,
        request(path: string, method = "GET", body?: unknown, owner = 0) {
            return app.request(path, {
                method,
                headers: {
                    origin,
                    cookie: cookies[owner],
                    ...(body === undefined
                        ? {}
                        : { "content-type": "application/json" }),
                },
                body: body === undefined ? undefined : JSON.stringify(body),
            });
        },
        anon(path: string) {
            return app.request(path, { headers: { origin } });
        },
    };
}

async function data<T>(response: Response): Promise<T> {
    assertEquals(response.status, 200, await response.clone().text());
    const envelope = await response.json() as Envelope<T>;
    assert(envelope.data !== undefined && envelope.data !== null);
    return envelope.data;
}

Deno.test("Documents knowledge-graph HTTP: tags aggregation, owner isolation, and soft-delete filtering", async () => {
    const env = await setup();
    try {
        assertEquals((await env.anon("/api/documents/tags")).status, 401);

        const docA = await data<DocumentDto>(
            await env.request("/api/documents", "POST", {
                title: "设计规范",
                body: "整理 #design-system 与 #工作，忽略 #123 与 https://a.com#x 与 `#code`。",
            }),
        );
        const docB = await data<DocumentDto>(
            await env.request("/api/documents", "POST", {
                title: "周报",
                body: "本周完成 #工作 #周报\n```\n#ignored-in-fence\n```",
            }),
        );
        const docDeleted = await data<DocumentDto>(
            await env.request("/api/documents", "POST", {
                title: "已删除笔记",
                body: "包含 #工作 与 #已删除",
            }),
        );
        assertEquals(
            (await env.request(
                `/api/documents/${docDeleted.id}?version=${docDeleted.version}`,
                "DELETE",
            )).status,
            200,
        );

        // Other user's tags must never leak into owner's tags
        await data<DocumentDto>(
            await env.request(
                "/api/documents",
                "POST",
                { title: "他人笔记", body: "#secret-tag #工作" },
                1,
            ),
        );

        const ownerTags = await data<DocumentTagsDto>(
            await env.request("/api/documents/tags"),
        );
        assertEquals(ownerTags.items, [
            { tag: "工作", count: 2 },
            { tag: "design-system", count: 1 },
            { tag: "周报", count: 1 },
        ]);

        const otherTags = await data<DocumentTagsDto>(
            await env.request("/api/documents/tags", "GET", undefined, 1),
        );
        assertEquals(otherTags.items, [
            { tag: "secret-tag", count: 1 },
            { tag: "工作", count: 1 },
        ]);

        // Filter by tag (scope=tag&tag=...)
        const workPage = await data<DocumentPageDto>(
            await env.request(
                `/api/documents?scope=tag&tag=${encodeURIComponent("工作")}`,
            ),
        );
        assertEquals(
            new Set(workPage.items.map((item) => item.id)),
            new Set([docA.id, docB.id]),
        );

        // Leading # and uppercase are normalized
        const dsPage = await data<DocumentPageDto>(
            await env.request(
                `/api/documents?scope=tag&tag=${encodeURIComponent("#DESIGN-SYSTEM")}`,
            ),
        );
        assertEquals(dsPage.items.map((item) => item.id), [docA.id]);

        // Code-block / numeric / missing tags do not match
        const codePage = await data<DocumentPageDto>(
            await env.request("/api/documents?scope=tag&tag=ignored-in-fence"),
        );
        assertEquals(codePage.items, []);

        // Missing or blank tag returns 400
        assertEquals(
            (await env.request("/api/documents?scope=tag")).status,
            400,
        );
        assertEquals(
            (await env.request("/api/documents?scope=tag&tag=%23")).status,
            400,
        );
    } finally {
        await env.store.close();
    }
});

Deno.test("Documents knowledge-graph HTTP: tag list pagination with cursor", async () => {
    let clock = 1_700_000_000_000;
    const env = await setup(() => (clock += 1000));
    try {
        const d1 = await data<DocumentDto>(
            await env.request("/api/documents", "POST", {
                title: "第一篇",
                body: "#归档",
            }),
        );
        const d2 = await data<DocumentDto>(
            await env.request("/api/documents", "POST", {
                title: "第二篇",
                body: "#归档",
            }),
        );
        const d3 = await data<DocumentDto>(
            await env.request("/api/documents", "POST", {
                title: "第三篇",
                body: "#归档",
            }),
        );

        const page1 = await data<DocumentPageDto>(
            await env.request(
                `/api/documents?scope=tag&tag=${encodeURIComponent("归档")}&limit=2`,
            ),
        );
        assertEquals(page1.items.map((i) => i.id), [d3.id, d2.id]);
        assert(page1.nextCursor);

        const page2 = await data<DocumentPageDto>(
            await env.request(
                `/api/documents?scope=tag&tag=${encodeURIComponent("归档")}&limit=2&cursor=${
                    encodeURIComponent(page1.nextCursor)
                }`,
            ),
        );
        assertEquals(page2.items.map((i) => i.id), [d1.id]);
        assertEquals(page2.nextCursor, null);
    } finally {
        await env.store.close();
    }
});

Deno.test("Documents knowledge-graph HTTP: backlinks and outlinks resolution with owner isolation", async () => {
    let clock = 1_700_000_000_000;
    const env = await setup(() => (clock += 1000));
    try {
        const hub = await data<DocumentDto>(
            await env.request("/api/documents", "POST", {
                title: "知识中心",
                body: "连接 [[项目计划|Plan]]、[[不存在的笔记]] 以及自身 [[知识中心]] #索引",
            }),
        );
        const plan = await data<DocumentDto>(
            await env.request("/api/documents", "POST", {
                title: "项目计划",
                body: "详见 [[知识中心]] 的总体架构，代码里 `[[知识中心]]` 不算。",
            }),
        );
        const deletedRef = await data<DocumentDto>(
            await env.request("/api/documents", "POST", {
                title: "已删除引用",
                body: "指向 [[知识中心]]",
            }),
        );
        assertEquals(
            (await env.request(
                `/api/documents/${deletedRef.id}?version=${deletedRef.version}`,
                "DELETE",
            )).status,
            200,
        );

        // Other user links to same title: must not appear in owner's backlinks
        await data<DocumentDto>(
            await env.request(
                "/api/documents",
                "POST",
                { title: "外部笔记", body: "引用 [[知识中心]]" },
                1,
            ),
        );

        const hubGraph = await data<DocumentBacklinksDto>(
            await env.request(`/api/documents/${hub.id}/backlinks`),
        );
        assertEquals(hubGraph.tags, ["索引"]);
        assertEquals(hubGraph.outlinks.map((item) => item.id), [plan.id]);
        assertEquals(hubGraph.backlinks.map((item) => item.id), [plan.id]);
        assert(hubGraph.backlinks[0].snippet.includes("[[知识中心]]"));

        // Cross-owner access returns 404
        assertEquals(
            (await env.request(
                `/api/documents/${hub.id}/backlinks`,
                "GET",
                undefined,
                1,
            )).status,
            404,
        );
        // Deleted doc returns 404
        assertEquals(
            (await env.request(`/api/documents/${deletedRef.id}/backlinks`))
                .status,
            404,
        );
    } finally {
        await env.store.close();
    }
});
