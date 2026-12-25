import { STATUS_CODE } from "@std/http/status";
import { jsonFields, validator } from "@internal/validator/hono.ts";
import type { Routes } from "@internal/hono/routes.ts";
import * as v from "valibot";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import { PreferencesService, PreferencesValidationError } from "./service.ts";
import { WallpaperService } from "../wallpaper/service.ts";
import { resolveOptionalSessionUser } from "../auth/middleware.ts";
import {
    ACCENT_PREFERENCES,
    CANONICAL_REASONING_EFFORTS,
    DARK_WALLPAPER_MODES,
    GLASS_INTENSITIES,
    TAB_ICONS,
    THEME_IDS,
    VISUAL_STYLE_IDS,
} from "../../shared/contracts.ts";
import { DOCK_SYSTEM_IDS } from "../../shared/dock.ts";
import {
    ICON_CUSTOM_STYLES_MAX_COUNT,
    ICON_PROMPT_MAX_LENGTH,
    ICON_STYLE_NAME_MAX_LENGTH,
    ICON_STYLE_PROMPT_MAX_LENGTH,
} from "../../shared/icon-prompts.ts";
import {
    normalizeWallpaperPresentation,
    type WallpaperPresentation,
} from "../../shared/wallpaper-presentation.ts";
import {
    BOTANICAL_SPECIES,
    parseWallpaperSource,
    type WallpaperComposition,
} from "../../shared/wallpaper.ts";

const FocalCoord = v.pipe(
    v.number("壁纸焦点位置必须为数值"),
    v.finite("壁纸焦点位置必须为有限数值"),
    v.minValue(0, "壁纸焦点位置需在 0 到 1 之间"),
    v.maxValue(1, "壁纸焦点位置需在 0 到 1 之间"),
);
const FocalPoint = v.object({ focalX: FocalCoord, focalY: FocalCoord });
const DockSystemList = v.optional(
    v.array(v.picklist(DOCK_SYSTEM_IDS, "系统入口无效")),
);

const BackgroundImage = v.optional(v.nullable(v.pipe(
    v.string(),
    v.maxLength(2048),
    v.check(
        (value) => parseWallpaperSource(value) !== null,
        "壁纸必须是 HTTPS 地址或本人上传的壁纸",
    ),
)));

const WallpaperCompositions = v.optional(v.nullable(v.record(
    v.pipe(
        v.string(),
        v.maxLength(2048),
        v.check(
            (val) => parseWallpaperSource(val) !== null,
            "壁纸地址格式无效",
        ),
    ),
    FocalPoint,
)));

const WallpaperPresentations = v.optional(v.nullable(v.record(
    v.pipe(
        v.string(),
        v.maxLength(2048),
        v.check(
            (val) =>
                val.startsWith("data:") || parseWallpaperSource(val) !== null,
            "壁纸地址格式无效",
        ),
    ),
    v.object({ composition: v.optional(FocalPoint) }),
)));

const optNullable = <T extends v.GenericSchema>(schema: T) =>
    v.optional(v.nullable(schema));

const GenerationConfig = v.object({
    temperature: optNullable(v.pipe(
        v.number("温度参数必须为数值"),
        v.finite("温度参数必须为有限数值"),
        v.minValue(0, "温度参数需在 0 到 2 之间"),
        v.maxValue(2, "温度参数需在 0 到 2 之间"),
    )),
    topP: optNullable(v.pipe(
        v.number("采样阈值（Top-P）必须为数值"),
        v.finite("采样阈值（Top-P）必须为有限数值"),
        v.minValue(0, "采样阈值（Top-P）需在 0 到 1 之间"),
        v.maxValue(1, "采样阈值（Top-P）需在 0 到 1 之间"),
    )),
    maxTokens: optNullable(v.pipe(
        v.number("最大输出长度必须为整数"),
        v.integer("最大输出长度必须为整数"),
        v.minValue(1, "最大输出长度需为正整数"),
    )),
    reasoningEffort: optNullable(
        v.picklist(CANONICAL_REASONING_EFFORTS, "推理强度无效"),
    ),
});

const CustomIconStyleSchema = v.object({
    id: v.pipe(
        v.string("风格 ID 必须为字符串"),
        v.trim(),
        v.minLength(1, "风格 ID 不能为空"),
        v.maxLength(64, "风格 ID 过长"),
    ),
    name: v.pipe(
        v.string("风格名称必须为字符串"),
        v.trim(),
        v.minLength(1, "风格名称不能为空"),
        v.maxLength(ICON_STYLE_NAME_MAX_LENGTH, "风格名称过长"),
    ),
    prompt: v.pipe(
        v.string("风格提示词必须为字符串"),
        v.trim(),
        v.minLength(1, "风格提示词不能为空"),
        v.maxLength(ICON_STYLE_PROMPT_MAX_LENGTH, "风格提示词过长"),
    ),
});

