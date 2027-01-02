import { guardDispatchModel } from "./dispatch-model.ts";
import * as v from "valibot";
import type { DatabaseStore } from "../../db/database.ts";
import type {
    ImageRequest,
    ImagePendingPart,
    ImageTarget,
} from "../../shared/ai/image-studio.ts";
import type { AiService } from "./service.ts";
import type { AttemptUsage, TaskExecutor } from "./task-executor.ts";
import { readAiAsset, withStagedAsset } from "./asset-service.ts";
import { readProviderKey } from "./crypto.ts";
import { AiServiceError } from "./errors.ts";
import { imageArguments } from "./image-proposal.ts";
import {
    imageSizes,
    protocolImageSize,
    receiveOriginal,
    requestOriginal,
    validateOriginal,
    type Original,
} from "./image-protocol.ts";
import {
    bindImageConversation,
    finishImageTurn,
    stageImageTurn,
    replaceImageSlot,
    guardImage,
    missing,
    sourceOf,
    storeImage,
} from "./image-store.ts";
import { publishAiChange } from "./ai-events.ts";

const id = v.pipe(v.string(), v.minLength(1), v.maxLength(200));
const rev = v.pipe(v.number(), v.integer(), v.minValue(0));
const schema = v.strictObject({
    ...imageArguments,
    edit: v.boolean(),
    modelPk: id,
    configurationId: id,
    conversationId: v.nullable(id),
    spaceId: v.nullable(id),
    historyEnabled: v.boolean(),
    expectedRevision: rev,
    expectedBranchRevision: rev,
    expectedActiveLeafMessageId: v.nullable(id),
    size: id,
    items: v.optional(v.pipe(v.array(v.strictObject({
        size: id, prompt: v.optional(imageArguments.prompt),
    })), v.minLength(1), v.maxLength(4))),
    sourceId: v.nullable(id),
});
export function parseImageRequest(value: unknown) {
    const parsed = v.safeParse(schema, value);
    if (!parsed.success)
        throw new AiServiceError("请确认图片描述、数量和对话范围");
    const p = parsed.output;
    if (
        p.edit !== !!p.sourceId ||
        (!p.historyEnabled && p.spaceId) ||
        (!p.conversationId &&
            (p.expectedActiveLeafMessageId ||
                p.expectedRevision ||
                p.expectedBranchRevision))
    )
        throw new AiServiceError("请核对原图和目标对话");
    const items = p.items?.map(({ size, prompt }) => ({ size, prompt: prompt ?? p.prompt })) ??
        Array.from({ length: p.count }, () => ({ size: p.size, prompt: p.prompt }));
    return { ...p, items, count: items.length };
}
export async function imageTargets(
    service: AiService,
    userId: string,
    spaceId: string | null,
    edit: boolean,
): Promise<ImageTarget[]> {
    const purpose = edit ? "imageEditing" : "imageGeneration";
    const providers = service.providers;
    const [models, providerList, preferred] = await Promise.all([
        service.listModels(userId),
        service.listProviders(userId),
        providers.defaultPurposeId(userId, purpose, spaceId),
    ]);
    const byId = new Map(
        providerList.map((provider) => [provider.id, provider]),
    );
    const targets: ImageTarget[] = [];
    for (const m of models) {
        const provider = byId.get(m.providerId);
        if (
            !provider?.enabled ||
            provider.sharedUsagePending ||
            !m.capabilityStates?.[purpose].effective ||
            !m.imageProtocol ||
            !m.configurationId
        )
            continue;
        targets.push({
            modelPk: m.id,
            modelId: m.modelId,
            scope: provider.scope,
            providerName: provider.name,
            configurationId: m.configurationId,
            origin: new URL(provider.baseUrl).origin,
            sizes: imageSizes[m.imageProtocol],
            supportsCustomSize: m.imageProtocol === "openai",
            edit,
            preferred: m.id === preferred,
        });
    }
    if (preferred !== undefined && !targets.some((target) => target.preferred)) {
        for (const target of targets) target.invalidDefault = true;
    }
    return targets.sort((a, b) => Number(b.preferred) - Number(a.preferred));
}
export async function resolveImageTarget(
    service: AiService,
    userId: string,
    edit: boolean,
    p: ReturnType<typeof parseImageRequest>,
) {
    const t = await service.providers.resolvePurposeModel(
        userId,
        edit ? "imageEditing" : "imageGeneration",
        { modelPk: p.modelPk, spaceId: p.spaceId },
    );
    if (p.configurationId !== t.configurationId)
        throw new AiServiceError("模型配置已变化，请重新确认", 409);
    if (edit !== p.edit || !t.imageProtocol)
        throw new AiServiceError("模型不支持此操作或尺寸");
    for (const item of p.items) protocolImageSize(t.imageProtocol, item.size);
    return t;
}
export function imageExecutor(
    store: DatabaseStore,
    service: AiService,
    edit: boolean,
    now = Date.now,
): TaskExecutor {
    return {
        queued(db, { userId, taskId, payload }, timestamp) {
            const p = parseImageRequest(payload);
            if (!p.conversationId)
                bindImageConversation(db, userId, taskId, p, timestamp);
        },
        async authorize({ userId, payload }, phase) {
            if (phase === "read")
                return { providerId: "", modelId: "", authorizationVersion: "" };
            const p = parseImageRequest(payload);
            const t = await resolveImageTarget(service, userId, edit, p);
            return {
                providerId: t.provider.id,
                modelId: t.model.modelId,
                conversationId: p.conversationId,
                authorizationVersion: t.configurationId,
                budget: { maxCalls: p.count, maxImages: p.count },
            };
        },
        guard(db, input) {
            const p = parseImageRequest(input.payload);
            guardDispatchModel(db, input.userId, p.modelPk, p.configurationId, edit ? "imageEditing" : "imageGeneration");
            guardImage(db, input, p, now());
        },
        interrupt(db, input) {
            finishImageTurn(db, input, input.payload as ImageRequest, now(), "interrupt");
        },
        async execute(ctx) {
            const { userId, taskId, signal } = ctx;
            const p = parseImageRequest(ctx.payload);
            if (p.count > ctx.budget.maxImages || p.count > ctx.budget.maxCalls)
                throw new AiServiceError("张数超出本次预算");
            const { provider, model, imageProtocol } = await resolveImageTarget(service, userId, edit, p);
            const slots = p.items.map<ImagePendingPart>(({ size, prompt }, index) => ({
                type: "image-pending", taskId, position: index + 1, size, prompt,
            }));
            await ctx.checkpoint({ saved: 0, failed: [], count: p.count }, (db) =>
                stageImageTurn(db, ctx, p, slots, model.modelId, provider.id, now()));
            publishAiChange(userId, "conversation", p.conversationId ?? taskId);
            const apiKey = await readProviderKey(
                provider,
                service.encryptionKey,
            );
            const source = await store.nativeTransaction((db) =>
                sourceOf(db, userId, p, now()),
            );
            let reference: Original | undefined;
            if (source) {
                const original = await readAiAsset(
                    store,
                    service.aiBlobs,
                    userId,
                    source.assetId,
                    source.holder,
                );
                if (!original) return missing();
                reference = await validateOriginal(original.bytes);
            }
            const failed: number[] = [];
            let saved = 0;
            for (const slot of slots) {
                const { position, prompt, size } = slot;
                signal.throwIfAborted();
                const attempt = await ctx.reserve({ images: 1 });
                await ctx.dispatch(attempt);
                const response = await requestOriginal({
                    baseUrl: provider.baseUrl,
                    apiKey,
                    modelId: model.modelId,
                    protocol: imageProtocol,
                    providerProtocol: provider.protocol,
                    prompt,
                    size,
                    reference,
                    signal,
                    fetchFn: service.fetchFn,
                });
                const usage: AttemptUsage = { costMicros: null, size: protocolImageSize(imageProtocol, size), inputImages: reference ? 1 : 0 };
                const original = await receiveOriginal(
                    response,
                    service.fetchFn,
                    usage,
                    (id) => ctx.accepted(attempt, id),
                    signal,
                );
                if (!original || signal.aborted) {
                    await ctx.settle(attempt, usage, (db) => replaceImageSlot(db, p, slot));
                    failed.push(position);
                } else {
                    const imageId = crypto.randomUUID();
                    await withStagedAsset(
                        store,
                        service.aiBlobs,
                        original.bytes,
                        original.mimeType,
                        (asset) =>
                            ctx.settle(attempt, usage, (db) =>
                                storeImage(
                                    db,
                                    userId,
                                    p,
                                    {
                                        type: "image-result",
                                        taskId,
                                        imageId,
                                        position,
                                        requestedCount: p.count,
                                        sourceId: p.sourceId,
                                        assetId: asset.id,
                                        mimeType: asset.mimeType,
                                        bytes: asset.size,
                                        size,
                                        prompt,
                                        modelPk: model.id,
                                        modelId: model.modelId,
                                        providerName: provider.name,
                                    },
                                    asset,
                                    now(),
                                ),
                            ),
                    );
                    saved++;
                }
                publishAiChange(userId, "conversation", p.conversationId ?? taskId);
                await ctx.checkpoint({ saved, failed, count: p.count });
                if (
                    (usage.images ?? 0) > 1 ||
                    response.status === 429 ||
                    response.status === 401 ||
                    response.status === 403
                )
                    break;
            }
            return {
                status:
                    saved === p.count
                        ? "succeeded"
                        : saved
                          ? "partial"
                          : "failed",
                reason:
                    saved === p.count
                        ? undefined
                        : "部分请求未完成或未返回有效图片，请核对用量",
                resultId: saved ? taskId : undefined,
                commit: (db) => finishImageTurn(db, ctx, p, now()),
                advance: {
                    branchRevision: p.expectedBranchRevision + 1,
                    revision: p.expectedRevision,
                },
            };
        },
    };
}
