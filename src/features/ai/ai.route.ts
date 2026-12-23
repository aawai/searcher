import type { AiStreamDonePayload } from "@shared/contracts.ts";
import { STATUS_CODE } from "@std/http";
import { eq } from "drizzle-orm";
import type { Context } from "hono";
import { jsonFields, param, validator } from "@internal/validator/hono.ts";
import {
    type ErrorStatusCode,
    sseResponse,
} from "@internal/hono/middleware/response.ts";
import type { Routes } from "@internal/hono/routes.ts";
import * as v from "@valibot/valibot";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import { aiBlobs } from "../../db/ai-schema.ts";
import { decodeBase64ToBytes } from "../../internal/storage/binary-asset-store.ts";
import { AiService, AiServiceError } from "./service.ts";
import { OpenAIClientError } from "./client.ts";
import {
    AttachmentValidationError,
    validateAttachments,
} from "./attachments.ts";
import { withAdmin } from "../auth/middleware.ts";
import {
    CANONICAL_REASONING_EFFORTS,
    isStrictReasoningModel,
    NATIVE_WEB_SEARCH_MODES,
    parseModelMetadata,
    resolveEffectiveCapabilityFromMetadata,
    resolveReasoningTransportFromMetadata,
} from "./model-capabilities.ts";
import {
    buildProviderGenerationParams,
    ReasoningValidationError,
    resolveEffectiveReasoningEffort,
} from "./reasoning.ts";
import {
    DEFAULT_ICON_STYLE_ID,
    ICON_PROMPT_MAX_LENGTH,
} from "@shared/icon-prompts.ts";
import { WebAppIconService } from "../webapp-icons/service.ts";
import { IMAGE_PROTOCOLS, WEB_SEARCH_PROVIDER_TYPES } from "./types.ts";
import type { ChatStreamRequest, ReasoningOverride } from "./types.ts";

const ProviderNameSchema = v.pipe(
    v.string("服务商名称必须为字符串"),
    v.trim(),
    v.minLength(1, "服务商名称不能为空"),
    v.maxLength(100, "服务商名称最多 100 个字符"),
);

const BaseUrlSchema = v.pipe(
    v.string("Base URL 必须为字符串"),
    v.trim(),
    v.minLength(1, "Base URL 不能为空"),
    v.maxLength(2048, "Base URL 过长"),
);

const ApiKeySchema = v.pipe(
    v.string("API Key 必须为字符串"),
    v.trim(),
    v.minLength(1, "API Key 不能为空"),
);

const ScopeSchema = v.optional(v.picklist(["system", "user"]));
const BooleanSchema = v.optional(v.boolean());
const DiscoveryModeSchema = v.optional(
    v.picklist(["auto", "openai-compatible", "cliproxyapi"]),
);

const CreateProviderFields = {
    name: ProviderNameSchema,
    baseUrl: BaseUrlSchema,
    apiKey: ApiKeySchema,
    scope: ScopeSchema,
    discoveryMode: DiscoveryModeSchema,
    enabled: BooleanSchema,
};

const UpdateProviderFields = {
    name: v.optional(ProviderNameSchema),
    baseUrl: v.optional(BaseUrlSchema),
    apiKey: v.optional(ApiKeySchema),
    scope: ScopeSchema,
    discoveryMode: DiscoveryModeSchema,
    enabled: BooleanSchema,
};

const UpdateModelFields = {
    displayName: v.optional(
        v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(100)),
    ),
    enabled: BooleanSchema,
    visibleToUsers: BooleanSchema,
    isDefault: BooleanSchema,
    reasoningOverride: v.optional(v.nullable(v.unknown())),
    nativeWebSearchMode: v.optional(v.picklist(NATIVE_WEB_SEARCH_MODES)),
    supportsVision: BooleanSchema,
    metadataJson: v.optional(v.nullable(v.string())),
};

const WebSearchProviderSchema = v.picklist(
    WEB_SEARCH_PROVIDER_TYPES,
    "不支持的联网搜索服务商",
);

