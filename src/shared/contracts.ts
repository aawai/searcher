export * from "./wallpaper.ts";
export * from "./dock.ts";
import type { DockPreferences } from "./dock.ts";
import type { IconGenerationPreferences } from "./icon-prompts.ts";
import type { WallpaperPresentation } from "./wallpaper-presentation.ts";
export type { WallpaperPresentation };
import type { EngineId } from "./engines.ts";
import type { BotanicalSpecies } from "./wallpaper.ts";

/** 主题偏好，顺序即主题图块顺序；高对比两项为应用自有配色，不模拟系统强制颜色。 */
export const THEME_IDS = [
    "system",
    "light",
    "dark",
    "high-contrast-light",
    "high-contrast-dark",
] as const;
export type ThemeId = (typeof THEME_IDS)[number];
export const DEFAULT_THEME: ThemeId = "system";

export function isThemeId(raw: unknown): raw is ThemeId {
    return typeof raw === "string" &&
        (THEME_IDS as readonly string[]).includes(raw);
}

export function normalizeTheme(raw: unknown): ThemeId {
    return isThemeId(raw) ? raw : DEFAULT_THEME;
}

/** Shared registration and credential-change validation limits. */
export const AUTH_CREDENTIAL_RULES = {
    username: { minLength: 3, maxLength: 32 },
    password: { minLength: 8, maxLength: 128 },
} as const;
export const AUTH_USERNAME_PATTERN =
    `^\\s*[a-zA-Z0-9_]{${AUTH_CREDENTIAL_RULES.username.minLength},${AUTH_CREDENTIAL_RULES.username.maxLength}}\\s*$`;

export const ACCENT_IDS = [
    "blue",
    "teal",
    "violet",
    "rose",
    "orange",
    "mono",
] as const;
export type AccentId = (typeof ACCENT_IDS)[number];

/** 强调色偏好：跟随壁纸（默认）或手选的预设覆盖。 */
export const ACCENT_PREFERENCES = ["wallpaper", ...ACCENT_IDS] as const;
export type AccentPreference = (typeof ACCENT_PREFERENCES)[number];
export const DEFAULT_ACCENT: AccentPreference = "wallpaper";
export const DEFAULT_GUEST_ACCENT: AccentPreference = "wallpaper";
export const DEFAULT_BOTANICAL_SCENE: BotanicalSpecies = "auto";

/** 视觉风格偏好：四象限体系（标准通透 / 鲜明撞色 / 柔光鹅卵石 / 点阵像素）。 */
export const VISUAL_STYLE_IDS = [
    "standard",
    "vivid",
    "pebble",
    "retro",
] as const;
export type VisualStyle = (typeof VISUAL_STYLE_IDS)[number];
export const DEFAULT_VISUAL_STYLE: VisualStyle = "standard";

export function isVisualStyle(raw: unknown): raw is VisualStyle {
    return typeof raw === "string" &&
        (VISUAL_STYLE_IDS as readonly string[]).includes(raw);
}

export function normalizeVisualStyle(raw: unknown): VisualStyle {
    return isVisualStyle(raw) ? raw : DEFAULT_VISUAL_STYLE;
}

/** 实色零模糊视觉风格（强制禁用 backdrop-filter 与通透玻璃开关）。 */
export function isOpaqueVisualStyle(style: VisualStyle): boolean {
    return style === "vivid" || style === "pebble" || style === "retro";
}

/** Phase 2 首页 WebGPU 插画可插拔后处理着装标识。 */
export type SceneDressId =
    | "natural"
    | "risograph"
    | "soft-pebble"
    | "hd2d-pixel";

export const VISUAL_STYLE_SCENE_DRESS: Readonly<
    Record<VisualStyle, SceneDressId>
> = {
    standard: "natural",
    vivid: "risograph",
    pebble: "soft-pebble",
    retro: "hd2d-pixel",
};

/** 玻璃效果档位：驱动 Material 与 Floating 表面的 fill、blur、edge。 */
export const GLASS_INTENSITIES = ["off", "soft", "regular", "clear"] as const;
export type GlassIntensity = (typeof GLASS_INTENSITIES)[number];
export const DEFAULT_GLASS_INTENSITY: GlassIntensity = "regular";

export function normalizeGlassIntensity(raw: unknown): GlassIntensity {
    if (
        typeof raw === "string" &&
        (GLASS_INTENSITIES as readonly string[]).includes(raw)
    ) {
        return raw as GlassIntensity;
    }
    return DEFAULT_GLASS_INTENSITY;
}

