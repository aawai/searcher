import { afterEach, describe, expect, test, vi } from "vitest";
import { aiStage } from "@shared/ai/rollout.ts";
import { deploymentRollout, needsSharedApproval, requireSharedApproval, rollout } from "./rollout.ts";
import { ToolLoopGuard } from "./tool-loop-guard.ts";
import {
    ADMIN_USER,
    TEST_KEY,
    TEST_USER,
    createTestProvider,
    withAiTestStore,
} from "./test-helpers.ts";
import { AiService } from "./service.ts";

afterEach(() => {
    vi.unstubAllEnvs();
});

describe("V15 生产默认只读与回退安全（P0-02）", () => {
    test("生产环境未设 AI_ROLLOUT 时默认只读，保护遗留 shared_usage_pending", async () => {
        vi.stubEnv("NODE_ENV", "production");
        vi.stubEnv("AI_ROLLOUT", undefined);
        vi.stubEnv("AI_ROLLOUT_USERS", undefined);
        expect(deploymentRollout()).toEqual({ ...aiStage("read"), reason: "production" });
        expect(needsSharedApproval()).toBe(true);

        await withAiTestStore(async (store) => {
            await store.nativeTransaction((db) => {
                db.prepare(
                    "INSERT INTO ai_providers(id,owner_user_id,scope,name,base_url,encrypted_api_key,protocol,auth_mode,discovery_mode,enabled,manual_only,shared_usage_pending,created_at,updated_at) VALUES('p-pending',NULL,'system','Legacy','https://legacy.example/v1','k','openai-compatible','key','auto',1,0,1,1,1)",
                ).run();
                expect(() => requireSharedApproval(db, "p-pending")).toThrow("管理员");
            });
        });
    });

    test("显式 AI_ROLLOUT、非法值、空名单与名单外管理员严格降级", () => {
        vi.stubEnv("NODE_ENV", "production");
        vi.stubEnv("AI_ROLLOUT", "*=read");
        expect(deploymentRollout()).toMatchObject({ ...aiStage("read"), reason: "deployment" });

        vi.stubEnv("AI_ROLLOUT", "invalid=spec");
        expect(deploymentRollout()).toMatchObject({ ...aiStage("read"), reason: "invalid" });

        vi.stubEnv("AI_ROLLOUT", "*=send");
        vi.stubEnv("AI_ROLLOUT_USERS", "");
        expect(rollout(ADMIN_USER.id)).toMatchObject({ ...aiStage("read"), reason: "account" });
        expect(rollout(TEST_USER.id)).toMatchObject({ ...aiStage("read"), reason: "account" });
    });
});

describe("V05 100 轮连续对话与 20 次联网实问（0 阻断）", () => {
    test("同会话连续 100 轮对话及 20 次外置联网问答顺畅无阻断", async () => {
        let searchCalls = 0;
        let round = 0;
        const serviceFetch: typeof fetch = async (input, init) => {
            const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
            if (url.endsWith("/models")) {
                return Response.json({
                    object: "list",
                    data: [{ id: "gpt-4o", supports_text: true, supports_streaming: true, supports_tools: true }],
                });
            }
            if (url.includes("search.example.test")) {
                searchCalls++;
                return Response.json({
                    results: [{ title: `Hit ${searchCalls}`, url: `https://example.org/${searchCalls}`, content: `Snippet ${searchCalls}` }],
                });
            }
            if (url.endsWith("/chat/completions")) {
                round++;
                const body = JSON.parse(String(init?.body ?? "{}")) as { tools?: unknown[]; messages?: Array<{ role: string }> };
                const hasToolResult = body.messages?.some((m) => m.role === "tool");
                if (body.tools?.length && !hasToolResult) {
                    return new Response(
                        `data: {"id":"c-${round}","choices":[{"delta":{"tool_calls":[{"index":0,"id":"tc-${round}","function":{"name":"web_search","arguments":"{\\"query\\":\\"q-${round}\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n` +
                        "data: [DONE]\n\n",
                        { status: 200, headers: { "Content-Type": "text/event-stream" } },
                    );
                }
                return new Response(
                    `data: {"id":"c-${round}","choices":[{"delta":{"content":"ok-${round}"},"finish_reason":null}]}\n\n` +
                    `data: {"id":"c-${round}","choices":[{"delta":{},"finish_reason":"stop"}]}\n\n` +
                    "data: [DONE]\n\n",
                    { status: 200, headers: { "Content-Type": "text/event-stream" } },
                );
            }
            return new Response("Not Found", { status: 404 });
        };
        await withAiTestStore(async (store) => {
            const service = new AiService({ store, encryptionKey: TEST_KEY, fetchFn: serviceFetch });
            const provider = await createTestProvider(service, TEST_USER.id);
            await service.saveWebSearchConfig(ADMIN_USER.id, {
                providerType: "searxng",
                enabled: true,
                baseUrl: "https://search.example.test",
                preferNative: false,
            });
            let conversationId: string | undefined;
            for (let i = 1; i <= 100; i++) {
                const useSearch = i <= 20;
                let gotDone = false;
                let turnConversationId: string | undefined;
                for await (const ev of service.streamChat(TEST_USER.id, {
                    conversationId,
                    providerId: provider.id,
                    modelId: "gpt-4o",
                    message: `turn ${i}`,
                    tools: { webSearch: useSearch },
                })) {
                    if (ev.event === "meta") {
                        const meta = ev.data;
                        if (meta && typeof meta === "object" && "conversationId" in meta && typeof meta.conversationId === "string") {
                            turnConversationId = meta.conversationId;
                        }
                    }
                    if (ev.event === "done") gotDone = true;
                }
                expect(gotDone).toBe(true);
                expect(turnConversationId).toEqual(expect.stringMatching(/\S/));
                conversationId ??= turnConversationId;
                expect(turnConversationId).toBe(conversationId);
            }
            expect(searchCalls).toBe(20);
        });
    });
});

