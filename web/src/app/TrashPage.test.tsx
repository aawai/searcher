import { Suspense } from "react";
import { MemoryRouter } from "react-router-dom";
import { expect, test } from "vitest";
import { setupMockIndexedDB } from "../lib/test-mock-idb.ts";
import { okEnvelopeResponse, requestPath, withMockFetch } from "../testing/helpers.ts";
import { withMounted } from "../testing/react.ts";
import { AppState } from "./state.tsx";
import { TrashPage } from "./TrashPage.tsx";

test("回收站被 Suspense 暂时隐藏时，已经发出的恢复仍能更新列表", async () => {
    const restore = Promise.withResolvers<Response>();
    const blocked = Promise.withResolvers<void>();
    const original = globalThis.indexedDB;
    setupMockIndexedDB();
    let restored = false;
    function Delay({ hide }: { hide: boolean }) {
        if (hide) throw blocked.promise;
        return null;
    }
    const page = (hide: boolean) => (
        <MemoryRouter>
            <AppState>
                <Suspense fallback="切换中">
                    <TrashPage />
                    <Delay hide={hide} />
                </Suspense>
            </AppState>
        </MemoryRouter>
    );
    try {
        await withMockFetch(async (url) => {
            switch (requestPath(url)) {
                case "/api/auth/session":
                    return okEnvelopeResponse({ user: { id: "trash", username: "trash", displayName: "Alice", role: "user" } });
                case "/api/webapps/trash":
                    return okEnvelopeResponse(restored ? [] : [{ id: "notes", name: "笔记工具", url: "https://example.org" }]);
                case "/api/documents/trash":
                    return okEnvelopeResponse({ items: [] });
                case "/api/webapps/notes/restore":
                    return restore.promise;
                default:
                    return okEnvelopeResponse({});
            }
        }, () => withMounted(async (ctx) => {
            await ctx.render(page(false));
            expect(ctx.host.textContent).toContain("笔记工具");
            const button = [...ctx.host.querySelectorAll("button")].find((item) => item.textContent === "恢复");
            await ctx.actFlush(() => button!.click());
            await ctx.render(page(true));
            expect(ctx.host.textContent).toContain("切换中");
            await ctx.actFlush(() => {
                restored = true;
                restore.resolve(okEnvelopeResponse({}));
            });
            await ctx.render(page(false));
            expect(ctx.host.textContent).toContain("应用已恢复");
            expect(ctx.host.textContent).toContain("暂无应用");
            expect(ctx.host.textContent).not.toContain("笔记工具");
        }));
    } finally {
        globalThis.indexedDB = original;
    }
});
