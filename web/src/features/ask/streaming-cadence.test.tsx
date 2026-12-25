import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { withMounted } from "../../testing/react.ts";
import {
    type StreamingCadenceInput,
    useStreamingCadence,
} from "./streaming-cadence.ts";

function CadenceProbe(props: StreamingCadenceInput) {
    const state = useStreamingCadence(props);
    return (
        <div
            data-probe
            data-exiting-thinking={state.exitingThinkingLabel ?? ""}
            data-arriving={state.bodyArriving ? "true" : "false"}
            data-caret={state.streamCaretState ?? ""}
            data-just-settled={state.justSettled ? "true" : "false"}
        />
    );
}

test("useStreamingCadence: thinking -> first token -> ink caret -> settled action bar reveal", async () => {
    await withMounted(async (ctx) => {
        // 1. Thinking phase
        await ctx.render(
            <CadenceProbe
                messageId="a-1"
                isStreaming
                hasContent={false}
                thinkingLabel="正在思考…"
            />,
        );
        await ctx.actFlush(() => {}, 10);

        const probe = () => ctx.mustQuery("[data-probe]", ctx.host);
        assertEquals(probe().getAttribute("data-exiting-thinking"), "");
        assertEquals(probe().getAttribute("data-arriving"), "false");
        assertEquals(probe().getAttribute("data-caret"), "");
        assertEquals(probe().getAttribute("data-just-settled"), "false");

        // 2. First token arrives
        await ctx.render(
            <CadenceProbe
                messageId="a-1"
                isStreaming
                hasContent
                thinkingLabel="正在思考…"
            />,
        );
        await ctx.actFlush(() => {}, 10);

        assertEquals(probe().getAttribute("data-exiting-thinking"), "正在思考…");
        assertEquals(probe().getAttribute("data-arriving"), "true");
        assertEquals(probe().getAttribute("data-caret"), "active");
        assertEquals(probe().getAttribute("data-just-settled"), "false");

        // 3. Stream completes
        await ctx.render(
            <CadenceProbe
                messageId="a-1"
                isStreaming={false}
                hasContent
                thinkingLabel="正在思考…"
            />,
        );
        await ctx.actFlush(() => {}, 10);

        assertEquals(probe().getAttribute("data-caret"), "exiting");
        assertEquals(probe().getAttribute("data-just-settled"), "true");

        // 4. Timers settle cleanly
        await ctx.actFlush(() => {}, 260);
        assertEquals(probe().getAttribute("data-exiting-thinking"), "");
        assertEquals(probe().getAttribute("data-arriving"), "false");
        assertEquals(probe().getAttribute("data-caret"), "");
        assertEquals(probe().getAttribute("data-just-settled"), "true");
    });
});

test("useStreamingCadence: completed history message stays at rest without animation flags", async () => {
    await withMounted(async (ctx) => {
        await ctx.render(
            <CadenceProbe
                messageId="a-history"
                isStreaming={false}
                hasContent
                thinkingLabel="正在思考…"
            />,
        );
        await ctx.actFlush(() => {}, 10);

        const probe = ctx.mustQuery("[data-probe]", ctx.host);
        assertEquals(probe.getAttribute("data-exiting-thinking"), "");
        assertEquals(probe.getAttribute("data-arriving"), "false");
        assertEquals(probe.getAttribute("data-caret"), "");
        assertEquals(probe.getAttribute("data-just-settled"), "false");
    });
});