describe("V08 工具防死循环护栏与有效分页不误杀", () => {
    test("不同分页参数不误杀；重复无进展与连续相同错误提前进入综合", () => {
        const paging = new ToolLoopGuard();
        for (let p = 1; p <= 6; p++) {
            const decision = paging.recordToolCall({
                toolName: "webSearch",
                args: { query: "rust async", page: p },
                result: { items: [`item-${p}`] },
            });
            expect(decision.stop).toBe(false);
            expect(decision.hasNewEvidence).toBe(true);
        }

        const stuck = new ToolLoopGuard();
        let stopped = false;
        for (let i = 0; i < 6; i++) {
            const d = stuck.recordToolCall({
                toolName: "webSearch",
                args: { query: "same" },
                result: { items: ["dup"] },
            });
            if (d.stop) {
                stopped = true;
                break;
            }
        }
        expect(stopped).toBe(true);

        const errLoop = new ToolLoopGuard();
        let errStopped = false;
        for (let i = 0; i < 6; i++) {
            const d = errLoop.recordToolCall({
                toolName: "webSearch",
                args: { query: `q-${i}` },
                error: "HTTP 502 Bad Gateway",
            });
            if (d.stop) {
                errStopped = true;
                break;
            }
        }
        expect(errStopped).toBe(true);
    });

    test("V08 端到端单次多步联网任务完成 ≥13 次有效内部调用并正常综合输出", async () => {
        let modelCalls = 0;
        let searchCalls = 0;
        const serviceFetch: typeof fetch = async (input) => {
            const url = String(input);
            if (url.endsWith("/models")) {
                return new Response(
                    JSON.stringify({ data: [{ id: "gpt-4o", object: "model", created: 0, owned_by: "openai" }] }),
                    { status: 200, headers: { "Content-Type": "application/json" } },
                );
            }
            if (url.includes("search.example.test")) {
                searchCalls++;
                return new Response(
                    JSON.stringify({
                        results: [{ title: `Page ${searchCalls}`, url: `https://example.org/p/${searchCalls}`, content: `evidence-${searchCalls}` }],
                    }),
                    { status: 200, headers: { "Content-Type": "application/json" } },
                );
            }
            if (url.endsWith("/chat/completions")) {
                modelCalls++;
                if (modelCalls <= 6) {
                    return new Response(
                        `data: {"id":"m-${modelCalls}","choices":[{"delta":{"tool_calls":[{"index":0,"id":"tc-${modelCalls}","function":{"name":"web_search","arguments":"{\\"query\\":\\"topic page ${modelCalls}\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n` +
                        "data: [DONE]\n\n",
                        { status: 200, headers: { "Content-Type": "text/event-stream" } },
                    );
                }
                return new Response(
                    `data: {"id":"m-${modelCalls}","choices":[{"delta":{"content":"synthesized-final"},"finish_reason":null}]}\n\n` +
                    `data: {"id":"m-${modelCalls}","choices":[{"delta":{},"finish_reason":"stop"}]}\n\n` +
                    "data: [DONE]\n\n",
                    { status: 200, headers: { "Content-Type": "text/event-stream" } },
                );
            }
            return new Response("Not Found", { status: 404 });
        };
        await withAiTestStore(async (store) => {
            const service = new AiService({ store, encryptionKey: TEST_KEY, fetchFn: serviceFetch });
            const provider = await createTestProvider(service, TEST_USER.id);
            await service.saveWebSearchConfig(ADMIN_USER.id, {
                providerType: "searxng",
                enabled: true,
                baseUrl: "https://search.example.test",
                preferNative: false,
            });
            let gotDone = false;
            let text = "";
            for await (const ev of service.streamChat(TEST_USER.id, {
                providerId: provider.id,
                modelId: "gpt-4o",
                message: "multi-step research",
                tools: { webSearch: true },
            })) {
                if (ev.event === "token") text += String(ev.data);
                if (ev.event === "done") gotDone = true;
            }
            expect(gotDone).toBe(true);
            expect(text).toContain("synthesized-final");
            expect(modelCalls).toBe(7);
            expect(searchCalls).toBe(6);
            expect(modelCalls + searchCalls).toBeGreaterThanOrEqual(13);
        });
    });
});
