import { useLayoutEffect } from "react";
import { expect, test, vi } from "vitest";
import { okEnvelopeResponse, requestPath, withMockFetch } from "../../testing/helpers.ts";
import { withMounted } from "../../testing/react.ts";
import { usePaginatedAdminList } from "./admin-shared.tsx";

vi.mock("../../app/state.tsx", async (load) => {
    const authSession = { userId: "admin", isCurrent: () => true };
    return {
        ...(await load<typeof import("../../app/state.tsx")>()),
        useAppState: () => ({ user: { role: "admin" }, authSession }),
    };
});

test("管理列表：切走页面后才完成的修改不会重新发起列表请求", () => {
    const fetchList = vi.fn(async () => okEnvelopeResponse({
        items: ["用户"], total: 1, page: 1,
    }));
    let refresh!: () => Promise<void>;
    function List() {
        const { load } = usePaginatedAdminList<string>({
            pageSize: 1,
            buildUrl: () => "/list",
        });
        useLayoutEffect(() => { refresh = load; }, [load]);
        return null;
    }
    return withMockFetch(fetchList, () => withMounted(async ({ render }) => {
        await render(<List />);
        await render(null);
        await refresh();
        expect(fetchList).toHaveBeenCalledOnce();
    }));
});

test("管理列表：旧筛选的慢响应不能回退新页或提前结束加载", async () => {
    const old = Promise.withResolvers<Response>();
    const recent = Promise.withResolvers<Response>();
    const late = Promise.withResolvers<Response>();
    const responses = new Map([
        ["/list/old/1", old],
        ["/list/new/1", recent],
        ["/list/new/2", late],
    ]);
    function List({ filter }: { filter: string }) {
        const list = usePaginatedAdminList<string>({
            pageSize: 1,
            buildUrl: (page) => `/list/${filter}/${page}`,
        });
        return (
            <button onClick={() => list.setPage(2)}>
                {list.loading ? "加载中" : list.items.join(",")} / {list.page}
            </button>
        );
    }
    await withMockFetch(
        (input) => responses.get(requestPath(input))!.promise,
        () => withMounted(async ({ render, actFlush, mustQuery, host }) => {
            await render(<List filter="old" />);
            await render(<List filter="new" />);
            await actFlush(() => mustQuery("button").click());
            await actFlush(() => recent.resolve(okEnvelopeResponse({
                items: ["第一页"], total: 2, page: 1,
            })));
            expect(host.textContent).toBe("加载中 / 2");
            await actFlush(() => late.resolve(okEnvelopeResponse({
                items: ["第二页"], total: 2, page: 2,
            })));
            await actFlush(() => old.resolve(okEnvelopeResponse({
                items: ["旧筛选"], total: 1, page: 1,
            })));
            expect(host.textContent).toBe("第二页 / 2");
        }),
    );
});
