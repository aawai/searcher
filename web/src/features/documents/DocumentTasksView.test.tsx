import { expect, test, vi } from "vitest";
import { okEnvelopeResponse, withMockFetch } from "../../testing/helpers.ts";
import { withMounted } from "../../testing/react.ts";
import DocumentTasksView from "./DocumentTasksView.tsx";

function patchBody(init: RequestInit) {
    if (typeof init.body !== "string") throw new Error("待办 PATCH 需要 JSON 正文");
    return JSON.parse(init.body) as unknown;
}

function view(revision: number) {
    return <DocumentTasksView userId="task-owner" revision={revision} onOpenDocument={vi.fn()} />;
}

function note(version: number, body: string) {
    return { id: "queue", kind: "note", displayTitle: "计划", version, body };
}

test("刷新替换某一行时只丢弃失效勾选，后续勾选合并到新版本", async () => {
    const first = Promise.withResolvers<Response>();
    const patches: unknown[] = [];
    const initial = note(1, "- [ ] 甲\n- [ ] 乙\n- [ ] 丙");
    const latest = note(3, "新正文\n- [x] 甲\n- [ ] 新任务\n- [ ] 丙");
    const saved = note(4, "新正文\n- [x] 甲\n- [ ] 新任务\n- [x] 丙");
    await withMockFetch((_, init) => {
        if (init?.method === "PATCH") {
            patches.push(patchBody(init));
            return patches.length === 1 ? first.promise : Promise.resolve(okEnvelopeResponse(saved));
        }
        return Promise.resolve(okEnvelopeResponse({ inbox: null, items: [patches.length ? latest : initial] }));
    }, () => withMounted(async ({ render, actFlush, mustQuery, host }) => {
        await render(view(1));
        for (const name of ["甲", "乙", "丙"]) {
            await actFlush(() => mustQuery(`[role="checkbox"][aria-label="${name}"]`).click());
        }
        await render(view(2));
        expect(host.textContent).toContain("新任务");
        expect(host.textContent).not.toContain("丙");
        expect(host.textContent).toContain("1 未完成");
        await actFlush(() => first.resolve(okEnvelopeResponse(note(2, "- [x] 甲\n- [ ] 乙\n- [ ] 丙"))));
        expect(patches).toEqual([
            { version: 1, body: "- [x] 甲\n- [ ] 乙\n- [ ] 丙" },
            { version: 3, body: saved.body },
        ]);
        expect(host.textContent).toContain("待办列表已更新");
        expect(host.textContent).toContain("新任务");
        expect(host.textContent).not.toContain("丙");
    }));
});

test("撤销删除等待响应时暂停本篇操作，恢复后按新行号勾选", async () => {
    const undo = Promise.withResolvers<Response>();
    const patches: unknown[] = [];
    const initial = note(1, "- [ ] 甲\n- [ ] 乙");
    const saved = note(4, "- [ ] 甲\n- [x] 乙");
    await withMockFetch((_, init) => {
        if (init?.method !== "PATCH") {
            return Promise.resolve(okEnvelopeResponse({ inbox: null, items: [initial] }));
        }
        patches.push(patchBody(init));
        if (patches.length === 2) return undo.promise;
        return Promise.resolve(okEnvelopeResponse(patches.length === 1 ? note(2, "- [ ] 乙") : saved));
    }, () => withMounted(async ({ render, actFlush, mustQuery, document }) => {
        await render(view(1));
        await actFlush(() => mustQuery('[aria-label="删除待办：甲"]').click());
        await actFlush(() => mustQuery('[data-tasks-action="undo-delete"]', document).click());
        const toggle = () => actFlush(() => mustQuery('[role="checkbox"][aria-label="乙"]').click());
        await toggle();
        expect(mustQuery('[role="checkbox"][aria-label="乙"]').getAttribute("aria-checked")).toBe("false");
        await actFlush(() => undo.resolve(okEnvelopeResponse(note(3, initial.body))));
        await toggle();
        expect(patches).toEqual([
            { version: 1, body: "- [ ] 乙" },
            { version: 2, body: initial.body },
            { version: 3, body: saved.body },
        ]);
    }));
});