const UpdateWebSearchFields = {
    providerType: WebSearchProviderSchema,
    enabled: v.boolean("启用状态必须为布尔值"),
    baseUrl: v.optional(
        v.nullable(v.pipe(v.string(), v.trim(), v.maxLength(2048))),
    ),
    apiKey: v.optional(v.nullable(v.string())),
    googleCseCx: v.optional(
        v.nullable(v.pipe(v.string(), v.trim(), v.maxLength(200))),
    ),
    preferNative: BooleanSchema,
};

const TestWebSearchFields = {
    providerType: v.optional(WebSearchProviderSchema),
    baseUrl: v.optional(
        v.nullable(v.pipe(v.string(), v.trim(), v.maxLength(2048))),
    ),
    apiKey: v.optional(v.nullable(v.string())),
    googleCseCx: v.optional(
        v.nullable(v.pipe(v.string(), v.trim(), v.maxLength(200))),
    ),
    preferNative: BooleanSchema,
};

const TestModelWebSearchFields = {
    mode: v.optional(v.picklist(NATIVE_WEB_SEARCH_MODES)),
};

const IdParamSchema = v.pipe(
    v.string("ID 必须为字符串"),
    v.trim(),
    v.minLength(1, "ID 不能为空"),
);

const ConversationTitleSchema = v.pipe(
    v.string("标题必须为字符串"),
    v.trim(),
    v.minLength(1, "标题不能为空"),
    v.maxLength(200, "标题最多 200 个字符"),
);

const AttachmentInputSchema = v.object({
    id: v.string(),
    name: v.string(),
    type: v.picklist(["image", "text"]),
    mimeType: v.string(),
    data: v.string(),
    size: v.optional(v.number()),
});

const ToolsConfigSchema = v.object({
    documents: BooleanSchema,
    apps: BooleanSchema,
    webSearch: BooleanSchema,
});

const ChatStreamFields = {
    conversationId: v.optional(v.string()),
    providerId: v.optional(v.string()),
    modelId: v.optional(v.string()),
    message: v.optional(v.pipe(v.string(), v.trim()), ""),
    parentMessageId: v.optional(v.string()),
    editMessageId: v.optional(v.string()),
    regenerateMessageId: v.optional(v.string()),
    historyEnabled: BooleanSchema,
    systemInstruction: v.optional(v.string()),
    attachments: v.optional(v.array(AttachmentInputSchema)),
    tools: v.optional(ToolsConfigSchema),
    reasoningEffort: v.optional(v.picklist(CANONICAL_REASONING_EFFORTS)),
    temperature: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(2))),
    topP: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
    maxTokens: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
};

const LogoFields = {
    providerId: v.pipe(v.string(), v.minLength(1)),
    modelId: v.pipe(v.string(), v.minLength(1)),
    siteName: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(100)),
    siteDomain: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(253))),
    description: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(300))),
    style: v.optional(
        v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(64)),
        DEFAULT_ICON_STYLE_ID,
    ),
    imageProtocol: v.optional(v.picklist(IMAGE_PROTOCOLS), "openai"),
    count: v.optional(
        v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(3)),
        1,
    ),
    referenceIconAssetId: v.optional(
        v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(128)),
    ),
    customPrompt: v.optional(
        v.pipe(
            v.string(),
            v.trim(),
            v.minLength(1),
            v.maxLength(ICON_PROMPT_MAX_LENGTH),
        ),
    ),
};

function matchesIfNoneMatch(
    header: string | undefined,
    etag: string,
): boolean {
    if (!header) return false;
    return header.split(",").some((part) => {
        const candidate = part.trim();
        return candidate === "*" || candidate === etag ||
            candidate === `W/${etag}`;
    });
}

async function aiResponse<T>(
    c: Context<AppEnv>,
    fn: () => Promise<T>,
    fallbackStatus: ErrorStatusCode | "rethrow" = STATUS_CODE.BadRequest,
): Promise<Response> {
    try {
        const result = await fn();
        return result instanceof Response ? result : c.success(result);
    } catch (err: unknown) {
        if (err instanceof AiServiceError) {
            return c.fail(err.statusCode as ErrorStatusCode, err.message);
        }
        if (fallbackStatus === "rethrow") throw err;
        return c.fail(
            fallbackStatus,
            err instanceof Error ? err.message : String(err),
        );
    }
}

