import { and, eq, isNull } from "drizzle-orm";
import type { DatabaseStore } from "../../db/database.ts";
import { webapps } from "../../db/schema.ts";
import { decryptApiKey } from "./crypto.ts";
import {
    generateLogoCandidates,
    type GenerateLogoResult,
    prepareReferenceImageForAi,
    type ReferenceImageInput,
} from "./images.ts";
import {
    DEFAULT_ICON_STYLE_ID,
    type IconGenerationPreferences,
    normalizeIconGenerationPreferences,
    resolveIconStyle,
} from "@shared/icon-prompts.ts";
import type { WebAppIconService } from "../webapp-icons/service.ts";
import type { ImageProtocol, LogoStyle } from "./types.ts";
import type { AiProviderService } from "./provider-service.ts";
import { AiServiceError } from "./errors.ts";

export interface GenerateLogoRequest {
    providerId: string;
    modelId: string;
    siteName: string;
    siteDomain?: string;
    description?: string;
    style?: LogoStyle;
    imageProtocol: ImageProtocol;
    count?: number;
    referenceIconAssetId?: string;
    customPrompt?: string;
    icons?: WebAppIconService;
}

export interface AiLogoServiceDeps {
    store: DatabaseStore;
    encryptionKey?: string;
    fetchFn: typeof fetch;
    providers: AiProviderService;
    getIcons: () => WebAppIconService | undefined;
}

export class AiLogoService {
    readonly #store: DatabaseStore;
    readonly #encryptionKey?: string;
    readonly #fetchFn: typeof fetch;
    readonly #providers: AiProviderService;
    readonly #getIcons: () => WebAppIconService | undefined;

    constructor(deps: AiLogoServiceDeps) {
        this.#store = deps.store;
        this.#encryptionKey = deps.encryptionKey;
        this.#fetchFn = deps.fetchFn;
        this.#providers = deps.providers;
        this.#getIcons = deps.getIcons;
    }

    async generateLogo(
        userId: string,
        request: GenerateLogoRequest,
    ): Promise<GenerateLogoResult> {
        const { provider, model } = await this.#providers.resolvePurposeModel(
            userId,
            request.referenceIconAssetId ? "imageEditing" : "imageGeneration",
            { providerId: request.providerId, modelId: request.modelId },
        );

        const userDefaults = await this.#providers.loadUserAiDefaults(userId);
        const iconPrefs: IconGenerationPreferences | undefined = userDefaults
            ? normalizeIconGenerationPreferences(
                (userDefaults as Record<string, unknown>).iconGeneration,
            )
            : undefined;

        const styleId = request.style?.trim() ||
            iconPrefs?.defaultStyle ||
            DEFAULT_ICON_STYLE_ID;
        const trimmedCustomPrompt = request.customPrompt?.trim();
        const resolvedStyle = resolveIconStyle(
            styleId,
            iconPrefs?.customStyles,
        );
        if (!trimmedCustomPrompt && !resolvedStyle) {
            throw new AiServiceError("无效的图标风格", 400);
        }

        let referenceImage: ReferenceImageInput | undefined;
        if (request.referenceIconAssetId) {
            const iconService = request.icons ?? this.#getIcons();
            if (!iconService) {
                throw new AiServiceError("参考图标不存在", 404);
            }
            const icon = await iconService.getIcon(
                request.referenceIconAssetId,
            );
            if (!icon) {
                throw new AiServiceError("参考图标不存在", 404);
            }
            if (
                icon.record.ownerUserId !== null &&
                icon.record.ownerUserId !== userId
            ) {
                const referencedByUser = await this.#store.run(async (db) => {
                    const [row] = await db
                        .select({ id: webapps.id })
                        .from(webapps)
                        .where(
                            and(
                                eq(webapps.userId, userId),
                                eq(
                                    webapps.iconAssetId,
                                    request.referenceIconAssetId!,
                                ),
                                isNull(webapps.deletedAt),
                            ),
                        )
                        .limit(1)
                        .all();
                    return Boolean(row);
                });
                if (!referencedByUser) {
                    throw new AiServiceError("参考图标不存在", 404);
                }
            }
            referenceImage = await prepareReferenceImageForAi(icon.bytes);
        }

        const apiKey = await decryptApiKey(
            provider.encryptedApiKey,
            this.#encryptionKey,
        );
        const template = referenceImage
            ? iconPrefs?.referenceTemplate
            : iconPrefs?.textTemplate;

        return await generateLogoCandidates({
            baseUrl: provider.baseUrl,
            apiKey,
            modelId: model.modelId,
            siteName: request.siteName,
            siteDomain: request.siteDomain,
            description: request.description,
            style: resolvedStyle?.id ?? styleId,
            stylePrompt: resolvedStyle?.prompt,
            template,
            customPrompt: trimmedCustomPrompt,
            referenceImage,
            count: request.count ?? 1,
            imageProtocol: request.imageProtocol,
            fetchFn: this.#fetchFn,
        });
    }
}
