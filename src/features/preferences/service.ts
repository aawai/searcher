import { and, eq, isNull } from "drizzle-orm";
import type { DatabaseStore, SearchDatabase } from "../../db/database.ts";
import { preferences, webapps } from "../../db/schema.ts";
import {
    DEFAULT_DOCK_PREFERENCES,
    DOCK_SYSTEM_IDS,
    type DockPreferences,
    isValidDockSystemId,
    normalizeDockPreferences,
} from "@shared/dock.ts";
import {
    type CustomIconStylePreset,
    type IconGenerationPreferences,
    normalizeIconGenerationPreferences,
} from "@shared/icon-prompts.ts";
import {
    type AiGenerationDefaultsDto,
    type AskToolsPreference,
    DEFAULT_ACCENT,
    DEFAULT_BOTANICAL_SCENE,
    DEFAULT_DARK_WALLPAPER_MODE,
    DEFAULT_GLASS_INTENSITY,
    DEFAULT_TAB_ICON,
    DEFAULT_VISUAL_STYLE,
    normalizeBotanicalSpecies,
    normalizeDarkWallpaperMode,
    normalizeGlassIntensity,
    normalizeTabIcon,
    normalizeVisualStyle,
    normalizeWallpaperCompositions,
    type PreferencesDto,
    type UserGenerationConfig,
    type WallpaperComposition,
} from "@shared/contracts.ts";
import {
    DEFAULT_WALLPAPER_PRESENTATION,
    normalizeWallpaperPresentation,
    normalizeWallpaperPresentations,
    touchWallpaperPresentation,
    type WallpaperPresentation,
    wallpaperPresentation,
} from "@shared/wallpaper-presentation.ts";
import { parseWallpaperSource } from "@shared/wallpaper.ts";
import type { SystemSettingsStore } from "../system/settings-store.ts";

export class PreferencesValidationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "PreferencesValidationError";
    }
}

export type UpdateIconGenerationInput = {
    defaultStyle?: string | null;
    defaultCount?: number | null;
    defaultProtocol?: "openai" | "gemini" | null;
    referenceTemplate?: string | null;
    textTemplate?: string | null;
    customStyles?: CustomIconStylePreset[] | null;
};

type NullableUserGenerationConfigPatch = Partial<
    {
        [K in keyof UserGenerationConfig]: UserGenerationConfig[K] | null;
    }
>;

export type UpdateAiGenerationDefaultsInput = {
    default?: NullableUserGenerationConfigPatch | null;
    models?: Record<string, NullableUserGenerationConfigPatch | null> | null;
    iconGeneration?: UpdateIconGenerationInput | null;
    tools?: AskToolsPreference | null;
} | null;

