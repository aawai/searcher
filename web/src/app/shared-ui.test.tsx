import { act, startTransition, Suspense } from "react";
import { expect, test } from "vitest";
import { withFakeTimers } from "../testing/helpers.ts";
import { withMounted } from "../testing/react.ts";
import { useAutoClear, useLastDefined } from "./shared-ui.tsx";

test("关闭时保留上次已显示的对话框内容，不采用挂起中的目标", () =>
    withMounted(async ({ render, actFlush, root, host }) => {
        const pending = Promise.withResolvers<void>();
        function Dialog({ target }: { target: string | null }) {
            const label = useLastDefined(target);
            if (target === "未加载") throw pending.promise;
            return <output>{label}</output>;
        }
        const view = (target: string | null) => (
            <Suspense fallback={null}><Dialog target={target} /></Suspense>
        );
        await render(view("原目标"));
        await actFlush(() => startTransition(() => root.render(view("未加载"))));
        await render(view(null));
        expect(host.textContent).toBe("原目标");
        await render(view("新目标"));
        await render(view(null));
        expect(host.textContent).toBe("新目标");
    }));

test("提示计时期间替换回调不延长显示时间，关闭时只通知当前接收方", () =>
    withMounted(({ root }) => withFakeTimers(async (clock) => {
        const cleared: string[] = [];
        function Notice({ name }: { name: string }) {
            useAutoClear(true, () => cleared.push(name), 4000);
            return null;
        }
        await act(async () => root.render(<Notice name="原窗口" />));
        await act(() => clock.tick(3000));
        await act(async () => root.render(<Notice name="当前窗口" />));
        await act(() => clock.tick(999));
        expect(cleared).toEqual([]);
        await act(() => clock.tick(1));
        expect(cleared).toEqual(["当前窗口"]);
    })));
