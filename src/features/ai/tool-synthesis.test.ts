import { assertEquals, assertStringIncludes } from "@std/assert";
import {
    buildFinalSynthesisMessages,
    containsRawToolMarkup,
    RawToolMarkupStreamGuard,
    stripRawToolMarkup,
} from "./tool-synthesis.ts";
import { ADMIN_USER, TEST_KEY, withAiTestStore } from "./test-helpers.ts";
import { AiService } from "./service.ts";

function sseResponse(lines: string[]): Response {
    const payload = lines.join("\n\n") + "\n\n";
    return new Response(
        new ReadableStream({
            start(controller) {
                controller.enqueue(new TextEncoder().encode(payload));
                controller.close();
            },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
    );
}

Deno.test("tool-synthesis: stripRawToolMarkup removes DeepSeek DSML blocks and preserves normal text", () => {
    const leaked = `\n\n<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="fetch_webpage">\n<｜｜DSML｜｜ parameter name="url" string="true">https://example.com</｜｜DSML｜｜ parameter>\n</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>`;
    assertEquals(containsRawToolMarkup(leaked), true);
    assertEquals(stripRawToolMarkup(leaked), "");

    const mixed = `根据检索结果，锦联国际是亚马逊 FIST 承运商。${leaked}`;
    assertEquals(
        stripRawToolMarkup(mixed),
        "根据检索结果，锦联国际是亚马逊 FIST 承运商。",
    );

    const normal = "2 < 5 且 3 > 1，<html>普通代码说明</html>";
    assertEquals(containsRawToolMarkup(normal), false);
    assertEquals(stripRawToolMarkup(normal), normal);
});

Deno.test("tool-synthesis: RawToolMarkupStreamGuard suppresses split DSML tokens without blocking normal < text", () => {
    const guard1 = new RawToolMarkupStreamGuard();
    const out1 = [
        guard1.push("你好 "),
        guard1.push("1 < 2"),
        guard1.push(" 完成"),
        guard1.flush(),
    ].join("");
    assertEquals(guard1.suppressed, false);
    assertEquals(out1, "你好 1 < 2 完成");

    const guard2 = new RawToolMarkupStreamGuard();
    const out2 = [
        guard2.push("前缀"),
        guard2.push("<｜"),
        guard2.push("｜DSML｜"),
        guard2.push('｜ calls><｜｜DSML｜｜ invoke name="web_search"></｜｜DSML｜｜ calls>'),
        guard2.flush(),
    ].join("");
    assertEquals(guard2.suppressed, true);
    assertEquals(out2, "前缀");
});

Deno.test("tool-synthesis: buildFinalSynthesisMessages omits tool roles and bounds evidence", () => {
    const messages = buildFinalSynthesisMessages(
        [
            { role: "system", content: "You are helpful." },
            { role: "user", content: "Question?" },
            {
                role: "assistant",
                content: "<｜｜DSML｜｜ calls>old leak</｜｜DSML｜｜ calls>",
            },
        ],
        [
            {
                toolName: "web_search",
                args: { query: "test" },
                output: "x".repeat(4000),
            },
        ],
    );

    assertEquals(messages.some((m) => m.role === "tool" || Boolean(m.tool_calls)), false);
    const last = messages[messages.length - 1];
    assertEquals(last.role, "system");
    assertStringIncludes(String(last.content), "web_search");
    assertStringIncludes(String(last.content), "严禁再次调用工具");
    assertStringIncludes(String(last.content), "[已截断]");
});

Deno.test("AiChatStreamOrchestrator: forced final round uses plain synthesis messages and recovers from leaked DSML", async () => {
    const chatRequests: Array<Record<string, unknown>> = [];
    let chatCallCount = 0;

    const fakeFetch: typeof fetch = (input, init) => {
        const url = String(input);
        if (url.endsWith("/models")) {
            return Promise.resolve(
                new Response(
                    JSON.stringify({ data: [{ id: "deepseek-flash" }] }),
                    { status: 200 },
                ),
            );
        }
        if (url.includes("google.serper.dev")) {
            return Promise.resolve(
                new Response(
                    JSON.stringify({
                        organic: [{
                            title: "FIST 公告",
                            link: "https://example.com/fist",
                            snippet: "官方公告确认了首批承运商名单。",
                        }],
                    }),
                    { status: 200 },
                ),
            );
        }
        if (url.includes("/chat/completions")) {
            chatCallCount += 1;
            const body = JSON.parse(String(init?.body ?? "{}")) as Record<
                string,
                unknown
            >;
            chatRequests.push(body);

            // Round 1: normal tool call
            if (chatCallCount === 1) {
                return Promise.resolve(
                    sseResponse([
                        `data: ${
                            JSON.stringify({
                                choices: [{
                                    delta: {
                                        tool_calls: [{
                                            index: 0,
                                            id: "call_1",
                                            function: {
                                                name: "web_search",
                                                arguments: JSON.stringify({
                                                    query: "FIST 承运商",
                                                }),
                                            },
                                        }],
                                    },
                                }],
                            })
                        }`,
                        "data: [DONE]",
                    ]),
                );
            }

            // Round 2: model leaks raw DSML instead of structured tool_calls
            if (chatCallCount === 2) {
                return Promise.resolve(
                    sseResponse([
                        `data: ${
                            JSON.stringify({
                                choices: [{
                                    delta: {
                                        content:
                                            '<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="web_search"></｜｜DSML｜｜ calls>',
                                    },
                                }],
                            })
                        }`,
                        "data: [DONE]",
                    ]),
                );
            }

            // Forced synthesis round: should have no tools and no role=tool messages
            return Promise.resolve(
                sseResponse([
                    `data: ${
                        JSON.stringify({
                            choices: [{
                                delta: {
                                    content: "根据检索结果，官方公告已确认名单。",
                                },
                            }],
                        })
                    }`,
                    "data: [DONE]",
                ]),
            );
        }
        return Promise.resolve(new Response("{}", { status: 404 }));
    };

    await withAiTestStore(async (store) => {
        const service = new AiService({
            store,
            encryptionKey: TEST_KEY,
            fetchFn: fakeFetch,
        });
        await service.saveWebSearchConfig(ADMIN_USER.id, {
            providerType: "serper",
            enabled: true,
            apiKey: "serper-key",
        });
        const provider = await service.createProvider(
            ADMIN_USER.id,
            {
                name: "DeepSeekProxy",
                baseUrl: "http://127.0.0.1:8317/v1",
                apiKey: "proxy-key",
                scope: "system",
            },
            true,
        );
        const models = await service.listModels(ADMIN_USER.id, provider.id, true);
        const model = models[0];

        const tokens: string[] = [];
        for await (
            const ev of service.streamChat(ADMIN_USER.id, {
                providerId: provider.id,
                modelId: model.modelId,
                message: "查一下 FIST 承运商",
                tools: { webSearch: true },
            })
        ) {
            if (ev.event === "token" && typeof ev.data === "string") {
                tokens.push(ev.data);
            }
        }

        const combined = tokens.join("");
        assertEquals(combined.includes("DSML"), false);
        assertEquals(combined, "根据检索结果，官方公告已确认名单。");

        // Verify forced synthesis round payload has no tools and no tool-role messages
        assertEquals(chatRequests.length, 3);
        const finalReq = chatRequests[2];
        assertEquals(finalReq.tools, undefined);
        const finalMessages = finalReq.messages as Array<Record<string, unknown>>;
        assertEquals(
            finalMessages.some((m) =>
                m.role === "tool" || Boolean(m.tool_calls)
            ),
            false,
        );
        assertStringIncludes(
            String(finalMessages[finalMessages.length - 1].content),
            "官方公告确认了首批承运商名单",
        );
    });
});