const defaults: PreferencesDto = {
    defaultEngine: "bing",
    theme: "system",
    accent: DEFAULT_ACCENT,
    searchShape: "rounded",
    glassIntensity: DEFAULT_GLASS_INTENSITY,
    visualStyle: DEFAULT_VISUAL_STYLE,
    tabIcon: DEFAULT_TAB_ICON,
    backgroundImage: null,
    darkWallpaperMode: DEFAULT_DARK_WALLPAPER_MODE,
    darkBackgroundImage: null,
    botanicalScene: DEFAULT_BOTANICAL_SCENE,
    searchTarget: "same",
    searchHistoryEnabled: false,
    showAppLabels: true,
    showHomeDate: true,
    showHomeTime: false,
    showHomeContinue: true,
    homeMastheadCollapsed: true,
    aiGenerationDefaults: { models: {} },
    wallpaperPresentations: {},
    dock: { ...DEFAULT_DOCK_PREFERENCES },
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseJsonOr<T>(
    raw: string | null | undefined,
    fallback: T,
    transform: (parsed: unknown) => T,
): T {
    if (!raw) return fallback;
    try {
        return transform(JSON.parse(raw));
    } catch {
        return fallback;
    }
}

function cleanConfig(raw?: unknown): UserGenerationConfig | undefined {
    if (!isPlainObject(raw)) return undefined;
    const result: UserGenerationConfig = {};
    if (
        typeof raw.temperature === "number" && Number.isFinite(raw.temperature)
    ) {
        result.temperature = raw.temperature;
    }
    if (typeof raw.topP === "number" && Number.isFinite(raw.topP)) {
        result.topP = raw.topP;
    }
    if (typeof raw.maxTokens === "number" && Number.isFinite(raw.maxTokens)) {
        result.maxTokens = Math.floor(raw.maxTokens);
    }
    if (typeof raw.reasoningEffort === "string") {
        result.reasoningEffort = raw
            .reasoningEffort as UserGenerationConfig["reasoningEffort"];
    }
    return Object.keys(result).length > 0 ? result : undefined;
}

function cleanToolsPreference(
    raw?: unknown,
): AskToolsPreference | undefined {
    if (!isPlainObject(raw)) return undefined;
    const result: AskToolsPreference = {};
    if (typeof raw.documents === "boolean") {
        result.documents = raw.documents;
    }
    if (typeof raw.apps === "boolean") {
        result.apps = raw.apps;
    }
    if (typeof raw.webSearch === "boolean") {
        result.webSearch = raw.webSearch;
    }
    return Object.keys(result).length > 0 ? result : undefined;
}

function parseAiGenerationDefaults(
    raw?: string | null,
): AiGenerationDefaultsDto {
    return parseJsonOr(raw, { models: {} }, (parsed) => {
        if (!isPlainObject(parsed)) return { models: {} };
        const models: Record<string, UserGenerationConfig> = {};
        if (isPlainObject(parsed.models)) {
            for (const [k, v] of Object.entries(parsed.models)) {
                const cleaned = cleanConfig(v);
                if (cleaned) models[k] = cleaned;
            }
        }
        const iconGeneration = normalizeIconGenerationPreferences(
            parsed.iconGeneration,
        );
        const tools = cleanToolsPreference(parsed.tools);
        return {
            default: cleanConfig(parsed.default),
            models,
            ...(iconGeneration ? { iconGeneration } : {}),
            ...(tools ? { tools } : {}),
        };
    });
}

function parseWallpaperCompositions(
    raw?: string | null,
): Record<string, WallpaperComposition> {
    return parseJsonOr(raw, {}, normalizeWallpaperCompositions);
}

function parseWallpaperPresentations(
    raw?: string | null,
): Record<string, WallpaperPresentation> | undefined {
    return parseJsonOr(
        raw,
        undefined,
        (parsed) =>
            isPlainObject(parsed)
                ? (parsed as Record<string, WallpaperPresentation>)
                : undefined,
    );
}

function parseDockPreferences(raw?: string | null): DockPreferences {
    return parseJsonOr(
        raw,
        { ...DEFAULT_DOCK_PREFERENCES },
        normalizeDockPreferences,
    );
}

function toDto(row: typeof preferences.$inferSelect): PreferencesDto {
    const compositions = parseWallpaperCompositions(row.wallpaperCompositions);
    const presentations = normalizeWallpaperPresentations(
        parseWallpaperPresentations(row.wallpaperPresentations),
        {
            currentSource: row.backgroundImage,
            additionalSources: [row.darkBackgroundImage],
            legacyCompositions: compositions,
        },
    );

    for (const activeSource of [row.backgroundImage, row.darkBackgroundImage]) {
        if (!activeSource) continue;
        const canonicalBg = parseWallpaperSource(activeSource)?.value ??
            activeSource;
        if (!presentations[canonicalBg]) {
            presentations[canonicalBg] = wallpaperPresentation(
                canonicalBg,
                presentations,
            );
        }
        if (compositions[canonicalBg]) {
            presentations[canonicalBg].composition = compositions[canonicalBg];
        } else if (presentations[canonicalBg]?.composition) {
            compositions[canonicalBg] = presentations[canonicalBg].composition;
        }
    }

    for (const [key, comp] of Object.entries(compositions)) {
        if (presentations[key]) presentations[key].composition = comp;
    }

    return {
        defaultEngine: row.defaultEngine,
        theme: row.theme,
        accent: row.accent,
        searchShape: row.searchShape ?? "rounded",
        glassIntensity: normalizeGlassIntensity(row.glassIntensity),
        visualStyle: normalizeVisualStyle(row.visualStyle),
        tabIcon: normalizeTabIcon(row.tabIcon),
        backgroundImage: row.backgroundImage,
        darkWallpaperMode: normalizeDarkWallpaperMode(row.darkWallpaperMode),
        darkBackgroundImage: row.darkBackgroundImage,
        botanicalScene: normalizeBotanicalSpecies(row.botanicalScene),
        wallpaperPresentations: presentations,
        searchTarget: row.searchTarget,
        searchHistoryEnabled: row.searchHistoryEnabled ?? false,
        showAppLabels: row.showAppLabels ?? true,
        showHomeDate: row.showHomeDate ?? true,
        showHomeTime: row.showHomeTime ?? false,
        showHomeContinue: row.showHomeContinue ?? true,
        homeMastheadCollapsed: row.homeMastheadCollapsed ?? true,
        aiGenerationDefaults: parseAiGenerationDefaults(
            row.aiGenerationDefaults,
        ),
        dock: parseDockPreferences(row.dock),
    };
}

function mergeAiGenerationDefaults(
    existingRaw: string | null | undefined,
    patch: NonNullable<UpdateAiGenerationDefaultsInput>,
): string {
    const current = parseAiGenerationDefaults(existingRaw);
    let mergedDefault = current.default;
    if (patch.default === null) {
        mergedDefault = undefined;
    } else if (patch.default !== undefined) {
        mergedDefault = cleanConfig({ ...current.default, ...patch.default });
    }

    const mergedModels: Record<string, UserGenerationConfig> = {
        ...current.models,
    };
    if (patch.models) {
        for (const [mId, mConf] of Object.entries(patch.models)) {
            if (mConf === null) {
                delete mergedModels[mId];
            } else if (mConf !== undefined) {
                const cleaned = cleanConfig({ ...mergedModels[mId], ...mConf });
                if (cleaned) mergedModels[mId] = cleaned;
                else delete mergedModels[mId];
            }
        }
    }

    let mergedIconGeneration: IconGenerationPreferences | undefined =
        current.iconGeneration;
    if (patch.iconGeneration === null) {
        mergedIconGeneration = undefined;
    } else if (patch.iconGeneration !== undefined) {
        const nextRaw: Record<string, unknown> = { ...current.iconGeneration };
        for (const [key, value] of Object.entries(patch.iconGeneration)) {
            if (value !== undefined) {
                nextRaw[key] = value === null ? undefined : value;
            }
        }
        mergedIconGeneration = normalizeIconGenerationPreferences(nextRaw);
    }

    let mergedTools: AskToolsPreference | undefined = current.tools;
    if (patch.tools === null) {
        mergedTools = undefined;
    } else if (patch.tools !== undefined) {
        mergedTools = cleanToolsPreference({ ...current.tools, ...patch.tools });
    }

    const merged: AiGenerationDefaultsDto = {
        ...(mergedDefault ? { default: mergedDefault } : {}),
        models: mergedModels,
        ...(mergedIconGeneration
            ? { iconGeneration: mergedIconGeneration }
            : {}),
        ...(mergedTools ? { tools: mergedTools } : {}),
    };
    return JSON.stringify(merged);
}

async function mergeDockPreferences(
    db: SearchDatabase,
    userId: string,
    existingRaw: string | null | undefined,
    dock: Partial<DockPreferences>,
): Promise<string> {
    const current = parseDockPreferences(existingRaw);

    let systemOrder = current.systemOrder;
    if (dock.systemOrder !== undefined) {
        if (
            !Array.isArray(dock.systemOrder) ||
            dock.systemOrder.length !== DOCK_SYSTEM_IDS.length ||
            new Set(dock.systemOrder).size !== DOCK_SYSTEM_IDS.length ||
            !dock.systemOrder.every((id) => isValidDockSystemId(id))
        ) {
            throw new PreferencesValidationError(
                "任务栏入口配置已变更，请刷新页面后重试",
            );
        }
        systemOrder = [...dock.systemOrder];
    }

    let hiddenSystemIds = current.hiddenSystemIds;
    if (dock.hiddenSystemIds !== undefined) {
        if (
            !Array.isArray(dock.hiddenSystemIds) ||
            new Set(dock.hiddenSystemIds).size !==
                dock.hiddenSystemIds.length ||
            !dock.hiddenSystemIds.every((id) => isValidDockSystemId(id))
        ) {
            throw new PreferencesValidationError(
                "隐藏系统入口列表不能重复且必须为合法系统入口",
            );
        }
        hiddenSystemIds = [...dock.hiddenSystemIds];
    }

    let appIds = current.appIds;
    if (dock.appIds !== undefined) {
        if (!Array.isArray(dock.appIds)) {
            throw new PreferencesValidationError("固定应用列表必须为数组");
        }
        const seen = new Set<string>();
        for (const id of dock.appIds) {
            if (typeof id !== "string" || !id.trim()) {
                throw new PreferencesValidationError("应用 ID 无效");
            }
            if (seen.has(id)) {
                throw new PreferencesValidationError("固定应用不能重复");
            }
            seen.add(id);
        }
        if (dock.appIds.length > 0) {
            const validRows = await db
                .select({ id: webapps.id })
                .from(webapps)
                .where(
                    and(eq(webapps.userId, userId), isNull(webapps.deletedAt)),
                )
                .all();
            const validSet = new Set(validRows.map((r) => r.id));
            for (const id of dock.appIds) {
                if (!validSet.has(id)) {
                    throw new PreferencesValidationError(
                        "应用不存在或已被删除",
                    );
                }
            }
        }
        appIds = [...dock.appIds];
    }

    return JSON.stringify({ systemOrder, hiddenSystemIds, appIds });
}

function mergeWallpaperState(
    existingRow: typeof preferences.$inferSelect | undefined,
    updates: {
        backgroundImage?: string | null;
        darkBackgroundImage?: string | null;
        wallpaperPresentations?:
            | Record<string, Partial<WallpaperPresentation>>
            | null;
        wallpaperCompositions?: Record<string, WallpaperComposition> | null;
    },
): {
    wallpaperPresentations?: string;
    wallpaperCompositions?: string;
} {
    const nextBg = updates.backgroundImage !== undefined
        ? updates.backgroundImage
        : existingRow?.backgroundImage;
    const nextDarkBg = updates.darkBackgroundImage !== undefined
        ? updates.darkBackgroundImage
        : existingRow?.darkBackgroundImage;
    const protectedSlots = [nextBg, nextDarkBg];

    const currentComps = parseWallpaperCompositions(
        existingRow?.wallpaperCompositions,
    );
    let mergedPres = normalizeWallpaperPresentations(
        parseWallpaperPresentations(existingRow?.wallpaperPresentations),
        {
            currentSource: existingRow?.backgroundImage,
            additionalSources: [existingRow?.darkBackgroundImage],
            legacyCompositions: currentComps,
        },
    );

    if (updates.wallpaperPresentations === null) {
        mergedPres = {};
    } else if (updates.wallpaperPresentations !== undefined) {
        for (
            const [key, pres] of Object.entries(updates.wallpaperPresentations)
        ) {
            const canonicalKey = parseWallpaperSource(key)?.value ?? key;
            mergedPres = touchWallpaperPresentation(
                mergedPres,
                canonicalKey,
                normalizeWallpaperPresentation(pres),
                protectedSlots,
            );
        }
    }

    if (updates.wallpaperCompositions === null) {
        for (const key of Object.keys(currentComps)) delete currentComps[key];
    } else if (updates.wallpaperCompositions !== undefined) {
        const normalizedComps = normalizeWallpaperCompositions(
            updates.wallpaperCompositions,
        );
        for (const [key, comp] of Object.entries(normalizedComps)) {
            currentComps[key] = comp;
            mergedPres[key] = mergedPres[key]
                ? { ...mergedPres[key], composition: comp }
                : { ...DEFAULT_WALLPAPER_PRESENTATION, composition: comp };
        }
    }

    for (const activeSource of protectedSlots) {
        if (!activeSource) continue;
        const bgKey = parseWallpaperSource(activeSource)?.value ?? activeSource;
        if (!mergedPres[bgKey]) {
            mergedPres[bgKey] = wallpaperPresentation(bgKey, mergedPres);
        }
        mergedPres = touchWallpaperPresentation(
            mergedPres,
            bgKey,
            mergedPres[bgKey],
            protectedSlots,
        );
    }

    for (const [key, pres] of Object.entries(mergedPres)) {
        if (pres.composition) currentComps[key] = pres.composition;
    }

    const result: {
        wallpaperPresentations?: string;
        wallpaperCompositions?: string;
    } = {
        wallpaperPresentations: JSON.stringify(mergedPres),
    };
    if (
        updates.wallpaperCompositions !== undefined ||
        updates.wallpaperPresentations !== undefined
    ) {
        result.wallpaperCompositions = JSON.stringify(currentComps);
    }
    return result;
}

export class PreferencesService {
    private readonly store: DatabaseStore;
    private readonly settingsStore?: SystemSettingsStore;

    constructor(
        store: DatabaseStore,
        settingsStore?: SystemSettingsStore,
    ) {
        this.store = store;
        this.settingsStore = settingsStore;
    }

    async getDefaults(): Promise<PreferencesDto> {
        if (!this.settingsStore) return { ...defaults };
        const sys = await this.settingsStore.get();
        return {
            ...defaults,
            defaultEngine: sys.defaultEngine,
            theme: sys.defaultTheme,
            searchTarget: sys.defaultSearchTarget,
        };
    }

    async get(userId: string): Promise<PreferencesDto> {
        const row = await this.store.read(async (db) => {
            const [found] = await db.select().from(preferences)
                .where(eq(preferences.userId, userId)).limit(1).all();
            return found ?? null;
        });
        return row ? toDto(row) : await this.getDefaults();
    }

    async update(
        userId: string,
        updates:
            & Partial<
                Omit<
                    PreferencesDto,
                    | "aiGenerationDefaults"
                    | "wallpaperCompositions"
                    | "wallpaperPresentations"
                    | "dock"
                >
            >
            & {
                aiGenerationDefaults?: UpdateAiGenerationDefaultsInput;
                wallpaperCompositions?:
                    | Record<string, WallpaperComposition>
                    | null;
                wallpaperPresentations?:
                    | Record<string, Partial<WallpaperPresentation>>
                    | null;
                dock?: Partial<DockPreferences> | null;
            },
    ): Promise<PreferencesDto> {
        const canonicalDefaults = await this.getDefaults();
        const {
            aiGenerationDefaults,
            wallpaperCompositions,
            wallpaperPresentations,
            dock,
            ...rest
        } = updates;

        return await this.store.run(async (db) => {
            let cachedRow: typeof preferences.$inferSelect | undefined;
            let rowLoaded = false;
            const loadExisting = async () => {
                if (!rowLoaded) {
                    const [row] = await db.select().from(preferences)
                        .where(eq(preferences.userId, userId)).limit(1).all();
                    cachedRow = row;
                    rowLoaded = true;
                }
                return cachedRow;
            };

            const patchValues: Record<string, unknown> = {};
            for (const [key, val] of Object.entries(rest)) {
                if (val !== undefined) patchValues[key] = val;
            }

            if (aiGenerationDefaults === null) {
                patchValues.aiGenerationDefaults = JSON.stringify({
                    models: {},
                });
            } else if (aiGenerationDefaults !== undefined) {
                patchValues.aiGenerationDefaults = mergeAiGenerationDefaults(
                    (await loadExisting())?.aiGenerationDefaults,
                    aiGenerationDefaults,
                );
            }

            if (dock === null) {
                patchValues.dock = JSON.stringify(DEFAULT_DOCK_PREFERENCES);
            } else if (dock !== undefined) {
                patchValues.dock = await mergeDockPreferences(
                    db,
                    userId,
                    (await loadExisting())?.dock,
                    dock,
                );
            }

            if (
                wallpaperPresentations !== undefined ||
                wallpaperCompositions !== undefined ||
                rest.backgroundImage !== undefined ||
                rest.darkBackgroundImage !== undefined
            ) {
                const wpState = mergeWallpaperState(await loadExisting(), {
                    backgroundImage: rest.backgroundImage,
                    darkBackgroundImage: rest.darkBackgroundImage,
                    wallpaperPresentations,
                    wallpaperCompositions,
                });
                if (wpState.wallpaperPresentations !== undefined) {
                    patchValues.wallpaperPresentations =
                        wpState.wallpaperPresentations;
                }
                if (wpState.wallpaperCompositions !== undefined) {
                    patchValues.wallpaperCompositions =
                        wpState.wallpaperCompositions;
                }
            }

            if (Object.keys(patchValues).length === 0) {
                const existing = await loadExisting();
                return existing ? toDto(existing) : canonicalDefaults;
            }

            const {
                aiGenerationDefaults: defAi,
                wallpaperPresentations: defPres,
                dock: defDock,
                ...scalarDefaults
            } = canonicalDefaults;

            await db.insert(preferences).values({
                userId,
                ...scalarDefaults,
                searchHistoryEnabled: scalarDefaults.searchHistoryEnabled ??
                    false,
                aiGenerationDefaults: JSON.stringify(defAi ?? { models: {} }),
                wallpaperCompositions: JSON.stringify({}),
                wallpaperPresentations: JSON.stringify(defPres ?? {}),
                dock: JSON.stringify(defDock ?? DEFAULT_DOCK_PREFERENCES),
                ...patchValues,
            }).onConflictDoUpdate({
                target: preferences.userId,
                set: patchValues,
            }).run();

            const [saved] = await db.select().from(preferences)
                .where(eq(preferences.userId, userId)).limit(1).all();
            if (!saved) throw new Error("Preferences update did not persist");
            return toDto(saved);
        });
    }
}
