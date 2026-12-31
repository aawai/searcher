import { protocolChoices } from "@shared/ai/provider-protocol.ts";
import { rollout, requireStage } from "./rollout.ts";
import { ChatStreamFields, interactionSchema, revision } from "./chat-request.ts";
import { readAiAssetMeta } from "./asset-service.ts";
import { STATUS_CODE } from "@std/http/status";
import { aiResponse } from "./ai-response.ts";
import { jsonFields, param, validator } from "@internal/validator/hono.ts";
import {
    sseResponse,
} from "@internal/hono/middleware/response.ts";
import type { Routes } from "@internal/hono/routes.ts";
import * as v from "valibot";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import { decodeBase64ToBytes } from "../../internal/storage/binary-asset-store.ts";
import { type AiService, AiServiceError } from "./service.ts";
import { LogoFields } from "./logo-service.ts";
import { withAdmin } from "../auth/middleware.ts";
import { CANONICAL_REASONING_EFFORTS, NATIVE_WEB_SEARCH_MODES } from "./model-capabilities.ts";
import { IMAGE_PROTOCOLS, WEB_SEARCH_PROVIDER_TYPES } from "./types.ts";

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
    v.picklist(["auto", "openai-compatible"], "发现方式已更新，请刷新页面后重试"),
);

const ModelId = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(256));
const Alias = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(100));
const ConnectionMode = {
    protocol: v.optional(v.picklist(protocolChoices)),
    authMode: v.optional(v.picklist(["key", "none"])),
};
const ModelChoice = v.strictObject({
    acceptChatSuggestions: BooleanSchema,
    alias: v.optional(Alias),
    id: ModelId,
    chat: BooleanSchema,
    imageGeneration: BooleanSchema,
    imageEditing: BooleanSchema,
    imageProtocol: v.optional(v.picklist(IMAGE_PROTOCOLS)),
});
const ProviderConnectionFields = {
    name: ProviderNameSchema,
    baseUrl: BaseUrlSchema,
    ...ConnectionMode,
    apiKey: v.optional(v.pipe(v.string(), v.trim())),
    scope: ScopeSchema,
    discoveryMode: DiscoveryModeSchema,
    enabled: BooleanSchema,
};

const CreateProviderFields = {
    replaceDefaults: BooleanSchema,
    expectedImageDefaults: v.optional(ModelId),
    ...ProviderConnectionFields,
    previewId: v.optional(ModelId),
    requestKey: v.optional(ModelId),
    changes: v.optional(v.pipe(v.array(ModelChoice), v.maxLength(4096))),
    manualModels: v.optional(v.pipe(v.array(ModelChoice), v.minLength(1), v.maxLength(100))),
    generationDefault: v.optional(ModelId),
    editingDefault: v.optional(ModelId),
};

const UpdateProviderFields = {
    ...ConnectionMode,
    approveSharedUsage: BooleanSchema,
    expectedUpdatedAt: v.optional(v.pipe(v.number(), v.integer())),
    name: v.optional(ProviderNameSchema),
    baseUrl: v.optional(BaseUrlSchema),
    apiKey: v.optional(ApiKeySchema),
    scope: ScopeSchema,
    discoveryMode: DiscoveryModeSchema,
    enabled: BooleanSchema,
};

const UpdateModelFields = {
    alias: v.optional(v.nullable(Alias)),
    convertToManual: BooleanSchema,
    reset: v.optional(v.picklist(["all", "chat", "tools", "vision", "nativeWebSearch", "reasoning", "imageGeneration", "imageEditing", "imageProtocol"])),
    resetCapabilities: BooleanSchema,
    displayName: v.optional(
        v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(100)),
    ),
    enabled: BooleanSchema,
    visibleToUsers: BooleanSchema,
    isDefault: BooleanSchema,
    reasoningOverride: v.optional(v.nullable(v.strictObject({
        enabled: v.boolean(),
        levels: v.optional(v.pipe(v.array(v.picklist(CANONICAL_REASONING_EFFORTS)), v.maxLength(CANONICAL_REASONING_EFFORTS.length))),
        defaultLevel: v.optional(v.nullable(v.picklist(CANONICAL_REASONING_EFFORTS))),
    }))),
    nativeWebSearchMode: v.optional(v.picklist(NATIVE_WEB_SEARCH_MODES)),
    supportsText: BooleanSchema,
    supportsTools: BooleanSchema,
    supportsImageGeneration: BooleanSchema,
    supportsImageEditing: BooleanSchema,
    imageProtocol: v.optional(v.picklist(IMAGE_PROTOCOLS)),
    supportsVision: BooleanSchema,
    metadataJson: v.optional(v.never("请使用模型能力字段，不能提交原始元数据")),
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

function matchesIfNoneMatch(header: string | undefined, etag: string): boolean {
    if (!header) return false;
    return header.split(",").some((part) => {
        const candidate = part.trim();
        return (
            candidate === "*" || candidate === etag || candidate === `W/${etag}`
        );
    });
}

