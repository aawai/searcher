import type { DatabaseSync } from "node:sqlite";
import { and, eq, isNull } from "drizzle-orm";
import * as v from "valibot";
import {
    DEFAULT_ICON_STYLE_ID,
    ICON_PROMPT_MAX_LENGTH,
    normalizeIconGenerationPreferences,
    resolveIconStyle,
} from "@shared/icon-prompts.ts";
import { isTaskActive } from "@shared/ai/tasks.ts";
import type { DatabaseStore } from "../../db/database.ts";
import { webapps } from "../../db/schema.ts";
import type { WebAppIconService } from "../webapp-icons/service.ts";
import { readProviderKey } from "./crypto.ts";
import { guardDispatchModel } from "./dispatch-model.ts";
import { AiServiceError } from "./errors.ts";
import { receiveOriginal, requestOriginal } from "./image-protocol.ts";
import {
    buildLogoPrompt,
    type GenerateLogoResult,
    logoPreview,
    prepareReferenceImageForAi,
} from "./images.ts";
import type { AiProviderService } from "./provider-service.ts";
import { requireStage } from "./rollout.ts";
import type { AttemptUsage, TaskCompletion, TaskContext, TaskExecutor, TaskIdentity } from "./task-executor.ts";
import type { AiTaskService } from "./task-service.ts";
import { digest } from "./task-state.ts";
import { IMAGE_PROTOCOLS } from "./types.ts";

const id = v.pipe(v.string(), v.nonEmpty(), v.maxLength(256));
const logoPayload = v.strictObject({
    providerId: id,
    modelId: id,
    configurationId: v.optional(id),
    imageProtocol: v.optional(v.picklist(IMAGE_PROTOCOLS)),
    reviewedProtocol: v.optional(v.boolean()),
    siteName: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(100)),
    siteDomain: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(253))),
    description: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(300))),
    style: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(64))),
    count: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(3)), 1),
    referenceIconAssetId: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(128))),
    reviewedPrompts: v.optional(v.pipe(v.array(v.string()), v.minLength(1), v.maxLength(3))),
    customPrompt: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(ICON_PROMPT_MAX_LENGTH))),
});
export const LogoFields = { ...logoPayload.entries, requestKey: id };
export type GenerateLogoRequest = v.InferInput<typeof logoPayload> & { requestKey?: string };

interface AiLogoServiceDeps {
    store: DatabaseStore;
    tasks: AiTaskService;
    encryptionKey?: string;
    fetchFn: typeof fetch;
    providers: AiProviderService;
    getIcons: () => WebAppIconService | undefined;
}

