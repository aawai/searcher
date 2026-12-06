import { assert, assertEquals } from "@std/assert";
import {
    PERSONAL_SEARCH_DEFAULT_LIMIT,
    type PersonalSearchDto,
} from "@shared/personal-search.ts";
import {
    expectOk,
    type TestUserSession,
    withTestApp,
} from "../../testing/helpers.ts";
import { BookmarksService } from "../bookmarks/service.ts";
import { DocumentsService } from "../documents/service.ts";

interface PersonalSearchEnv {
    owner: TestUserSession;
    other: TestUserSession;
    documents: DocumentsService;
    apps: BookmarksService;
    rawSearch: (
        query: string,
        who?: TestUserSession | null,
    ) => Promise<Response>;
    search: (
        query: string | Record<string, string>,
        who?: TestUserSession,
    ) => Promise<PersonalSearchDto>;
}

async function withPersonalSearch(
    fn: (t: PersonalSearchEnv) => Promise<void>,
) {
    await withTestApp(async (ctx) => {
        const owner = await ctx.registerUser("personal_owner");
        const other = await ctx.registerUser("personal_other");
        let clock = 1_000;
        const now = () => ++clock;
        const rawSearch = (
            query: string,
            who: TestUserSession | null = owner,
        ) => ctx.request(
            `/api/search/personal?${new URLSearchParams(query)}`,
            who ? { token: who.token } : undefined,
        );
        const search = async (
            query: string | Record<string, string>,
            who: TestUserSession = owner,
        ) => expectOk<PersonalSearchDto>(
            await rawSearch(
                typeof query === "string"
                    ? query
                    : new URLSearchParams(query).toString(),
                who,
            ),
        );
        await fn({
            owner,
            other,
            documents: new DocumentsService(ctx.store, now),
            apps: new BookmarksService(ctx.store, now),
            rawSearch,
            search,
        });
    });
}

Deno.test("personal search requires a session", async () => {
    await withPersonalSearch(async (t) => {
        assertEquals((await t.rawSearch("q=灵感", null)).status, 401);
    });
});

Deno.test("personal search returns documents and apps in separate groups", async () => {
    await withPersonalSearch(async (t) => {
        const doc = await t.documents.create(t.owner.user.id, {
            title: "灵感",
            body: "今天的灵感来源是散步",
        });
        const app = await t.apps.createWebApp(t.owner.user.id, {
            name: "灵感收集",
            url: "https://inspire.example.com",
        });
        await t.apps.createWebApp(t.owner.user.id, {
            name: "GitHub",
            url: "https://github.com",
        });

        const result = await t.search("q=灵感");
        assertEquals(result.query, "灵感");
        assertEquals(result.documents.map((d) => d.id), [doc.id]);
        assertEquals(result.documents[0].displayTitle, "灵感");
        assertEquals(result.apps, [{
            id: app.id,
            name: "灵感收集",
            url: app.url,
            groupId: null,
            iconAssetId: null,
            iconSource: "website",
            openMode: "global",
        }]);

        // Body-only substring (>= 3 chars) finds the document, not apps
        const body = await t.search("q=灵感来源");
        assertEquals(body.documents.map((d) => d.id), [doc.id]);
        assertEquals(body.apps, []);

        // Apps match name and URL case-insensitively
        assertEquals(
            (await t.search("q=github")).apps.map((a) => a.name),
            ["GitHub"],
        );
        assertEquals(
            (await t.search("q=INSPIRE.example")).apps.map((a) => a.name),
            ["灵感收集"],
        );
    });
});

Deno.test("personal search never returns other owners, trashed documents or deleted apps", async () => {
    await withPersonalSearch(async (t) => {
        const mine = await t.documents.create(t.owner.user.id, {
            body: "共享关键词 我的笔记",
        });
        const trashed = await t.documents.create(t.owner.user.id, {
            body: "共享关键词 已删除笔记",
        });
        await t.documents.softDelete(t.owner.user.id, trashed.id, 1);
        await t.documents.create(t.other.user.id, {
            body: "共享关键词 别人的笔记",
        });
        await t.apps.createWebApp(t.owner.user.id, {
            name: "共享应用",
            url: "https://mine.example.com",
        });
        const gone = await t.apps.createWebApp(t.owner.user.id, {
            name: "共享应用已删除",
            url: "https://gone.example.com",
        });
        await t.apps.softDeleteWebApp(t.owner.user.id, gone.id);
        await t.apps.createWebApp(t.other.user.id, {
            name: "共享应用别人的",
            url: "https://theirs.example.com",
        });

        const result = await t.search("q=共享");
        assertEquals(result.documents.map((d) => d.id), [mine.id]);
        assertEquals(result.apps.map((a) => a.name), ["共享应用"]);

        const theirs = await t.search("q=共享", t.other);
        assertEquals(theirs.documents.length, 1);
        assertEquals(theirs.apps.map((a) => a.name), ["共享应用别人的"]);
    });
});

