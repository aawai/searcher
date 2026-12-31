import { expect, test } from "vitest";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { withMounted } from "../../testing/react.ts";
import { makeAiMessage } from "./test-helpers.ts";
import { MessageDetailsDialog } from "./MessageDetailsDialog.tsx";
import { MessageEvidence } from "./MessageEvidence.tsx";
import type { MessageContext } from "@shared/ai/context.ts";

const context: MessageContext = {
    mode: "normal", reading: "auto", references: [], citations: [], retrieved: [],
    coverage: [], memories: [], historyIds: [], recipient: "服务商", model: "模型",
    estimatedTokens: 28, reservedTokens: 40, expectedCalls: 1, capacity: 128, spaceRevision: 3,
};

test("空依据不占行，严格核验异常常驻，工程信息仅在消息详情展示", () =>
    withMounted(async ({ render, document, host, mustQuery, actFlush }) => {
        const show = (c: MessageContext) => render(
            <MessageEvidence context={c} onOpenDocument={() => {}} onOpenMessage={() => {}} onReanalyze={() => {}} />,
        );
        await show(context);
        expect(host.querySelector("summary")).toBeNull();
        const anchor = {
            sourceId: "s", versionId: "v", title: "材料", version: 1, chunkId: "c",
            key: "E1", start: 1, end: 4, location: "段落", generated: false,
        };
        const evidence: Partial<MessageContext>[] = [
            { historyIds: ["m"] },
            { references: [{ type: "document", id: "d", title: "文档", start: 1, end: 2 }] },
            { retrieved: [anchor] },
            { citations: [anchor] },
            { coverage: [{ ...anchor, expected: 1, processed: 0, failed: [1], gaps: [] }] },
            { memories: [{ id: "m", topic: "项目", scope: "space", revision: 1 }] },
        ];
        for (const item of evidence) {
            await show({ ...context, ...item });
            expect(host.querySelector("summary"), Object.keys(item)[0]).not.toBeNull();
        }
        await show({ ...context, mode: "strict", verification: "insufficient" });
        expect(mustQuery("summary").textContent).toContain("依据不足");
        await show({ ...context, mode: "strict", verification: "invalid" });
        expect(mustQuery("summary").textContent).toContain("引用核验失败");
        await actFlush(() => mustQuery("summary").click());
        expect(host.textContent).not.toMatch(/空间修订|未用阶段摘要|输入估算/);
        const message = makeAiMessage({ id: "answer", role: "assistant", context });
        await render(<EscapeLayerProvider>
            <MessageDetailsDialog open message={message} onOpenChange={() => {}} anchorRef={{ current: host }} />
        </EscapeLayerProvider>);
        expect(document.body.textContent).toContain("空间修订 3");
        expect(document.body.textContent).toContain("未用阶段摘要");
        expect(document.body.textContent).toContain("输入估算 28 Token");
        expect(document.body.textContent).toContain("回答预留 40");
    }));

test.each([
    { input: 8, output: 5, values: ["输入8", "输出5", "总计13"] },
    { input: 0, output: 0, values: ["输入0", "输出0", "总计0"] },
    { input: 9, output: null, values: ["输入9", "输出未报告", "已报告小计9"] },
    { input: null, output: 0, values: ["输入未报告", "输出0", "已报告小计0"] },
    { input: null, output: null, values: ["输入未报告", "输出未报告"] },
])("消息详情区分真实的零与缺失用量：$input / $output", ({ input, output, values }) =>
    withMounted(async ({ render, document, host }) => {
        const message = makeAiMessage({ id: "answer", role: "assistant", inputTokens: input, outputTokens: output });
        await render(
            <EscapeLayerProvider>
                <MessageDetailsDialog open message={message} onOpenChange={() => {}} anchorRef={{ current: host }} />
            </EscapeLayerProvider>,
        );
        const metrics = document.querySelectorAll(".ask-message-details__usage:last-child .ask-message-details__metric");
        expect(Array.from(metrics, (metric) => metric.textContent)).toEqual(values);
    }));