export class AiLogoService implements TaskExecutor {
    readonly #deps: AiLogoServiceDeps;
    // Never accept the dispatch guard's identity or configuration from an HTTP body.
    readonly #bindings = new WeakMap<TaskIdentity, {
        modelPk: string;
        configurationId: string;
        purpose: "imageGeneration" | "imageEditing";
    }>();

    constructor(deps: AiLogoServiceDeps) {
        this.#deps = deps;
    }

    async generateLogo(userId: string, request: GenerateLogoRequest): Promise<GenerateLogoResult> {
        const { requestKey = crypto.randomUUID(), ...payload } = request;
        const { tasks } = this.#deps;
        const task = await tasks.submit(userId, { kind: "logo", requestKey, payload });
        const result = isTaskActive(task.status) ? await tasks.wait(userId, task.taskId) : task;
        if (result.status !== "succeeded" || !result.progress)
            throw new AiServiceError(result.reason ?? "图标生成未完成，请核对任务和用量");
        return result.progress as GenerateLogoResult;
    }

    async #reference(userId: string, assetId: string) {
        const icon = await this.#deps.getIcons()?.getIcon(assetId);
        if (!icon) throw new AiServiceError("参考图标不存在", 404);
        if (icon.record.ownerUserId !== null && icon.record.ownerUserId !== userId) {
            const [row] = await this.#deps.store.read((db) => db
                .select({ id: webapps.id })
                .from(webapps)
                .where(and(eq(webapps.userId, userId), eq(webapps.iconAssetId, assetId), isNull(webapps.deletedAt)))
                .limit(1)
                .all());
            if (!row) throw new AiServiceError("参考图标不存在", 404);
        }
        return icon.bytes;
    }

    async #resolve(userId: string, payload: unknown) {
        requireStage(userId, "images", "send");
        const parsed = v.safeParse(logoPayload, payload);
        if (!parsed.success) throw new AiServiceError("请核对图标生成参数");
        const p = parsed.output;
        const { providers } = this.#deps;
        const target = await providers.resolvePurposeModel(
            userId,
            p.referenceIconAssetId ? "imageEditing" : "imageGeneration",
            { providerId: p.providerId, modelId: p.modelId },
        );
        if (!target.imageProtocol || (p.imageProtocol && p.imageProtocol !== target.imageProtocol) ||
            (p.configurationId && p.configurationId !== target.configurationId))
            throw new AiServiceError("模型或图片协议已变化，请重新选择并核对", 409);
        const defaults = await providers.loadUserAiDefaults(userId);
        const prefs = normalizeIconGenerationPreferences(defaults?.iconGeneration);
        if (prefs?.defaultProtocol && prefs.defaultProtocol !== target.imageProtocol &&
            !(p.reviewedProtocol && p.imageProtocol === target.imageProtocol))
            throw new AiServiceError("旧图标偏好与模型图片协议不同，请重新核对", 409);
        const style = p.style ?? prefs?.defaultStyle ?? DEFAULT_ICON_STYLE_ID;
        const resolved = resolveIconStyle(style, prefs?.customStyles);
        if (!p.customPrompt && !resolved) {
            if (p.reviewedPrompts) throw new AiServiceError("图标风格已不可用，请重新选择并核对", 409);
            throw new AiServiceError("无效的图标风格");
        }
        const reference = p.referenceIconAssetId ? await this.#reference(userId, p.referenceIconAssetId) : undefined;
        const prompts = Array.from({ length: p.count }, (_, index) => p.customPrompt ?? buildLogoPrompt({
            siteName: p.siteName,
            siteDomain: p.siteDomain,
            description: p.description,
            style,
            stylePrompt: resolved?.prompt,
            hasReference: !!reference,
            template: reference ? prefs?.referenceTemplate : prefs?.textTemplate,
            candidateIndex: index + 1,
            candidateCount: p.count,
        }));
        if (p.reviewedPrompts && (p.reviewedPrompts.length !== p.count ||
            p.reviewedPrompts.some((prompt, index) => prompt !== prompts[index])))
            throw new AiServiceError("图标模板或风格已变化，请重新核对提示词", 409);
        return { ...target, count: p.count, reference, style, prompts };
    }

    guard(db: DatabaseSync, input: TaskIdentity) {
        const binding = this.#bindings.get(input);
        if (!binding) throw new AiServiceError("请重新核对图标模型", 409);
        guardDispatchModel(db, input.userId, binding.modelPk, binding.configurationId, binding.purpose);
    }

    async authorize(input: TaskIdentity, phase: Parameters<TaskExecutor["authorize"]>[1]) {
        if (phase === "read") return { providerId: "", modelId: "", authorizationVersion: "" };
        const target = await this.#resolve(input.userId, input.payload);
        this.#bindings.set(input, {
            modelPk: target.model.id,
            configurationId: target.configurationId,
            purpose: target.reference ? "imageEditing" : "imageGeneration",
        });
        return {
            providerId: target.provider.id,
            modelId: target.model.modelId,
            authorizationVersion: digest([target.configurationId, target.imageProtocol, target.prompts]),
            budget: { maxCalls: target.count, maxImages: target.count },
        };
    }

    async execute(ctx: TaskContext): Promise<TaskCompletion> {
        const target = await this.#resolve(ctx.userId, ctx.payload);
        const { provider, model, imageProtocol, prompts, count } = target;
        if (count > ctx.budget.maxImages || count > ctx.budget.maxCalls)
            throw new AiServiceError("张数超出本次预算");
        const apiKey = await readProviderKey(provider, this.#deps.encryptionKey);
        const reference = target.reference ? await prepareReferenceImageForAi(target.reference) : undefined;
        const size = imageProtocol === "gemini" ? "1:1" : "1024x1024";
        const result: GenerateLogoResult = { images: [], promptUsed: prompts[0], usedReference: !!reference };
        for (let i = 1; i <= count; i++) {
            ctx.signal.throwIfAborted();
            const attempt = await ctx.reserve({ images: 1 });
            await ctx.dispatch(attempt);
            const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(60_000)]);
            const response = await requestOriginal({
                providerProtocol: provider.protocol,
                protocol: imageProtocol,
                baseUrl: provider.baseUrl,
                apiKey,
                modelId: model.modelId,
                prompt: prompts[i - 1],
                size,
                reference,
                signal,
                fetchFn: this.#deps.fetchFn,
            });
            const usage: AttemptUsage = { costMicros: null, size, inputImages: reference ? 1 : 0 };
            const original = await receiveOriginal(response, this.#deps.fetchFn, usage, (id) => ctx.accepted(attempt, id), signal);
            await ctx.settle(attempt, usage);
            if (!original) {
                const reason = response.status === 429 ? "图像服务商请求过于频繁，请稍后重试"
                    : response.status === 401 || response.status === 403 ? "图像服务商拒绝了请求，请检查服务商配置"
                    : "未返回有效图标，请检查模型配置和用量";
                throw new AiServiceError(reason);
            }
            result.images.push(await logoPreview(original.bytes, target.style));
            if ((usage.images ?? 0) > 1 && i < count) throw new AiServiceError("上游返回张数超出请求，已停止生成");
        }
        // Publish previews only on successful completion, after cancellation and access checks.
        return {
            commit(db) {
                db.prepare("UPDATE ai_tasks SET progress_json=? WHERE id=? AND user_id=?")
                    .run(JSON.stringify(result), ctx.taskId, ctx.userId);
            },
        };
    }
}
