import { test } from "vitest";
import { assertEquals, assertStringIncludes } from "@std/assert";
import { eq } from "drizzle-orm";
import { aiMessages } from "../../db/ai-schema.ts";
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

function deltaContentLine(content: string): string {
    return `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}`;
}

function deltaToolCallLine(
    id: string,
    query: string,
    name = "web_search",
    index = 0,
): string {
    return `data: ${JSON.stringify({
        choices: [
            {
                delta: {
                    tool_calls: [
                        {
                            index,
                            id,
                            function: {
                                name,
                                arguments: JSON.stringify({ query }),
                            },
                        },
                    ],
                },
            },
        ],
    })}`;
}

async function runToolChatScenario(options: {
    providerName?: string;
    baseUrl?: string;
    apiKey?: string;
    message: string;
    searchSnippet?: string;
    failSearches?: number;
    onChatCompletion: (
        callCount: number,
        body: Record<string, unknown>,
    ) => Response;
}) {
    const chatRequests: Array<Record<string, unknown>> = [];
    let chatCallCount = 0;
    let searchCount = 0;

    const fakeFetch: typeof fetch = (input, init) => {
        const url = String(input);
        if (url.endsWith("/models")) {
            return Promise.resolve(
                new Response(
                    JSON.stringify({
                        data: [{ id: "deepseek-flash", supports_text: true, supports_tools: true }],
                    }),
                    { status: 200 },
                ),
            );
        }
        if (url.includes("google.serper.dev")) {
            if (++searchCount <= (options.failSearches ?? 0))
                return Promise.resolve(new Response("unavailable", { status: 503 }));
            const parsedQuery = new URL(url).searchParams.get("q") ?? String(chatCallCount);
            return Promise.resolve(
                new Response(
                    JSON.stringify({
                        organic: [
                            {
                                title: "检索结果",
                                link: `https://example.com/result/${encodeURIComponent(parsedQuery)}`,
                                snippet:
                                    `${options.searchSnippet ?? "检索到的内容。"} (${parsedQuery})`,
                            },
                        ],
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
            return Promise.resolve(
                options.onChatCompletion(chatCallCount, body),
            );
        }
        return Promise.resolve(new Response("{}", { status: 404 }));
    };

    return await withAiTestStore(async (store) => {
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
                name: options.providerName ?? "DeepSeek",
                baseUrl: options.baseUrl ?? "https://api.deepseek.com",
                apiKey: options.apiKey ?? "ds-key",
                scope: "system",
            },
            true,
        );
        const [model] = await service.listModels(
            ADMIN_USER.id,
            provider.id,
            true,
        );
        await service.updateModel(
            ADMIN_USER.id,
            model.id,
            { visibleToUsers: true },
            true,
        );

        const tokens: string[] = [];
        const errors: unknown[] = [];
        let assistantMessageId = "";
        let doneEvent: { assistantMessageId: string; status: string } | null =
            null;

        for await (const ev of service.streamChat(ADMIN_USER.id, {
            providerId: provider.id,
            modelId: model.modelId,
            message: options.message,
            tools: { webSearch: true },
        })) {
            if (ev.event === "meta") {
                assistantMessageId = (ev.data as { assistantMessageId: string })
                    .assistantMessageId;
            } else if (ev.event === "token" && typeof ev.data === "string") {
                tokens.push(ev.data);
            } else if (ev.event === "error") {
                errors.push(ev.data);
            } else if (ev.event === "done") {
                doneEvent = {
                    assistantMessageId: ev.data.assistantMessageId,
                    status: ev.data.status,
                };
            }
        }

        const [saved] = await store.read((db) =>
            db
                .select()
                .from(aiMessages)
                .where(eq(aiMessages.id, assistantMessageId))
                .all(),
        );

        return {
            chatRequests,
            chatCallCount,
            searchCount,
            tokens,
            combined: tokens.join(""),
            errors,
            doneEvent,
            saved,
        };
    });
}

test("tool-synthesis: stripRawToolMarkup removes DeepSeek DSML blocks and preserves normal text", () => {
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

test("tool-synthesis: RawToolMarkupStreamGuard suppresses split DSML tokens without blocking normal < text", () => {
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
        guard2.push(
            '｜ calls><｜｜DSML｜｜ invoke name="web_search"></｜｜DSML｜｜ calls>',
        ),
        guard2.flush(),
    ].join("");
    assertEquals(guard2.suppressed, true);
    assertEquals(out2, "前缀");
});

test("tool-synthesis: buildFinalSynthesisMessages omits tool roles and bounds evidence", () => {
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

    assertEquals(
        messages.some((m) => m.role === "tool" || Boolean(m.tool_calls)),
        false,
    );
    const last = messages[messages.length - 1];
    assertEquals(last.role, "system");
    assertStringIncludes(String(last.content), "web_search");
    assertStringIncludes(String(last.content), "严禁再次调用工具");
    assertStringIncludes(String(last.content), "[已截断]");
});

for (const failSearches of [0, 3]) {
    test(`P2-05: independent search survives ${failSearches ? "repeated errors" : "duplicate calls"} in a batch`, async () => {
        const queries = failSearches ? ["a", "b", "c", "c", "independent"] : ["a", "a", "a", "independent"];
        const result = await runToolChatScenario({
            message: "分别检索并综合",
            failSearches,
            onChatCompletion(call) {
                if (call === 1) return sseResponse([
                    ...queries.map((query, i) => deltaToolCallLine(`call_${i}`, query, "web_search", i)),
                    "data: [DONE]",
                ]);
                return sseResponse([deltaContentLine("综合结果"), "data: [DONE]"]);
            },
        });
        assertEquals(result.searchCount, failSearches ? 4 : 2);
        assertEquals(result.chatCallCount, 2);
        const final = result.chatRequests[1];
        assertEquals(final.tools, undefined);
        const messages = final.messages as Array<Record<string, unknown>>;
        assertEquals(messages.some(m => m.role === "tool" || Boolean(m.tool_calls)), false);
        assertStringIncludes(String(messages.at(-1)?.content), "independent");
        assertStringIncludes(String(messages.at(-1)?.content), "检索到的内容");
        assertEquals(result.saved?.content, "综合结果");
    });
}

test("P2-05: independent calls retain paired protocol messages before synthesis", async () => {
    const result = await runToolChatScenario({
        message: "分别查询",
        onChatCompletion(call) {
            if (call === 1) return sseResponse([
                deltaToolCallLine("one", "a"),
                deltaToolCallLine("two", "b", "web_search", 1),
                "data: [DONE]",
            ]);
            if (call === 2) return sseResponse([
                deltaToolCallLine("repeat", "a"),
                deltaToolCallLine("three", "c-new", "web_search", 1),
                "data: [DONE]",
            ]);
            return sseResponse([deltaContentLine("完成"), "data: [DONE]"]);
        },
    });
    const messages = result.chatRequests[1].messages as Array<Record<string, unknown>>;
    const calls = messages.at(-3)?.tool_calls as Array<{ id: string }>;
    assertEquals(calls.map(c => c.id), ["one", "two"]);
    assertEquals(messages.slice(-2).map(m => m.tool_call_id), ["one", "two"]);
    assertEquals(result.searchCount, 3);
    assertEquals(result.chatRequests[2].tools, undefined);
    assertStringIncludes(JSON.stringify(result.chatRequests[2].messages), "c-new");
});
test("AiChatStreamOrchestrator: forced final round uses plain synthesis messages and recovers from leaked DSML", async () => {
    const result = await runToolChatScenario({
        providerName: "DeepSeekProxy",
        baseUrl: "http://127.0.0.1:8317/v1",
        apiKey: "proxy-key",
        message: "查一下 FIST 承运商",
        searchSnippet: "官方公告确认了首批承运商名单。",
        onChatCompletion(callCount) {
            if (callCount === 1) {
                return sseResponse([
                    deltaToolCallLine("call_1", "FIST 承运商"),
                    "data: [DONE]",
                ]);
            }
            if (callCount === 2) {
                return sseResponse([
                    deltaContentLine(
                        '<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="web_search"></｜｜DSML｜｜ calls>',
                    ),
                    "data: [DONE]",
                ]);
            }
            return sseResponse([
                deltaContentLine("根据检索结果，官方公告已确认名单。"),
                "data: [DONE]",
            ]);
        },
    });

    assertEquals(result.combined.includes("DSML"), false);
    assertEquals(result.combined, "根据检索结果，官方公告已确认名单。");
    assertEquals(result.chatRequests.length, 3);
    const finalReq = result.chatRequests[2];
    assertEquals(finalReq.tools, undefined);
    const finalMessages = finalReq.messages as Array<Record<string, unknown>>;
    assertEquals(
        finalMessages.some((m) => m.role === "tool" || Boolean(m.tool_calls)),
        false,
    );
    assertStringIncludes(
        String(finalMessages[finalMessages.length - 1].content),
        "官方公告确认了首批承运商名单",
    );
});

test("AiChatStreamOrchestrator: tool-round opening text still runs forced synthesis after 8 tool rounds", async () => {
    const openingText = "我会系统调研现有市场产品，从几个维度并行搜索。";
    const conclusionText = "## 调研结论\n已有部分相似产品。";

    const result = await runToolChatScenario({
        message: "市面上已有相似产品了吗",
        searchSnippet: "已存在多个相似的 AI 工作流平台。",
        onChatCompletion(callCount) {
            if (callCount <= 8) {
                const lines: string[] = [];
                if (callCount === 1) {
                    lines.push(deltaContentLine(openingText));
                }
                lines.push(
                    deltaToolCallLine(`call_${callCount}`, `调研 ${callCount}`),
                    "data: [DONE]",
                );
                return sseResponse(lines);
            }
            return sseResponse([
                deltaContentLine(conclusionText),
                "data: [DONE]",
            ]);
        },
    });

    assertEquals(result.chatRequests.length, 9);

    const round2Messages = result.chatRequests[1].messages as Array<
        Record<string, unknown>
    >;
    const round1Assistant = round2Messages.find(
        (m) => m.role === "assistant" && Array.isArray(m.tool_calls),
    );
    assertEquals(round1Assistant?.content, openingText);

    const finalReq = result.chatRequests[8];
    assertEquals(finalReq.tools, undefined);
    const finalMessages = finalReq.messages as Array<Record<string, unknown>>;
    assertEquals(
        finalMessages.some((m) => m.role === "tool" || Boolean(m.tool_calls)),
        false,
    );

    const expectedContent = `${openingText}\n\n${conclusionText}`;
    assertEquals(result.combined, expectedContent);
    assertEquals(result.doneEvent?.status, "complete");
    assertEquals(result.saved?.status, "complete");
    assertEquals(result.saved?.content, expectedContent);
});

test("AiChatStreamOrchestrator: tool-round opening text with single trailing newline recovers from pure DSML leak", async () => {
    const openingText = "我先查一下资料。\n";
    const conclusionText = "## 最终答案\n已查到结果。";

    const result = await runToolChatScenario({
        providerName: "DeepSeekProxy",
        baseUrl: "http://127.0.0.1:8317/v1",
        apiKey: "proxy-key",
        message: "查一下资料",
        searchSnippet: "已查到权威资料。",
        onChatCompletion(callCount) {
            if (callCount === 1) {
                return sseResponse([
                    deltaContentLine(openingText),
                    deltaToolCallLine("call_1", "权威资料"),
                    "data: [DONE]",
                ]);
            }
            if (callCount === 2) {
                return sseResponse([
                    deltaContentLine(
                        '<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="web_search"></｜｜DSML｜｜ calls>',
                    ),
                    "data: [DONE]",
                ]);
            }
            return sseResponse([
                deltaContentLine(conclusionText),
                "data: [DONE]",
            ]);
        },
    });

    assertEquals(result.chatRequests.length, 3);
    assertEquals(result.chatRequests[2].tools, undefined);
    assertEquals(result.combined.includes("DSML"), false);
    assertEquals(result.combined, `我先查一下资料。\n\n${conclusionText}`);
    assertEquals(result.doneEvent?.status, "complete");
});

test("AiChatStreamOrchestrator: avoids extra blank lines for leading whitespace before DSML and split newline tokens", async () => {
    const result = await runToolChatScenario({
        providerName: "DeepSeekProxy",
        baseUrl: "http://127.0.0.1:8317/v1",
        apiKey: "proxy-key",
        message: "查一下资料",
        searchSnippet: "已查到权威资料。",
        onChatCompletion(callCount) {
            if (callCount === 1) {
                return sseResponse([
                    deltaContentLine("我先查一下资料。"),
                    deltaToolCallLine("call_1", "权威资料"),
                    "data: [DONE]",
                ]);
            }
            if (callCount === 2) {
                return sseResponse([
                    deltaContentLine("\n"),
                    deltaContentLine(
                        '<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="web_search"></｜｜DSML｜｜ calls>',
                    ),
                    "data: [DONE]",
                ]);
            }
            return sseResponse([
                deltaContentLine("\n"),
                deltaContentLine("## 结论"),
                deltaContentLine("\n完成。"),
                "data: [DONE]",
            ]);
        },
    });

    assertEquals(result.chatRequests.length, 3);
    assertEquals(result.combined.includes("DSML"), false);
    assertEquals(result.combined, "我先查一下资料。\n\n## 结论\n完成。");
    assertEquals(result.doneEvent?.status, "complete");
});

test("AiChatStreamOrchestrator: emits error and marks failed without overwriting content when forced synthesis returns empty", async () => {
    const openingText = "我先查一下相关产品。";

    const withOpening = await runToolChatScenario({
        message: "有相似产品吗",
        searchSnippet: "产品信息。",
        onChatCompletion(callCount) {
            if (callCount <= 8) {
                const lines: string[] = [];
                if (callCount === 1) {
                    lines.push(deltaContentLine(openingText));
                }
                lines.push(
                    deltaToolCallLine(`call_${callCount}`, `q${callCount}`),
                    "data: [DONE]",
                );
                return sseResponse(lines);
            }
            return sseResponse(["data: [DONE]"]);
        },
    });

    assertEquals(withOpening.chatCallCount, 9);
    assertEquals(withOpening.doneEvent, null);
    assertEquals(withOpening.errors, [
        "工具调用次数过多，未能生成完整回答，请重试",
    ]);
    assertEquals(withOpening.saved?.status, "failed");
    assertEquals(withOpening.saved?.content, openingText);

    const withoutOpening = await runToolChatScenario({
        message: "有相似产品吗",
        searchSnippet: "产品信息。",
        onChatCompletion(callCount) {
            if (callCount <= 8) {
                return sseResponse([
                    deltaToolCallLine(`call_${callCount}`, `q${callCount}`),
                    "data: [DONE]",
                ]);
            }
            return sseResponse(["data: [DONE]"]);
        },
    });

    assertEquals(withoutOpening.chatCallCount, 9);
    assertEquals(withoutOpening.doneEvent, null);
    assertEquals(withoutOpening.errors, [
        "工具调用次数过多，未能生成完整回答，请重试",
    ]);
    assertEquals(withoutOpening.saved?.status, "failed");
    assertEquals(withoutOpening.saved?.content, "");
});
