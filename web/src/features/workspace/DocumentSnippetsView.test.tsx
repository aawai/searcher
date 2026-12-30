import { expect, test, vi } from "vitest";
import {
    errorEnvelopeResponse,
    okEnvelopeResponse,
    requestPath,
    withMockFetch,
} from "../../testing/helpers.ts";
import { type MountedDomContext, withMounted } from "../../testing/react.ts";
import DocumentSnippetsView from "./DocumentSnippetsView.tsx";

function view(revision: number) {
    return (
        <DocumentSnippetsView
            revision={revision}
            onNewSnippet={vi.fn()}
            onOpenDocument={vi.fn()}
        />
    );
}

function page(ids: string[], nextCursor: string | null = null) {
    return okEnvelopeResponse({
        items: ids.map((id) => ({ id, displayTitle: id, snippet: id })),
        nextCursor,
    });
}

function snippetList({ host, actFlush, mustQuery }: MountedDomContext) {
    const more = () => Array.from(host.querySelectorAll("button")).find(
        (button) => button.textContent === "加载更多",
    );
    return {
        ids: () => Array.from(host.querySelectorAll("[data-snippet-id]"),
            (card) => card.getAttribute("data-snippet-id")),
        more,
        loadMore: () => actFlush(() => more()!.click()),
        switchLanguage: () => actFlush(() =>
            mustQuery('.documents-tag-chip[aria-pressed="false"]').click()
        ),
    };
}

test("片段只加载一次首页；旧分页晚到不混入新语言，也不覆盖新游标", async () => {
    const late = Promise.withResolvers<Response>();
    const requests: string[] = [];
    await withMockFetch((input) => {
        const { pathname, searchParams } = new URL(requestPath(input), "https://localhost");
        if (pathname === "/api/documents/snippets/langs") {
            requests.push("langs");
            return Promise.resolve(okEnvelopeResponse({ items: [{ lang: "ts", count: 2 }] }));
        }
        const lang = searchParams.get("lang") ?? "all";
        const cursor = searchParams.get("cursor");
        requests.push(`${lang}:${cursor ?? "first"}`);
        if (cursor === "old") return late.promise;
        if (cursor === "next-ts") return Promise.resolve(page(["ts-1", "ts-2"]));
        if (lang === "ts") return Promise.resolve(page(["ts-1"], "next-ts"));
        return Promise.resolve(page(["other"], "old"));
    }, () => withMounted(async (ctx) => {
        const list = snippetList(ctx);
        await ctx.render(view(1));
        expect(requests.toSorted()).toEqual(["all:first", "langs"]);
        await list.loadMore();
        await list.switchLanguage();
        expect(list.ids()).toEqual(["ts-1"]);
        await ctx.actFlush(() => late.resolve(page(["late"])));
        expect(list.ids()).toEqual(["ts-1"]);
        await list.loadMore();
        expect(requests.slice(2)).toEqual(["all:old", "ts:first", "ts:next-ts"]);
        expect(list.ids()).toEqual(["ts-1", "ts-2"]);
        expect(list.more()).toBeUndefined();
    }));
});

test("片段版本更新时停用旧游标，旧分页错误不打断新列表的翻页", async () => {
    const late = Promise.withResolvers<Response>();
    const fresh = Promise.withResolvers<Response>();
    let firstPages = 0;
    await withMockFetch((input) => {
        const { pathname, searchParams } = new URL(requestPath(input), "https://localhost");
        if (pathname === "/api/documents/snippets/langs") {
            return Promise.resolve(okEnvelopeResponse({ items: [] }));
        }
        switch (searchParams.get("cursor")) {
            case "old": return late.promise;
            case "new": return Promise.resolve(page(["new-2"]));
            default: return ++firstPages === 1
                ? Promise.resolve(page(["original"], "old"))
                : fresh.promise;
        }
    }, () => withMounted(async (ctx) => {
        const list = snippetList(ctx);
        await ctx.render(view(1));
        await list.loadMore();
        await ctx.render(view(2));
        expect(list.ids()).toEqual(["original"]);
        expect(list.more()).toBeUndefined();
        await ctx.actFlush(() => fresh.resolve(page(["new-1"], "new")));
        await ctx.actFlush(() => late.resolve(errorEnvelopeResponse("旧分页错误")));
        expect(ctx.host.textContent).not.toContain("旧分页错误");
        await list.loadMore();
        expect(list.ids()).toEqual(["new-1", "new-2"]);
        expect(firstPages).toBe(2);
    }));
});

test("语言筛选快速往返时，不能恢复已取消的旧游标", async () => {
    const other = Promise.withResolvers<Response>();
    const back = Promise.withResolvers<Response>();
    let first = true;
    await withMockFetch((input) => {
        const { pathname, searchParams } = new URL(requestPath(input), "https://localhost");
        if (pathname === "/api/documents/snippets/langs") {
            return Promise.resolve(okEnvelopeResponse({ items: [{ lang: "ts", count: 1 }] }));
        }
        if (searchParams.has("lang")) return other.promise;
        if (!first) return back.promise;
        first = false;
        return Promise.resolve(page(["original"], "cancelled"));
    }, () => withMounted(async (ctx) => {
        const list = snippetList(ctx);
        await ctx.render(view(1));
        await list.switchLanguage();
        await list.switchLanguage();
        expect(list.more()).toBeUndefined();
        await ctx.actFlush(() => back.resolve(page(["current"])));
        await ctx.actFlush(() => other.resolve(page(["other"])));
        expect(list.ids()).toEqual(["current"]);
    }));
});