const IconGenerationDefaultsSchema = v.object({
    defaultStyle: optNullable(v.pipe(
        v.string("默认风格必须为字符串"),
        v.trim(),
        v.maxLength(64, "默认风格 ID 过长"),
    )),
    defaultCount: optNullable(v.pipe(
        v.number("默认生成数量必须为数值"),
        v.integer("默认生成数量必须为整数"),
        v.minValue(1, "默认生成数量至少为 1"),
        v.maxValue(3, "默认生成数量最多为 3"),
    )),
    defaultProtocol: optNullable(
        v.picklist(["openai", "gemini"], "图片协议无效"),
    ),
    referenceTemplate: optNullable(v.pipe(
        v.string("有参考图模板必须为字符串"),
        v.maxLength(ICON_PROMPT_MAX_LENGTH, "有参考图模板过长"),
    )),
    textTemplate: optNullable(v.pipe(
        v.string("无参考图模板必须为字符串"),
        v.maxLength(ICON_PROMPT_MAX_LENGTH, "无参考图模板过长"),
    )),
    customStyles: optNullable(v.pipe(
        v.array(CustomIconStyleSchema),
        v.maxLength(
            ICON_CUSTOM_STYLES_MAX_COUNT,
            `自定义风格最多 ${ICON_CUSTOM_STYLES_MAX_COUNT} 个`,
        ),
    )),
});

const PatchPreferencesFields = {
    defaultEngine: v.optional(
        v.picklist(["google", "bing", "baidu", "duckduckgo"]),
    ),
    theme: v.optional(v.picklist(THEME_IDS)),
    accent: v.optional(v.picklist(ACCENT_PREFERENCES)),
    searchShape: v.optional(v.picklist(["rounded", "pill"])),
    glassIntensity: v.optional(v.picklist(GLASS_INTENSITIES)),
    visualStyle: v.optional(v.picklist(VISUAL_STYLE_IDS)),
    tabIcon: v.optional(v.picklist(TAB_ICONS)),
    searchTarget: v.optional(v.picklist(["same", "new"])),
    searchHistoryEnabled: v.optional(v.boolean("搜索历史开关必须为布尔值")),
    showAppLabels: v.optional(v.boolean("显示应用名称必须为布尔值")),
    showHomeDate: v.optional(v.boolean("首页显示日期必须为布尔值")),
    showHomeTime: v.optional(v.boolean("首页显示时间必须为布尔值")),
    showHomeContinue: v.optional(v.boolean("首页显示继续必须为布尔值")),
    homeMastheadCollapsed: v.optional(v.boolean("刊头默认收起必须为布尔值")),
    backgroundImage: BackgroundImage,
    darkWallpaperMode: v.optional(
        v.picklist(DARK_WALLPAPER_MODES, "深色壁纸模式无效"),
    ),
    darkBackgroundImage: BackgroundImage,
    botanicalScene: optNullable(
        v.picklist(BOTANICAL_SPECIES, "内置插画种类无效"),
    ),
    wallpaperPresentations: WallpaperPresentations,
    aiGenerationDefaults: optNullable(v.object({
        default: optNullable(GenerationConfig),
        models: optNullable(v.record(v.string(), v.nullable(GenerationConfig))),
        iconGeneration: optNullable(IconGenerationDefaultsSchema),
        tools: optNullable(v.object({
            documents: v.optional(v.boolean("搜索文档开关必须为布尔值")),
            apps: v.optional(v.boolean("搜索应用开关必须为布尔值")),
            webSearch: v.optional(v.boolean("联网搜索开关必须为布尔值")),
        })),
    })),
    wallpaperCompositions: WallpaperCompositions,
    dock: optNullable(v.object({
        systemOrder: DockSystemList,
        hiddenSystemIds: DockSystemList,
        appIds: v.optional(v.array(v.string())),
    })),
};

