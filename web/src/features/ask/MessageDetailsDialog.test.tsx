import { expect, test } from "vitest";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { withMounted } from "../../testing/react.ts";
import { makeAiMessage } from "./test-helpers.ts";
import { MessageDetailsDialog } from "./MessageDetailsDialog.tsx";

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