export function registerAiRoutes(
    routes: Routes<AppEnv>,
    deps: AppDeps,
    serviceOverride?: AiService,
): void {
    const service = serviceOverride ?? deps.ai ??
        new AiService({
            store: deps.store,
            now: deps.now,
            icons: deps.icons ?? new WebAppIconService(),
            aiBlobs: deps.aiBlobs,
        });
    const idParam = validator({ id: param(IdParamSchema) });

    // 1. GET /api/ai/providers - 获取 Provider 列表
    routes.get("/api/ai/providers", async (c) => {
        const user = c.get("user");
        return c.success(
            await service.listProviders(user.id, user.role === "admin"),
        );
    });

    // 2. POST /api/ai/providers - 创建 Provider (系统/用户)
    routes.post(
        "/api/ai/providers",
        validator(jsonFields(CreateProviderFields)),
        (c, data) => {
            const user = c.get("user");
            return aiResponse(
                c,
                () =>
                    service.createProvider(
                        user.id,
                        data,
                        user.role === "admin",
                    ),
            );
        },
    );

    // 3. PUT /api/ai/providers/:id - 更新 Provider
    routes.put(
        "/api/ai/providers/:id",
        validator({
            id: param(IdParamSchema),
            ...jsonFields(UpdateProviderFields),
        }),
        (c, data) => {
            const user = c.get("user");
            const { id, ...body } = data;
            return aiResponse(
                c,
                () =>
                    service.updateProvider(
                        user.id,
                        id,
                        body,
                        user.role === "admin",
                    ),
            );
        },
    );

    // 4. DELETE /api/ai/providers/:id - 删除 Provider
    routes.delete("/api/ai/providers/:id", idParam, (c, data) => {
        const user = c.get("user");
        return aiResponse(c, async () => {
            await service.deleteProvider(
                user.id,
                data.id,
                user.role === "admin",
            );
            return null;
        });
    });

    // 5. POST /api/ai/providers/:id/refresh - 重新从 /models 刷新同步可用模型
    routes.post("/api/ai/providers/:id/refresh", idParam, (c, data) => {
        const user = c.get("user");
        return aiResponse(
            c,
            () =>
                service.refreshProviderModels(
                    user.id,
                    data.id,
                    user.role === "admin",
                ),
        );
    });

    // 6. GET /api/ai/models - 查询当前可用模型列表
    routes.get("/api/ai/models", async (c) => {
        const user = c.get("user");
        return c.success(
            await service.listModels(
                user.id,
                c.req.query("providerId"),
                user.role === "admin",
            ),
        );
    });

    // 7. PATCH /api/ai/models/:id - 更新模型设置（可见性、是否默认、显示名）
    routes.patch(
        "/api/ai/models/:id",
        validator({
            id: param(IdParamSchema),
            ...jsonFields(UpdateModelFields),
        }),
        (c, data) => {
            const user = c.get("user");
            const { id, reasoningOverride, ...rest } = data;
            return aiResponse(
                c,
                () =>
                    service.updateModel(
                        user.id,
                        id,
                        {
                            ...rest,
                            reasoningOverride: reasoningOverride as
                                | ReasoningOverride
                                | null
                                | undefined,
                        },
                        user.role === "admin",
                    ),
            );
        },
    );

    // 7.5. POST /api/ai/models/:id/test-web-search - 测试模型原生联网
    routes.post(
        "/api/ai/models/:id/test-web-search",
        validator({
            id: param(IdParamSchema),
            ...jsonFields(TestModelWebSearchFields),
        }),
        (c, data) => {
            const user = c.get("user");
            return aiResponse(
                c,
                () =>
                    service.testModelNativeWebSearch(
                        user.id,
                        data.id,
                        data.mode,
                        user.role === "admin",
                    ),
            );
        },
    );

    // 8. GET /api/ai/conversations - 获取对话历史列表
    routes.get("/api/ai/conversations", async (c) => {
        return c.success(await service.listConversations(c.get("user").id));
    });

    // 9. GET /api/ai/conversations/:id - 获取指定对话详情与所有消息
    routes.get("/api/ai/conversations/:id", idParam, (c, data) =>
        aiResponse(
            c,
            () => service.getConversation(c.get("user").id, data.id),
            STATUS_CODE.NotFound,
        ));

    // 10. PATCH /api/ai/conversations/:id - 更新对话设置（标题/分支/历史开关/系统指令）
    routes.patch(
        "/api/ai/conversations/:id",
        validator({
            id: param(IdParamSchema),
            ...jsonFields({
                title: v.optional(ConversationTitleSchema),
                historyEnabled: BooleanSchema,
                activeLeafMessageId: v.optional(v.nullable(v.string())),
                systemInstruction: v.optional(v.nullable(v.string())),
            }),
        }),
        (c, data) => {
            const { id, ...body } = data;
            return aiResponse(
                c,
                () => service.updateConversation(c.get("user").id, id, body),
            );
        },
    );

    // 11. DELETE /api/ai/conversations/:id - 逻辑删除对话
    routes.delete(
        "/api/ai/conversations/:id",
        idParam,
        (c, data) =>
            aiResponse(c, async () => {
                await service.deleteConversation(c.get("user").id, data.id);
                return null;
            }),
    );

    // 11.5. POST /api/ai/conversations/:id/restore - 恢复对话 (Short Undo)
    routes.post(
        "/api/ai/conversations/:id/restore",
        idParam,
        (c, data) =>
            aiResponse(
                c,
                () => service.restoreConversation(c.get("user").id, data.id),
            ),
    );

    // 11.6. GET /api/ai/conversations/:id/search - 会话内消息搜索
    routes.get(
        "/api/ai/conversations/:id/search",
        idParam,
        (c, data) =>
            aiResponse(
                c,
                () =>
                    service.searchConversationMessages(
                        c.get("user").id,
                        data.id,
                        c.req.query("query") ?? "",
                    ),
            ),
    );

    // 11.7. GET /api/ai/conversations/:id/export - 会话导出 (Markdown / JSON)
    routes.get("/api/ai/conversations/:id/export", idParam, (c, data) => {
        const format = c.req.query("format") === "json" ? "json" : "markdown";
        return aiResponse(c, async () => {
            const exp = await service.exportConversation(
                c.get("user").id,
                data.id,
                format,
            );
            return new Response(exp.content, {
                headers: {
                    "Content-Type": exp.mimeType,
                    "Content-Disposition":
                        `attachment; filename="${exp.filename}"`,
                },
            });
        });
    });

    // 11.8. GET /api/ai/capabilities - 获取 AI 运行时能力与工具配置
    routes.get(
        "/api/ai/capabilities",
        async (c) => c.success(await service.getAiCapabilities()),
    );

    // 11.8.1. GET /api/ai/web-search - 管理员获取外置联网搜索配置
    routes.get(
        "/api/ai/web-search",
        (c) =>
            withAdmin(
                c,
                () => aiResponse(c, () => service.getWebSearchConfig()),
            ),
    );

    // 11.8.2. PUT /api/ai/web-search - 管理员保存外置联网搜索配置
    routes.put(
        "/api/ai/web-search",
        validator(jsonFields(UpdateWebSearchFields)),
        (c, data) =>
            withAdmin(c, () =>
                aiResponse(
                    c,
                    () => service.saveWebSearchConfig(c.get("user").id, data),
                )),
    );

    // 11.8.3. DELETE /api/ai/web-search - 管理员清除数据库联网搜索配置
    routes.delete(
        "/api/ai/web-search",
        (c) =>
            withAdmin(c, () =>
                aiResponse(
                    c,
                    () => service.deleteWebSearchConfig(c.get("user").id),
                )),
    );

    // 11.8.4. POST /api/ai/web-search/test - 管理员测试外置联网搜索连接
    routes.post(
        "/api/ai/web-search/test",
        validator(jsonFields(TestWebSearchFields)),
        (c, data) =>
            withAdmin(
                c,
                () => aiResponse(c, () => service.testWebSearchConfig(data)),
            ),
    );

    // 11.9. GET /api/ai/blobs/:id - 获取持久化附件
    routes.get("/api/ai/blobs/:id", idParam, async (c, data) => {
        const user = c.get("user");
        const meta = await deps.store.read(async (db) => {
            const [row] = await db
                .select({
                    id: aiBlobs.id,
                    userId: aiBlobs.userId,
                    mimeType: aiBlobs.mimeType,
                    storageRef: aiBlobs.storageRef,
                    sha256: aiBlobs.sha256,
                })
                .from(aiBlobs)
                .where(eq(aiBlobs.id, data.id))
                .limit(1)
                .all();
            return row;
        });
        if (!meta || (meta.userId !== user.id && user.role !== "admin")) {
            return c.fail(404, "附件不存在");
        }
        const etag = `"${meta.sha256 ?? meta.id}"`;
        if (matchesIfNoneMatch(c.req.header("if-none-match"), etag)) {
            return new Response(null, {
                status: 304,
                headers: {
                    "Cache-Control": "private, no-cache",
                    "ETag": etag,
                    "X-Content-Type-Options": "nosniff",
                },
            });
        }
        if (meta.storageRef) {
            const blobStore = deps.aiBlobs ?? service.aiBlobs;
            const opened = await blobStore.openStream(meta.storageRef);
            if (!opened) {
                return c.fail(404, "附件不存在");
            }
            return new Response(opened.stream, {
                headers: {
                    "Content-Type": meta.mimeType,
                    "Content-Length": String(opened.size),
                    "Cache-Control": "private, no-cache",
                    "ETag": etag,
                    "X-Content-Type-Options": "nosniff",
                },
            });
        }
        const legacy = await deps.store.read(async (db) => {
            const [row] = await db
                .select({ data: aiBlobs.data })
                .from(aiBlobs)
                .where(eq(aiBlobs.id, data.id))
                .limit(1)
                .all();
            return row;
        });
        if (!legacy?.data) {
            return c.fail(404, "附件不存在");
        }
        const bytes = decodeBase64ToBytes(legacy.data);
        return new Response(bytes, {
            headers: {
                "Content-Type": meta.mimeType,
                "Content-Length": String(bytes.byteLength),
                "Cache-Control": "private, no-cache",
                "ETag": etag,
                "X-Content-Type-Options": "nosniff",
            },
        });
    });

    routes.post(
        "/api/ai/conversations/:id/temporary/leases",
        idParam,
        (c, data) =>
            aiResponse(
                c,
                () => service.acquireTemporaryLease(c.get("user").id, data.id),
                "rethrow",
            ),
    );
    routes.put(
        "/api/ai/conversations/:id/temporary/leases/:leaseId",
        validator({ id: param(IdParamSchema), leaseId: param(IdParamSchema) }),
        (c, data) =>
            aiResponse(
                c,
                () =>
                    service.renewTemporaryLease(
                        c.get("user").id,
                        data.id,
                        data.leaseId,
                    ),
                "rethrow",
            ),
    );

    // Release the caller's temporary lease; other holders may keep the conversation.
    routes.delete(
        "/api/ai/conversations/:id/temporary",
        idParam,
        (c, data) =>
            aiResponse(c, async () => {
                await service.purgeTemporaryConversation(
                    c.get("user").id,
                    data.id,
                    c.req.header("X-Searcher-Temporary-Lease"),
                );
                return null;
            }),
    );

    // 12. POST /api/ai/chat/stream - 核心流式对话 (SSE)
    routes.post(
        "/api/ai/chat/stream",
        validator(jsonFields(ChatStreamFields)),
        async (c, data) => {
            const user = c.get("user");
            const body: ChatStreamRequest = data;

            // 检查是否有可用模型并校验推理与附件参数 (零数据库副作用拒绝非法请求)
            let resolvedTarget: Awaited<
                ReturnType<AiService["resolveTargetModel"]>
            >;
            try {
                resolvedTarget = await service.resolveTargetModel(
                    user.id,
                    body.providerId,
                    body.modelId,
                );
                const { model } = resolvedTarget;
                if (body.attachments && body.attachments.length > 0) {
                    validateAttachments(body.attachments);
                    const hasImages = body.attachments.some(
                        (a) =>
                            a.type === "image" ||
                            a.mimeType.toLowerCase().startsWith("image/"),
                    );
                    if (hasImages && !model.supportsVision) {
                        return c.fail(
                            STATUS_CODE.BadRequest,
                            "当前模型不支持识别图片",
                        );
                    }
                }
                const metadata = parseModelMetadata(model.metadataJson);
                const capability = resolveEffectiveCapabilityFromMetadata(
                    metadata,
                    model.modelId,
                );
                const transport = resolveReasoningTransportFromMetadata(
                    metadata,
                );
                const isReasoningStrict = isStrictReasoningModel(
                    model.modelId,
                    metadata,
                );
                const effectiveEffort = resolveEffectiveReasoningEffort({
                    explicitEffort: body.reasoningEffort,
                    capability,
                    transport,
                    modelId: model.modelId,
                });
                buildProviderGenerationParams(
                    {
                        reasoningEffort: effectiveEffort,
                        temperature: body.temperature,
                        topP: body.topP,
                        maxTokens: body.maxTokens,
                    },
                    capability,
                    transport,
                    { isReasoningStrict },
                );
            } catch (err: unknown) {
                if (err instanceof AiServiceError) {
                    return c.fail(
                        err.statusCode as ErrorStatusCode,
                        err.message,
                    );
                }
                if (
                    err instanceof ReasoningValidationError ||
                    err instanceof AttachmentValidationError
                ) {
                    return c.fail(STATUS_CODE.BadRequest, err.message);
                }
                return c.fail(
                    STATUS_CODE.BadRequest,
                    err instanceof Error ? err.message : String(err),
                );
            }

            const abortController = new AbortController();
            const stream = service.streamChat(
                user.id,
                body,
                abortController.signal,
                resolvedTarget,
                { attachmentsValidated: true },
            );

            const textEncoder = new TextEncoder();
            const readable = new ReadableStream({
                async start(controller) {
                    try {
                        for await (const chunk of stream) {
                            // Drain the service so interrupted output is persisted,
                            // but never write to a cancelled response stream.
                            if (abortController.signal.aborted) continue;
                            const payload: unknown = chunk.event === "done"
                                ? ({
                                    ...chunk.data,
                                    usage: chunk.data.usage ?? {
                                        inputTokens: chunk.data.inputTokens ??
                                            null,
                                        outputTokens: chunk.data.outputTokens ??
                                            null,
                                    },
                                } satisfies AiStreamDonePayload)
                                : chunk.data;
                            try {
                                controller.enqueue(
                                    textEncoder.encode(
                                        `event: ${chunk.event}\ndata: ${
                                            JSON.stringify(payload)
                                        }\n\n`,
                                    ),
                                );
                            } catch {
                                // Downstream closed: abort generation and keep draining to persist cleanly.
                                abortController.abort();
                                continue;
                            }
                        }
                    } catch {
                        if (abortController.signal.aborted) return;
                        try {
                            controller.enqueue(
                                textEncoder.encode(
                                    `event: error\ndata: ${
                                        JSON.stringify("回答生成失败，请重试。")
                                    }\n\n`,
                                ),
                            );
                        } catch {
                            // Stream already closed by consumer.
                        }
                    } finally {
                        if (!abortController.signal.aborted) {
                            try {
                                controller.close();
                            } catch {
                                // Stream already closed by consumer.
                            }
                        }
                    }
                },
                cancel() {
                    abortController.abort();
                },
            });

            return sseResponse(readable);
        },
    );

    routes.post(
        "/api/ai/logo-candidates",
        validator(jsonFields(LogoFields)),
        async (c, data) => {
            try {
                return c.success(
                    await service.generateLogo(c.get("user").id, {
                        ...data,
                        icons: deps.icons,
                    }),
                );
            } catch (err) {
                if (err instanceof AiServiceError) {
                    return c.fail(
                        err.statusCode as ErrorStatusCode,
                        err.message,
                    );
                }
                if (err instanceof OpenAIClientError) {
                    const message = err.statusCode === 429
                        ? "图像服务商请求过于频繁，请稍后重试"
                        : err.statusCode === 401 || err.statusCode === 403
                        ? "图像服务商拒绝了请求，请检查服务商配置"
                        : (err.statusCode === 404 || err.statusCode === 405 ||
                                err.statusCode === 501) &&
                                data.referenceIconAssetId &&
                                data.imageProtocol === "openai"
                        ? "当前 OpenAI 图像服务商不支持参考图编辑，请关闭“基于当前图标美化”或切换 Gemini 原生协议"
                        : "图标生成失败，请检查服务商配置后重试";
                    return c.fail(400, message);
                }
                throw err;
            }
        },
    );
}
