import { guardDispatchModel } from "./dispatch-model.ts";
import * as v from "valibot";
import sharp from "sharp";
import { purposes } from "@shared/ai/capability.ts";
import { outputTokenLimit } from "@shared/ai/model-capabilities.ts";
import { AiServiceError } from "./errors.ts";
import { configurationId } from "./capability-policy.ts";
import type { AiProviderService } from "./provider-service.ts";
import type { TaskExecutor, AttemptUsage } from "./task-executor.ts";
import { readProviderKey } from "./crypto.ts";
import { imageSizes, receiveOriginal, requestOriginal } from "./image-protocol.ts";
import {
    outputIncomplete,
    streamUsage,
    type OpenAIChatCompletionRequest,
} from "./client.ts";
import { streamProviderChat } from "./provider-chat.ts";
import {
    resolveEffectiveCapability,
    resolveReasoningTransport,
} from "./model-capabilities.ts";
import { buildProviderGenerationParams } from "./reasoning.ts";

export const ProbeFields = {
    modelPk: v.pipe(v.string(), v.minLength(1), v.maxLength(120)),
    purpose: v.picklist(purposes),
    configurationId: v.pipe(v.string(), v.length(64)),
};
const probe = v.strictObject({ ...ProbeFields, confirmCall: v.optional(v.literal(true)) });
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
        const mode = selected.dto.nativeWebSearchMode;
        const search = purpose === "nativeWebSearch" && (mode === "gemini_native" || mode === "openai_responses")
            ? mode : undefined;
        if (purpose === "nativeWebSearch" && !search) throw new AiServiceError("请先配置联网协议");
        return { ...selected, purpose, image, search };
    }
    return {
        guard(db, { userId, payload }) {
            const { modelPk, configurationId: expected, purpose } = v.parse(probe, payload);
            guardDispatchModel(db, userId, modelPk, expected, purpose, true);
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
            const { model, provider, dto, purpose, image, imageProtocol, search } =
                await target(ctx.userId, ctx.payload);
            const apiKey = await readProviderKey(
                provider,
                encryptionKey,
            );
            const signal = AbortSignal.any([
                ctx.signal,
                AbortSignal.timeout(image ? 60000 : 30000),
            ]);
            const usage: AttemptUsage = { inputImages: purpose === "vision" || purpose === "imageEditing" ? 1 : 0 };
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
                        resolveReasoningTransport(
                            model.metadataJson,
                            provider.protocol,
                        ),
                    ),
                );
                request.messages[0].content =
                    "Compute 137 times 11. Return only the number.";
            }
            const thinkingBudget = request.thinking?.budget_tokens ?? request.thinkingConfig?.thinkingBudget ?? 0;
            const outputLimit = 160 + Math.max(0, thinkingBudget);
            Object.assign(request, outputTokenLimit(model.modelId, outputLimit, dto.isReasoningStrict));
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
                    usage.size = imageSizes[imageProtocol][0];
                    const response = await requestOriginal({
                        baseUrl: provider.baseUrl,
                        apiKey,
                        modelId: model.modelId,
                        protocol: imageProtocol,
                        providerProtocol: provider.protocol,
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
                        signal,
                    );
                    terminal = true;
                    if (!original) inconclusive = true;
                } else {
                    let text = "",
                        overflow = false,
                        tools = false,
                        sources = false;
                    for await (const event of streamProviderChat(
                        provider,
                        apiKey,
                        request,
                        boundedFetch,
                        signal,
                        search,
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
                        if (purpose === "tools" && event.type === "tool_calls") {
                            const calls = event.toolCalls;
                            tools = calls?.length === 1 && calls[0].name === "probe" &&
                                !!calls[0].id.trim() && /^\s*\{\s*\}\s*$/.test(calls[0].arguments);
                        }
                        if (event.type === "done" || event.type === "tool_calls" || event.terminalFailure) {
                            terminal = true;
                            Object.assign(usage, streamUsage(event, request.messages));
                        }
                        if (event.type === "error" && event.upstreamId)
                            await ctx.accepted(attemptId, event.upstreamId);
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
                throw new AiServiceError("调用结果未知，可能已执行，请勿重复提交", 502);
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