export function registerPreferencesRoutes(
    routes: Routes<AppEnv>,
    deps: AppDeps,
): void {
    const service = new PreferencesService(deps.store, deps.settings);
    const wallpaper = deps.wallpaper ?? new WallpaperService();

    routes.public.get("/api/preferences", async (c) => {
        const user = await resolveOptionalSessionUser(c, deps.auth);
        return c.success(
            user ? await service.get(user.id) : await service.getDefaults(),
        );
    });

    routes.patch(
        "/api/preferences",
        validator(jsonFields(PatchPreferencesFields)),
        async (c, data) => {
            if (Object.values(data).every((value) => value === undefined)) {
                return c.fail(STATUS_CODE.BadRequest, "至少修改一项偏好");
            }
            const user = c.get("user");
            return await wallpaper.withLock(async () => {
                const uploadedFocalsToSync: Array<{
                    id: string;
                    focalX: number;
                    focalY: number;
                }> = [];

                const verifySource = async (
                    raw: string,
                    invalidMessage: string,
                ): Promise<
                    | { ok: true; canonical: string; uploadedId?: string }
                    | { ok: false; status: 400 | 404; message: string }
                > => {
                    const source = parseWallpaperSource(raw);
                    if (!source) {
                        return {
                            ok: false,
                            status: STATUS_CODE.BadRequest,
                            message: invalidMessage,
                        };
                    }
                    if (source.type === "uploaded") {
                        const id = source.value.slice("/api/wallpaper/".length);
                        if (!await wallpaper.getWallpaper(id, user.id)) {
                            return {
                                ok: false,
                                status: STATUS_CODE.NotFound,
                                message: "壁纸不存在",
                            };
                        }
                        return {
                            ok: true,
                            canonical: source.value,
                            uploadedId: id,
                        };
                    }
                    return { ok: true, canonical: source.value };
                };

                for (
                    const field of [
                        "backgroundImage",
                        "darkBackgroundImage",
                    ] as const
                ) {
                    const value = data[field];
                    if (value === undefined || value === null) continue;
                    const checked = await verifySource(
                        value,
                        "壁纸地址格式非法",
                    );
                    if (!checked.ok) {
                        return c.fail(checked.status, checked.message);
                    }
                    data[field] = checked.canonical;
                }

                if (data.wallpaperPresentations) {
                    const canonical: Record<string, WallpaperPresentation> = {};
                    for (
                        const [key, pres] of Object.entries(
                            data.wallpaperPresentations,
                        )
                    ) {
                        if (key.startsWith("data:")) {
                            if (pres) {
                                canonical[key] = normalizeWallpaperPresentation(
                                    pres,
                                );
                            }
                            continue;
                        }
                        const checked = await verifySource(
                            key,
                            "壁纸地址格式无效",
                        );
                        if (!checked.ok) {
                            return c.fail(checked.status, checked.message);
                        }
                        if (checked.uploadedId && pres?.composition) {
                            uploadedFocalsToSync.push({
                                id: checked.uploadedId,
                                ...pres.composition,
                            });
                        }
                        if (pres) {
                            canonical[checked.canonical] =
                                normalizeWallpaperPresentation(pres);
                        }
                    }
                    data.wallpaperPresentations = canonical;
                }

                if (data.wallpaperCompositions) {
                    const canonical: Record<string, WallpaperComposition> = {};
                    for (
                        const [key, comp] of Object.entries(
                            data.wallpaperCompositions,
                        )
                    ) {
                        const checked = await verifySource(
                            key,
                            "壁纸地址格式无效",
                        );
                        if (!checked.ok) {
                            return c.fail(checked.status, checked.message);
                        }
                        if (checked.uploadedId && comp) {
                            uploadedFocalsToSync.push({
                                id: checked.uploadedId,
                                ...comp,
                            });
                        }
                        if (comp) {
                            canonical[checked.canonical] = {
                                focalX: comp.focalX,
                                focalY: comp.focalY,
                            };
                        }
                    }
                    data.wallpaperCompositions = canonical;
                }

                // Pass 2: Atomic DB update and manifest synchronization
                let updated;
                try {
                    updated = await service.update(user.id, data);
                } catch (error) {
                    if (error instanceof PreferencesValidationError) {
                        return c.fail(STATUS_CODE.BadRequest, error.message);
                    }
                    throw error;
                }
                const syncedIds = new Set<string>();
                for (let i = uploadedFocalsToSync.length - 1; i >= 0; i--) {
                    const item = uploadedFocalsToSync[i];
                    if (syncedIds.has(item.id)) continue;
                    syncedIds.add(item.id);
                    await wallpaper.updateWallpaperComposition(
                        item.id,
                        user.id,
                        { focalX: item.focalX, focalY: item.focalY },
                    );
                }
                return c.success(updated);
            });
        },
    );
}