Deno.test("personal search orders apps by name prefix, name substring, then URL, then home order", async () => {
    await withPersonalSearch(async (t) => {
        const make = (name: string, url: string, sortOrder: number) =>
            t.apps.createWebApp(t.owner.user.id, { name, url, sortOrder });
        await make("我的 Docs 站", "https://a.example.com", 0);
        await make("文档 Wiki", "https://docs.example.com", 1);
        await make("Docs Reader", "https://b.example.com", 5);
        await make("Docs Writer", "https://c.example.com", 2);

        assertEquals(
            (await t.search("q=docs")).apps.map((a) => a.name),
            ["Docs Writer", "Docs Reader", "我的 Docs 站", "文档 Wiki"],
        );
    });
});

Deno.test("personal search includes apps inside folders and requires every term", async () => {
    await withPersonalSearch(async (t) => {
        const group = await t.apps.createGroup(t.owner.user.id, "工作");
        const inFolder = await t.apps.createWebApp(t.owner.user.id, {
            name: "Linear Board",
            url: "https://linear.app",
            groupId: group.id,
        });
        await t.apps.createWebApp(t.owner.user.id, {
            name: "Linear Docs",
            url: "https://linear.app/docs",
        });

        const result = await t.search("q=linear board");
        assertEquals(result.apps.map((a) => a.id), [inFolder.id]);
        assertEquals(result.apps[0].groupId, group.id);
    });
});

Deno.test("personal search caps each group at limit and validates input", async () => {
    await withPersonalSearch(async (t) => {
        for (let i = 0; i < PERSONAL_SEARCH_DEFAULT_LIMIT + 1; i++) {
            await t.documents.create(t.owner.user.id, {
                body: `笔记 ${i} 清单`,
            });
            await t.apps.createWebApp(t.owner.user.id, {
                name: `清单应用 ${i}`,
                url: `https://list${i}.example.com`,
                sortOrder: i,
            });
        }

        const capped = await t.search("q=清单&limit=2");
        assertEquals(capped.documents.length, 2);
        assertEquals(capped.apps.map((a) => a.name), [
            "清单应用 0",
            "清单应用 1",
        ]);

        const defaulted = await t.search("q=清单");
        assertEquals(defaulted.apps.length, PERSONAL_SEARCH_DEFAULT_LIMIT);
        assertEquals(defaulted.documents.length, PERSONAL_SEARCH_DEFAULT_LIMIT);

        for (
            const bad of [
                "q=清单&limit=0",
                "q=清单&limit=21",
                "q=清单&limit=x",
                `q=清单&q=${"a".repeat(201)}`,
                "limit=3",
            ]
        ) {
            assertEquals((await t.rawSearch(bad)).status, 400, bad);
        }

        const blank = await t.search("q=%20%20");
        assertEquals(blank.documents, []);
        assertEquals(blank.apps, []);
    });
});

Deno.test("personal search treats operators and punctuation as literal text", async () => {
    await withPersonalSearch(async (t) => {
        const doc = await t.documents.create(t.owner.user.id, {
            body: 'cats OR dogs -x (y) "z"',
        });
        const app = await t.apps.createWebApp(t.owner.user.id, {
            name: "Q&A (beta) OR more",
            url: "https://qa.example.com",
        });

        for (
            const q of ["OR", "-x", "(y)", '"z"', '"', "(", "cats OR dogs"]
        ) {
            const result = await t.search({ q });
            assert(
                result.documents.some((d) => d.id === doc.id),
                `document for ${q}`,
            );
        }
        for (const q of ["(beta)", "OR more", "&A ("]) {
            assertEquals(
                (await t.search({ q })).apps.map((a) => a.id),
                [app.id],
                q,
            );
        }
        for (const q of ["%", "_", "%%%", "c_ts"]) {
            const result = await t.search({ q });
            assertEquals(result.documents, [], q);
            assertEquals(result.apps, [], q);
        }
    });
});