export function registerAiRoutes(
    routes: Routes<AppEnv>,
    deps: AppDeps,
    service: AiService,
): void {
    const idParam = validator({ id: param(IdParamSchema) });
    routes.get("/api/ai/rollout", (c) => c.success(rollout(c.get("user").id)));

    // 1. GET /api/ai/providers - 获取 Provider 列表
    routes.get("/api/ai/providers", async (c) => {
        const user = c.get("user");
        return c.success(
            await service.listProviders(user.id, user.role === "admin"),
        );
    });

    routes.post(
        "/api/ai/providers/preview",
        validator(jsonFields(ProviderConnectionFields)),
        (c, data) => {
            const user = c.get("user");
            return aiResponse(c, () => service.providers.previewProvider(user.id, data, user.role === "admin"));
        },
    );

    const expectedUpdatedAt = v.pipe(v.number(), v.integer());
    routes.post("/api/ai/providers/:id/preview", validator({
        id: param(IdParamSchema), ...jsonFields({ expectedUpdatedAt }),
    }), (c, { id, expectedUpdatedAt }) => {
        const user = c.get("user");
        return aiResponse(c, () => service.providers.previewExisting(user.id, id, expectedUpdatedAt, user.role === "admin"));
    });
    routes.post("/api/ai/providers/:id/apply", validator({
        id: param(IdParamSchema),
        ...jsonFields({
            previewId: ModelId,
            selected: v.pipe(v.array(ModelId), v.minLength(1), v.maxLength(8192)),
            changes: CreateProviderFields.changes,
            generationDefault: CreateProviderFields.generationDefault,
            editingDefault: CreateProviderFields.editingDefault,
            expectedImageDefaults: CreateProviderFields.expectedImageDefaults,
            replaceDefaults: BooleanSchema,
        }),
    }), (c, { id, ...input }) => {
        const user = c.get("user");
        return aiResponse(c, () => service.providers.applyExisting(user.id, id, input, user.role === "admin"));
    });
    routes.post("/api/ai/providers/:id/manual", validator({
        id: param(IdParamSchema),
        ...jsonFields({
            expectedUpdatedAt,
            manualModels: v.pipe(v.array(ModelChoice), v.minLength(1), v.maxLength(100)),
            requestKey: v.optional(ModelId),
        }),
    }), (c, { id, ...input }) => {
        const user = c.get("user");
        return aiResponse(c, () => service.providers.addManualModels(user.id, id, input, user.role === "admin"));
    });

    routes.post("/api/ai/providers/:id/toggle-models", validator({
        id: param(IdParamSchema),
        ...jsonFields({
            expectedUpdatedAt,
            enabled: v.boolean(),
            ids: v.pipe(v.array(ModelId), v.minLength(1), v.maxLength(8192)),
        }),
    }), (c, { id, ...input }) => {
        const user = c.get("user");
        return aiResponse(c, () => service.providers.toggleModels(user.id, id, input, user.role === "admin"));
    });

    // 2. POST /api/ai/providers - 创建 Provider (系统/用户)
    routes.post(
        "/api/ai/providers",
        validator(jsonFields(CreateProviderFields)),
        (c, data) => {
            const user = c.get("user");
            return aiResponse(c, () =>
                service.createProvider(user.id, data, user.role === "admin"),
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
            return aiResponse(c, () =>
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
        return aiResponse(c, () =>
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
            const { id, ...rest } = data;
            return aiResponse(c, () =>
                service.updateModel(
                    user.id,
                    id,
                    rest,
                    user.role === "admin",
                ),
            );
        },
    );

    // 8. GET /api/ai/conversations - 获取对话历史列表
    routes.get("/api/ai/conversations", async (c) => {
        return c.success(await service.listConversations(c.get("user").id));
    });

    routes.get("/api/ai/conversations/:id", idParam, (c, { id }) =>
        aiResponse(
            c,
            async () => {
                const limit = c.req.query("window");
                const anchor = c.req.query("anchor");
                if (
                    limit !== undefined &&
                    (!/^\d+$/.test(limit) ||
                        Number(limit) < 1 ||
                        Number(limit) > 250)
                )
                    throw new AiServiceError("每段读取 1 到 250 条消息");
                return service.getConversation(
                    c.get("user").id,
                    id,
                    limit ? { limit: Number(limit), anchor } : undefined,
                );
            },
            STATUS_CODE.NotFound,
        ),
    );

    // 10. PATCH /api/ai/conversations/:id - 更新对话设置（标题/分支/历史开关/系统指令）
    routes.patch(
        "/api/ai/conversations/:id",
        validator({
            id: param(IdParamSchema),
            ...jsonFields({
                title: v.optional(ConversationTitleSchema),
                interaction: v.optional(interactionSchema),
                historyEnabled: BooleanSchema,
                confirmTemporary: BooleanSchema,
                pinned: BooleanSchema,
                archived: BooleanSchema,
                favorite: BooleanSchema,
                closed: BooleanSchema,
                spaceId: v.optional(v.nullable(IdParamSchema)),
                expectedRevision: v.optional(revision),
                expectedBranchRevision: v.optional(revision),
                expectedSpaceRevision: v.optional(revision),
                activeLeafMessageId: v.optional(v.nullable(v.string())),
                systemInstruction: v.optional(v.nullable(v.string())),
            }),
        }),
        (c, data) => {
            const { id, ...body } = data;
            return aiResponse(c, () => {
                const userId = c.get("user").id;
                if (body.spaceId !== undefined)
                    requireStage(userId, "spaces", "write");
                if (
                    [
                        body.activeLeafMessageId,
                        body.pinned,
                        body.interaction,
                        body.archived,
                        body.favorite,
                        body.closed,
                    ].some((v) => v !== undefined)
                )
                    requireStage(userId, "chat", "write");
                return service.updateConversation(userId, id, body);
            });
        },
    );

    // 11. DELETE /api/ai/conversations/:id - 逻辑删除对话
    routes.delete("/api/ai/conversations/:id", idParam, (c, data) =>
        aiResponse(c, async () => {
            await service.deleteConversation(c.get("user").id, data.id);
            return null;
        }),
    );

    // 11.5. POST /api/ai/conversations/:id/restore - 恢复对话 (Short Undo)
    routes.post("/api/ai/conversations/:id/restore", idParam, (c, data) =>
        aiResponse(c, () =>
            service.restoreConversation(c.get("user").id, data.id),
        ),
    );

    // 11.6. GET /api/ai/conversations/:id/search - 会话内消息搜索
    routes.get("/api/ai/conversations/:id/search", idParam, (c, data) =>
        aiResponse(c, () =>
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
                    "Content-Disposition": `attachment; filename="${exp.filename}"`,
                },
            });
        });
    });

    // 11.8. GET /api/ai/capabilities - 获取 AI 运行时能力与工具配置
    routes.get("/api/ai/capabilities", async (c) =>
        c.success({
            ...(await service.getAiCapabilities()),
            ...(await service.providers.capabilities(c.get("user").id)),
        }),
    );

    // 11.8.1. GET /api/ai/web-search - 管理员获取外置联网搜索配置
    routes.get("/api/ai/web-search", (c) =>
        withAdmin(c, () => aiResponse(c, () => service.getWebSearchConfig())),
    );

    // 11.8.2. PUT /api/ai/web-search - 管理员保存外置联网搜索配置
    routes.put(
        "/api/ai/web-search",
        validator(jsonFields(UpdateWebSearchFields)),
        (c, data) =>
            withAdmin(c, () =>
                aiResponse(c, () =>
                    service.saveWebSearchConfig(c.get("user").id, data),
                ),
            ),
    );

    // 11.8.3. DELETE /api/ai/web-search - 管理员清除数据库联网搜索配置
    routes.delete("/api/ai/web-search", (c) =>
        withAdmin(c, () =>
            aiResponse(c, () =>
                service.deleteWebSearchConfig(c.get("user").id),
            ),
        ),
    );

    // 11.8.4. POST /api/ai/web-search/test - 管理员测试外置联网搜索连接
    routes.post(
        "/api/ai/web-search/test",
        validator(jsonFields(TestWebSearchFields)),
        (c, data) =>
            withAdmin(c, () =>
                aiResponse(c, () => service.testWebSearchConfig(data)),
            ),
    );

    // 11.9. GET /api/ai/blobs/:id - 获取持久化附件
    routes.get("/api/ai/blobs/:id", idParam, async (c, data) => {
        const user = c.get("user");
        const meta = await readAiAssetMeta(deps.store, user.id, data.id);
        if (!meta) return c.fail(404, "附件不存在");
        const etag = `"${meta.sha256 ?? meta.id}"`;
        if (matchesIfNoneMatch(c.req.header("if-none-match"), etag)) {
            return new Response(null, {
                status: 304,
                headers: {
                    "Cache-Control": "private, no-cache",
                    ETag: etag,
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
                    ETag: etag,
                    "X-Content-Type-Options": "nosniff",
                },
            });
        }
        if (!meta.data) return c.fail(404, "附件不存在");
        const bytes = decodeBase64ToBytes(meta.data);
        return new Response(bytes, {
            headers: {
                "Content-Type": meta.mimeType,
                "Content-Length": String(bytes.byteLength),
                "Cache-Control": "private, no-cache",
                ETag: etag,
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
    routes.delete("/api/ai/conversations/:id/temporary", idParam, (c, data) =>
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
        validator(jsonFields({ ...ChatStreamFields, requestKey: IdParamSchema })),
        (c, data) =>
            aiResponse(c, async () => {
                const stream = await service.chat.immediate(c.get("user").id, data);
                const response = sseResponse(stream);
                response.headers.set("X-Ai-Task-Id", stream.taskId);
                return response;
            }),
    );

    routes.post(
        "/api/ai/logo-candidates",
        validator(jsonFields(LogoFields)),
        (c, data) => aiResponse(c, () => service.generateLogo(c.get("user").id, data)),
    );
}