/** 浏览器标签图标：刊头“s.”（默认）或键帽“/”；安装图标固定为刊头。 */
export const TAB_ICONS = ["editorial", "keycap"] as const;
export type TabIcon = (typeof TAB_ICONS)[number];
export const DEFAULT_TAB_ICON: TabIcon = "editorial";

export function normalizeTabIcon(raw: unknown): TabIcon {
    if (
        typeof raw === "string" &&
        (TAB_ICONS as readonly string[]).includes(raw)
    ) {
        return raw as TabIcon;
    }
    return DEFAULT_TAB_ICON;
}

/** 深色模式下的壁纸呈现方式：跟随浅色 / 氛围流光 / 深黑画布 / 独立壁纸。 */
export const DARK_WALLPAPER_MODES = [
    "follow",
    "ambient",
    "canvas",
    "custom",
] as const;
export type DarkWallpaperMode = (typeof DARK_WALLPAPER_MODES)[number];
export const WALLPAPER_MAX_BYTES = 5 * 1024 * 1024;
export const DEFAULT_DARK_WALLPAPER_MODE: DarkWallpaperMode = "follow";

export function normalizeDarkWallpaperMode(raw: unknown): DarkWallpaperMode {
    if (
        typeof raw === "string" &&
        (DARK_WALLPAPER_MODES as readonly string[]).includes(raw)
    ) {
        return raw as DarkWallpaperMode;
    }
    return DEFAULT_DARK_WALLPAPER_MODE;
}

export interface AccentMeta {
    readonly id: AccentId;
    readonly label: string;
    readonly light: string;
    readonly dark: string;
}

export const ACCENTS: readonly AccentMeta[] = [
    {
        id: "blue",
        label: "经典蓝",
        light: "#1557d0",
        dark: "#5ca3ff",
    },
    {
        id: "teal",
        label: "松石青",
        light: "#007572",
        dark: "#22d1c8",
    },
    {
        id: "violet",
        label: "鸢尾紫",
        light: "#7030c8",
        dark: "#b08ef8",
    },
    {
        id: "rose",
        label: "绯红玫瑰",
        light: "#b5175d",
        dark: "#f772aa",
    },
    {
        id: "orange",
        label: "暖晨橙",
        light: "#bd4704",
        dark: "#fc8838",
    },
    {
        id: "mono",
        label: "黑曜钛",
        light: "#27272a",
        dark: "#e4e4e7",
    },
] as const;

export function normalizeAccent(
    raw: unknown,
    fallback: AccentPreference = DEFAULT_ACCENT,
): AccentPreference {
    if (
        typeof raw === "string" &&
        (ACCENT_PREFERENCES as readonly string[]).includes(raw)
    ) {
        return raw as AccentPreference;
    }
    return fallback;
}
export type SearchShape = "rounded" | "pill";
export type UserRole = "user" | "admin";
export interface UserDto {
    id: string;
    username: string;
    displayName: string;
    role: UserRole;
    email?: string | null;
    avatarUrl?: string | null;
    mustChangePassword?: boolean;
}
export interface AdminUserDto extends UserDto {
    disabled: boolean;
    createdAt: number;
}
/** Every action the server records in the audit log. */
export const AUDIT_ACTIONS = [
    "admin.user.create",
    "admin.user.disable",
    "admin.user.enable",
    "admin.user.reset_password",
    "admin.user.delete",
    "document.lock.setup",
    "document.lock.password_change",
    "document.lock.password_reset",
    "admin.system.settings_update",
    "admin.system.config_export",
    "admin.system.config_import",
    "admin.backup.create",
    "admin.backup.restore",
    "ai.provider.create",
    "ai.provider.update",
    "ai.provider.delete",
    "ai.provider.refresh",
    "ai.model.update",
    "ai.quota.update",
    "ai.web_search.update",
    "ai.web_search.delete",
] as const;
export type AuditAction = typeof AUDIT_ACTIONS[number];
export const AUDIT_CATEGORIES = ["user", "system", "ai"] as const;
export type AuditCategory = typeof AUDIT_CATEGORIES[number];
export const AUDIT_CATEGORY_PREFIXES: Record<AuditCategory, readonly string[]> = {
    user: ["admin.user.", "document.lock."],
    system: ["admin.system.", "admin.backup."],
    ai: ["ai."],
};
export const AUDIT_TARGET_TYPES = [
    "user",
    "user_document_lock",
    "system",
    "ai_provider",
] as const;
export type AuditTargetType = typeof AUDIT_TARGET_TYPES[number];
/** Rows written before an action was renamed keep their stored string. */
export interface AuditLogDto {
    id: string;
    actorUserId: string | null;
    actorUsername?: string | null;
    actorDisplayName?: string | null;
    action: string;
    targetType: string;
    targetId: string | null;
    metadata: Record<string, unknown> | null;
    createdAt: number;
}
/** Dry run of a configuration import: what confirming it would change. */
export interface ConfigImportPreviewDto {
    changedSettingsCount: number;
    createdProvidersCount: number;
    updatedProvidersCount: number;
    /** Same-named user-scoped providers, which an import never touches. */
    skippedProvidersCount: number;
    importedModelsCount: number;
}
export type SearchTarget = "same" | "new";

