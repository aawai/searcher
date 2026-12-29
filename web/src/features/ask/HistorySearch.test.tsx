import { expect, test } from "vitest";
import { withMounted } from "../../testing/react.ts";
import { useHistorySearch } from "./HistorySearch.tsx";

test("收藏对话仅搜标题，屏蔽已有消息筛选并在返回后恢复", async () => {
    const history: never[] = [];
    function Harness() {
        const search = useHistorySearch("", null, undefined, history);
        return <div data-remote={search.remote}>{search.controls}</div>;
    }
    await withMounted(async (ctx) => {
        await ctx.render(<Harness />);
        const select = (el: HTMLSelectElement, value: string) => ctx.actFlush(() => {
            el.value = value;
            el.dispatchEvent(new Event("change", { bubbles: true }));
        });
        await ctx.actFlush(() => ctx.mustQuery<HTMLButtonElement>("button[aria-expanded]").click());
        const category = ctx.mustQuery<HTMLSelectElement>('select[aria-label="历史分类"]');
        await select(ctx.mustQuery<HTMLSelectElement>(".ask-history-filters select"), "assistant");
        expect(ctx.host.querySelector('[data-remote="true"]')).not.toBeNull();
        await select(category, "favorite");
        expect(ctx.host.querySelector('[data-remote="false"]')).not.toBeNull();
        expect(ctx.host.textContent).not.toMatch(/角色|附件|文档|模型/);
        expect(ctx.mustQuery<HTMLSelectElement>(".ask-history-filters select").value).toBe("title");
        await select(category, "recent");
        expect(ctx.mustQuery<HTMLSelectElement>(".ask-history-filters select").value).toBe("assistant");
    });
});
