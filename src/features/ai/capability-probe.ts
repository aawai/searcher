import * as v from "valibot";
import sharp from "sharp";
import { purposes } from "@shared/ai/capability.ts";
import { outputTokenLimit } from "@shared/ai/model-capabilities.ts";
import { AiServiceError } from "./errors.ts";
import { configurationId } from "./capability-policy.ts";
import type { AiProviderService } from "./provider-service.ts";
import type { TaskExecutor, AttemptUsage } from "./task-executor.ts";
import { decryptApiKey } from "./crypto.ts";
import { imageSizes, receiveOriginal, requestOriginal } from "./image-protocol.ts";
import {
    outputIncomplete,
    streamOpenAIChat,
    type OpenAIChatCompletionRequest,
} from "./client.ts";
import { streamOpenAIResponses } from "./responses-client.ts";
import { streamGeminiSearch } from "./gemini-search-client.ts";
import {
    resolveEffectiveCapability,
    resolveReasoningTransport,
} from "./model-capabilities.ts";
import { buildProviderGenerationParams } from "./reasoning.ts";

export const ProbeFields = {
    modelPk: v.pipe(v.string(), v.minLength(1), v.maxLength(120)),
    purpose: v.picklist(purposes),
    configurationId: v.pipe(v.string(), v.length(64)),
    confirmCall: v.literal(true),
};
const probe = v.strictObject(ProbeFields);
export function createCapabilityExecutor(
    providers: AiProviderService,
    fetchFn: typeof fetch,
    encryptionKey: string | undefined,
    now: () => number,
): TaskExecutor {
    async function target(userId: string, payload: unknown) {
        const parsed = v.safeParse(probe, payload);
        if (!parsed.success)
            throw new AiServiceError("请确认单项验证和可能产生的费用", 400);
        const { modelPk, purpose, configurationId } = parsed.output;
        const selected = await providers.resolveProbe(
            userId,
            purpose,
            modelPk,
            configurationId,
        );
        const image =
            purpose === "imageGeneration" || purpose === "imageEditing";
        return { ...selected, purpose, image };
    }
    return {
        guard(db, { userId, payload }) {
            // Close the authorization/dispatch race on the ledger's write connection.
            const { modelPk, configurationId: expected } = v.parse(
                probe,
                payload,
            );
            const row = db
                .prepare(`SELECT p.id,p.owner_user_id,p.scope,p.base_url,p.encrypted_api_key,p.discovery_mode,
                m.model_id,m.metadata_json,m.supports_text,m.supports_streaming,m.supports_vision,m.supports_tools
                FROM ai_models m JOIN ai_providers p ON p.id=m.provider_id JOIN users u ON u.id=?
                WHERE u.disabled=0 AND m.id=? AND p.enabled=1 AND m.enabled=1 AND m.visible_to_users=1
                AND ((p.scope='user' AND p.owner_user_id=u.id) OR (p.scope='system' AND u.role='admin'))`)
                .get(userId, modelPk);
            if (!row) throw new AiServiceError("模型不存在", 404);
            const current = configurationId(
                {
                    id: String(row.id),
                    ownerUserId: row.owner_user_id as string | null,
                    scope: row.scope as "user" | "system",
                    baseUrl: String(row.base_url),
                    encryptedApiKey: String(row.encrypted_api_key),
                    discoveryMode: row.discovery_mode as
                        | "auto"
                        | "openai-compatible"
                        | "cliproxyapi",
                    enabled: true,
                },
                {
                    id: modelPk,
                    modelId: String(row.model_id),
                    metadataJson: row.metadata_json as string | null,
                    enabled: true,
                    visibleToUsers: true,
                    supportsText: Boolean(row.supports_text),
                    supportsStreaming: Boolean(row.supports_streaming),
                    supportsVision: Boolean(row.supports_vision),
                    supportsTools: Boolean(row.supports_tools),
                },
            );
            if (current !== expected)
                throw new AiServiceError("模型配置已变更，请重新确认", 409);
        },
        async authorize({ userId, payload }) {
            const selected = await target(userId, payload);
            return {
                providerId: selected.provider.id,
                modelId: selected.model.modelId,
                authorizationVersion: selected.configurationId,
                budget: { maxCalls: 1, maxImages: selected.image ? 1 : 0 },
            };
        },
        async execute(ctx) {
            const { model, provider, dto, purpose, image, imageProtocol } =
                await target(ctx.userId, ctx.payload);
            const apiKey = await decryptApiKey(
                provider.encryptedApiKey,
                encryptionKey,
            );
            const signal = AbortSignal.any([
                ctx.signal,
                AbortSignal.timeout(image ? 60000 : 30000),
            ]);
            const usage: AttemptUsage = {};
            const color = ["red", "green", "blue"][
                crypto.getRandomValues(new Uint8Array(1))[0] % 3
            ];
            const sample =
                purpose === "vision" || purpose === "imageEditing"
                    ? await sharp({
                          create: {
                              width: 128,
                              height: 128,
                              channels: 3,
                              background: color,
                          },
                      })
                          .png()
                          .toBuffer()
                    : null;
            const request: OpenAIChatCompletionRequest = {
                model: model.modelId,
                messages: [{ role: "user", content: "Reply with OK." }],
                ...outputTokenLimit(model.modelId, 160, dto.isReasoningStrict),
            };
            if (purpose === "vision" && sample)
                request.messages[0].content = [
                    {
                        type: "text",
                        text: "Name the color of the square in English. Only one word.",
                    },
                    {
                        type: "image_url",
                        image_url: {
                            url:
                                "data:image/png;base64," +
                                sample.toString("base64"),
                        },
                    },
                ];
            if (purpose === "tools") {
                request.messages[0].content = "Call the probe function once.";
                request.tools = [
                    {
                        type: "function",
                        function: {
                            name: "probe",
                            description: "Confirm the test",
                            parameters: { type: "object", properties: {} },
                        },
                    },
                ];
                request.tool_choice = {
                    type: "function",
                    function: { name: "probe" },
                };
            }
            if (purpose === "nativeWebSearch")
                request.messages[0].content =
                    "Search the web for example.com and cite the source.";
            if (purpose === "reasoning") {
                const reasoningEffort = dto.reasoningEfforts.find(
                    (e) => e !== "none" && e !== "auto",
                );
                if (!reasoningEffort)
                    throw new AiServiceError("请配置可用的推理等级", 400);
                Object.assign(
                    request,
                    buildProviderGenerationParams(
                        { reasoningEffort },
                        resolveEffectiveCapability(
                            model.metadataJson,
                            model.modelId,
                        ),
                        resolveReasoningTransport(model.metadataJson),
                    ),
                );
                request.messages[0].content =
                    "Compute 137 times 11. Return only the number.";
            }
            let status = 0;
            let terminal = false;
            let inconclusive = false;
            const boundedFetch: typeof fetch = async (input, init) => {
                const response = await fetchFn(input, {
                    ...init,
                    signal: init?.signal
                        ? AbortSignal.any([signal, init.signal])
                        : signal,
                    redirect: "error",
                });
                status = response.status;
                return response;
            };
            const attemptId = await ctx.reserve({ images: image ? 1 : 0 });
            await ctx.dispatch(attemptId);
            let reason: string | null = null;
            try {
                if (image) {
                    const response = await requestOriginal({
                        baseUrl: provider.baseUrl,
                        apiKey,
                        modelId: model.modelId,
                        protocol: imageProtocol,
                        size: imageSizes[imageProtocol][0],
                        prompt: "Draw one small yellow circle on a white background.",
                        reference: sample
                            ? { bytes: sample, mimeType: "image/png" }
                            : undefined,
                        signal,
                        fetchFn: boundedFetch,
                    });
                    const original = await receiveOriginal(
                        response,
                        fetchFn,
                        usage,
                        (id) => ctx.accepted(attemptId, id),
                    );
                    terminal = true;
                    if (!original) inconclusive = true;
                } else {
                    const stream =
                        purpose !== "nativeWebSearch"
                            ? streamOpenAIChat
                            : dto.nativeWebSearchMode === "gemini_native"
                              ? streamGeminiSearch
                              : streamOpenAIResponses;
                    let text = "",
                        overflow = false,
                        tools = false,
                        sources = false;
                    for await (const event of stream(
                        provider.baseUrl,
                        apiKey,
                        request,
                        boundedFetch,
                        signal,
                    )) {
                        // Ignore leading whitespace; beyond the buffer only whitespace is valid.
                        if (event.type === "token" && !overflow) {
                            const token = event.token ?? "";
                            const start = text ? 0 : token.search(/\S/);
                            if (start >= 0) {
                                const end = start + 512 - text.length;
                                text += token.slice(start, end);
                                overflow = token.length > end && /\S/.test(token.slice(end));
                            }
                        }
                        if (event.type === "sources" && event.sources?.length)
                            sources = true;
                        if (
                            event.type === "tool_calls" &&
                            event.toolCalls?.some((c) => c.name === "probe")
                        )
                            tools = true;
                        if (event.type === "done" || event.type === "tool_calls") {
                            terminal = true;
                            usage.inputTokens = event.inputTokens;
                            usage.outputTokens = event.outputTokens;
                        }
                        if (event.type === "error" || outputIncomplete(event)) {
                            inconclusive = true;
                            break;
                        }
                    }
                    if (!inconclusive) {
                        if (purpose === "tools") {
                            if (!tools) reason = "未返回指定的工具调用";
                        } else if (purpose === "nativeWebSearch" && !sources)
                            reason = "未返回联网来源";
                        else if (
                            purpose === "vision" &&
                            (overflow || text
                                .toLowerCase()
                                .trim()
                                .replace(/[.。]$/, "") !== color)
                        )
                            reason = "未正确识别测试图片";
                        else if (
                            purpose === "reasoning" &&
                            (overflow || text.trim() !== "1507")
                        )
                            reason = "推理测试未返回正确结果";
                        else if (!text.trim()) reason = "服务商未返回内容";
                    }
                }
            } catch {
                inconclusive = true;
            }
            const refused = status >= 400 && status < 500 && status !== 408;
            if (refused && image) usage.images = 0;
            if (!refused && (!terminal || (!image && status === 202) || status >= 300 || signal.aborted))
                throw new AiServiceError("调用结果未知，请先核对用量", 502);
            // Request, credential and transport errors aren't evidence about a model.
            if (status >= 300 || inconclusive)
                return {
                    status: "failed",
                    reason: status >= 300
                        ? `服务商请求失败（HTTP ${status}），已保留原能力判定`
                        : "检测响应不完整，已保留原能力判定",
                    finalAttempt: { attemptId, usage },
                };
            const checkedAt = now();
            return {
                status: reason ? "failed" : "succeeded",
                reason: reason ?? undefined,
                finalAttempt: { attemptId, usage },
                commit(db) {
                    db.prepare(
                        "INSERT INTO ai_capability_checks(model_pk,purpose,configuration_id,checked_at,reason) VALUES(?,?,?,?,?) ON CONFLICT(model_pk,purpose) DO UPDATE SET configuration_id=excluded.configuration_id, checked_at=excluded.checked_at, reason=excluded.reason WHERE checked_at<=excluded.checked_at",
                    ).run(
                        model.id,
                        purpose,
                        configurationId(provider, model, purpose),
                        checkedAt,
                        reason,
                    );
                },
            };
        },
    };
}