export type ReasoningEffort =
    | "none"
    | "auto"
    | "minimal"
    | "low"
    | "medium"
    | "high"
    | "xhigh"
    | "max";

export const CANONICAL_REASONING_EFFORTS = [
    "none",
    "auto",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
] as const;

export interface UserGenerationConfig {
    temperature?: number;
    topP?: number;
    maxTokens?: number;
    reasoningEffort?: ReasoningEffort;
}

export interface AskToolsPreference {
    documents?: boolean;
    apps?: boolean;
    webSearch?: boolean;
}

export interface AiGenerationDefaultsDto {
    /** Global fallback generation defaults */
    default?: UserGenerationConfig;
    /** Per-model generation defaults keyed by modelId (e.g. "gpt-4o", "o1", or model DB ID) */
    models?: Record<string, UserGenerationConfig>;
    /** Global app icon generation defaults, custom prompt templates and style presets */
    iconGeneration?: IconGenerationPreferences;
    /** Remembered Ask extended retrieval toggles synced across devices */
    tools?: AskToolsPreference;
}

export interface PreferencesDto {
    defaultEngine: EngineId;
    theme: ThemeId;
    accent: AccentPreference;
    searchShape: SearchShape;
    glassIntensity: GlassIntensity;
    visualStyle: VisualStyle;
    tabIcon: TabIcon;
    backgroundImage: string | null;
    darkWallpaperMode: DarkWallpaperMode;
    darkBackgroundImage: string | null;
    botanicalScene: BotanicalSpecies | null;
    wallpaperPresentations: Record<string, WallpaperPresentation>;
    searchTarget: SearchTarget;
    searchHistoryEnabled?: boolean;
    showAppLabels: boolean;
    showHomeDate: boolean;
    showHomeTime: boolean;
    showHomeContinue: boolean;
    /** 登录用户的跨设备偏好：窄屏默认收起刊头。 */
    homeMastheadCollapsed: boolean;
    aiGenerationDefaults?: AiGenerationDefaultsDto;
    dock: DockPreferences;
}

/**
 * Scalar appearance preferences carried over from an anonymous guest when
 * registering a brand-new account. Excludes wallpaper blobs/URLs and
 * account-only settings.
 */
export interface RegistrationInitialPreferences {
    defaultEngine?: EngineId;
    theme?: ThemeId;
    accent?: AccentPreference;
    searchShape?: SearchShape;
    glassIntensity?: GlassIntensity;
    visualStyle?: VisualStyle;
    tabIcon?: TabIcon;
    darkWallpaperMode?: DarkWallpaperMode;
    botanicalScene?: BotanicalSpecies | null;
    searchTarget?: SearchTarget;
    showHomeDate?: boolean;
    showHomeTime?: boolean;
    homeMastheadCollapsed?: boolean;
}

export interface HomeContinueDto {
    /** 最近编辑的未删除笔记，与笔记列表采用相同的显示标题。 */
    document: { id: string; displayTitle: string; updatedAt: number } | null;
    /** 最近更新的未完成 AI 对话。 */
    conversation: { id: string; title: string; updatedAt: number } | null;
}
export interface AiStreamUsageDto {
    inputTokens: number | null;
    outputTokens: number | null;
}

export interface AiStreamTimingDto {
    durationMs: number;
    firstTokenMs: number | null;
    toolDurationMs: number;
}

export interface AiStreamDonePayload {
    conversationId: string;
    assistantMessageId: string;
    status: "complete";
    providerId: string;
    modelId: string;
    variantGroupId: string | null;
    inputTokens: number | null;
    outputTokens: number | null;
    usage: AiStreamUsageDto;
    timing?: AiStreamTimingDto;
    updatedAt: number;
    activeLeafMessageId: string | null;
    revision?: number;
    branchRevision?: number;
    advanced?: boolean;
}

export * from "./documents.ts";
export interface Envelope<T> {
    code: number;
    status: boolean;
    data?: T;
    message?: string;
}
