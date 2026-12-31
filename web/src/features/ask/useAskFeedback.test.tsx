import { expect, test } from "vitest";
import { withMounted } from "../../testing/react.ts";
import { type AskFeedback, useAskFeedback } from "./useAskFeedback.ts";

test("read recovery does not clear a lease warning; stale callbacks cannot write into a later visit or draft", () =>
    withMounted(async ({ render, actFlush }) => {
        let active!: AskFeedback;
        function Panel({ owner = "one", route }: { owner?: string; route?: string }) {
            active = useAskFeedback(owner, route);
            return null;
        }
        await render(<Panel route="a" />);
        const first = active.channel;
        await actFlush(() => {
            first.report("lease", "临时对话可能丢失");
            first.read("网络异常");
            first.history("历史未更新");
        });
        await actFlush(() => first.read(null));
        expect(active.messages).toEqual({ lease: "临时对话可能丢失", history: "历史未更新" });
        await render(<Panel route="b" />);
        await render(<Panel route="a" />);
        await actFlush(() => {
            active.channel.history("当前历史未更新");
            first.history(null);
            first.read("过期错误");
        });
        expect(active.messages).toEqual({ history: "当前历史未更新" });
        const oldOwner = active.channel;
        await render(<Panel owner="two" route="a" />);
        await actFlush(() => oldOwner.send("另一个账户"));
        expect(active.messages).toEqual({});
        await render(<Panel owner="two" />);
        const priorDraft = active.channel;
        await actFlush(() => priorDraft.newDraft());
        await actFlush(() => priorDraft.send("前一份草稿"));
        expect(active.messages).toEqual({});
    }));
