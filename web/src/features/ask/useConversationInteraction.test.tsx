import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { withMounted } from "../../testing/react.ts";
import * as network from "../../lib/api.ts";
import type { AiConversationDto, ConversationFullData } from "./types.ts";
import { useConversationInteraction } from "./useConversationInteraction.ts";

const row: AiConversationDto = {
    id: "a", title: "草稿", userId: "owner", revision: 1, historyEnabled: true,
    systemInstruction: null, createdAt: 1, updatedAt: 2,
};
afterEach(() => vi.restoreAllMocks());
function fixture(initial?: AiConversationDto, writable = true) {
    let choice!: ReturnType<typeof useConversationInteraction>;
    let replace!: (conversation: AiConversationDto) => void;
    function Editor({ allow = true }: { allow?: boolean }) {
        const [data, setData] = useState<ConversationFullData | null>(initial ? { conversation: initial, messages: [] } : null);
        choice = useConversationInteraction(data?.conversation, setData, { webSearch: allow }, writable, "owner");
        replace = (conversation) => setData({ conversation, messages: [] });
        return null;
    }
    return { Editor, get choice() { return choice; }, replace: (next: AiConversationDto) => replace(next) };
}

test("只读打开旧记录时保留缺省模型语义，显式自动与内存选择不跨会话", () =>
    withMounted(async ({ render, actFlush }) => {
        const f = fixture(undefined, false);
        await render(<f.Editor />);
        await actFlush(() => f.replace(row));
        expect(f.choice.value.modelPk).toBeUndefined();
        await actFlush(() => f.choice.changeTools({ webSearch: false }));
        expect(f.choice.value.modelPk).toBeUndefined();
        await actFlush(() => f.choice.change({ modelPk: null }));
        expect(f.choice.value.modelPk).toBeNull();
        await actFlush(() => f.replace({ ...row, id: "b" }));
        expect(f.choice.value.modelPk).toBeUndefined();
        await actFlush(() => f.replace({ ...row, interaction: { modelPk: null } }));
        expect(f.choice.value.modelPk).toBeNull();
    }));

test("新草稿仅记录改变的开关；命名后的临时对话继续使用，切换后清除", () =>
    withMounted(async ({ render, actFlush }) => {
        const request = vi.spyOn(network, "api");
        const f = fixture();
        await render(<f.Editor />);
        await actFlush(() => f.choice.changeTools({ webSearch: true, apps: true }));
        expect(f.choice.value).toEqual({ modelPk: null, tools: { apps: true } });
        await render(<f.Editor allow={false} />);
        expect(f.choice.tools).toEqual({ webSearch: false, apps: true });
        await actFlush(() => {
            f.choice.adopt(row.id);
            f.replace({ ...row, historyEnabled: false });
        });
        await actFlush(() => f.choice.change({ ...f.choice.value, modelPk: "fixed" }));
        expect(f.choice.value).toEqual({ modelPk: "fixed", tools: { apps: true } });
        await actFlush(() => f.replace({ ...row, historyEnabled: false, id: "b" }));
        expect(f.choice.value).toEqual({ modelPk: null });
        expect(request).not.toHaveBeenCalled();
    }));

test("主动打开另一窗口创建的临时对话不继承未发送草稿的模型和联网授权", () =>
    withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        await render(<f.Editor allow={false} />);
        await actFlush(() => f.choice.change({ modelPk: "private", tools: { webSearch: true } }));
        await actFlush(() => f.replace({ ...row, historyEnabled: false }));
        expect(f.choice.value).toEqual({ modelPk: null });
        expect(f.choice.tools.webSearch).toBe(false);
    }));

test("旧会话显式关闭联网不会暗改选模；冲突保留选择，重试使用最新修订", () =>
    withMounted(async ({ render, actFlush }) => {
        const request = vi.spyOn(network, "api").mockRejectedValueOnce(new Error("冲突"));
        const f = fixture(row);
        await render(<f.Editor />);
        await actFlush(() => f.choice.changeTools({ webSearch: false }));
        expect(f.choice.error).toBeTruthy();
        const interaction = { tools: { webSearch: false } };
        expect(f.choice.value).toEqual(interaction);
        expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({ interaction, expectedRevision: 1 });
        const remote = { modelPk: "new", tools: { apps: true } };
        await actFlush(() => f.replace({ ...row, revision: 3, interaction: remote }));
        const merged = { ...remote, tools: { apps: true, webSearch: false } };
        expect(f.choice.value).toEqual(merged);
        request.mockResolvedValueOnce({ ...row, revision: 4, interaction: merged });
        await actFlush(() => f.choice.retry());
        expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toEqual({ interaction: merged, expectedRevision: 3 });
        expect(f.choice.tools.webSearch).toBe(false);
        expect(f.choice.error).toBeUndefined();
        expect(request.mock.calls.map(([path]) => path)).toEqual(["/api/ai/conversations/a", "/api/ai/conversations/a"]);
    }));

test("A → B → A 期间迟到的保存不会覆盖另一个窗口的更新", () =>
    withMounted(async ({ render, actFlush }) => {
        const ack = Promise.withResolvers<AiConversationDto>();
        vi.spyOn(network, "api").mockReturnValueOnce(ack.promise);
        const f = fixture(row);
        await render(<f.Editor />);
        await actFlush(() => { void f.choice.change({ modelPk: "old" }); });
        expect(f.choice.saving).toBe(true);
        await actFlush(() => f.replace({ ...row, id: "b" }));
        expect(f.choice.value.modelPk).toBeUndefined();
        await actFlush(() => f.replace({ ...row, revision: 3, interaction: { modelPk: null } }));
        await actFlush(() => ack.resolve({ ...row, revision: 2, interaction: { modelPk: "old" } }));
        expect(f.choice.value.modelPk).toBeNull();
        expect(f.choice.saving).toBe(false);
    }));

test("两端同时改模型时明确指出冲突，放弃后只保留服务器选择", () =>
    withMounted(async ({ render, actFlush }) => {
        const request = vi.spyOn(network, "api").mockRejectedValueOnce(new Error("冲突"));
        const f = fixture({ ...row, interaction: { modelPk: "before" } });
        await render(<f.Editor />);
        await actFlush(() => f.choice.change({ modelPk: "local" }));
        await actFlush(() => f.replace({ ...row, revision: 3, interaction: { modelPk: "remote", tools: { apps: true } } }));
        expect(f.choice.conflicts).toContain("模型");
        expect(f.choice.value).toEqual({ modelPk: "local", tools: { apps: true } });
        await actFlush(() => f.choice.discard());
        expect(f.choice.value).toEqual({ modelPk: "remote", tools: { apps: true } });
        expect(request).toHaveBeenCalledOnce();
    }));
