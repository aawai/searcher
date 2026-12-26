import {
    type AccentPreference,
    DEFAULT_ACCENT,
    DEFAULT_GUEST_ACCENT,
    DEFAULT_VISUAL_STYLE,
    isOpaqueVisualStyle,
    normalizeAccent,
    normalizeTabIcon,
    normalizeTheme,
    normalizeVisualStyle,
    type SearchShape,
    type TabIcon,
    type ThemeId,
    type UserDto,
    type VisualStyle,
} from "@shared/contracts.ts";
import { applyResolvedTheme, resolveTheme } from "../design-system/theme.ts";
import type { WallpaperAccent } from "../design-system/wallpaper-accent.ts";
import { syncThemeColor } from "../pwa/theme-color.ts";
import { appearanceStorageKey } from "./appearance-sync.ts";

export {
    DEFAULT_VISUAL_STYLE,
    isOpaqueVisualStyle,
    normalizeVisualStyle,
    type VisualStyle,
};
export type UiGlassIntensity = "clear" | "off";

export function normalizeUiGlassIntensity(raw: unknown): UiGlassIntensity {
    return raw === "off" ? "off" : "clear";
}

/**
 * 首帧壁纸派生色的精简快照（约 220B JSON），供 `<head>` 内联脚本在首次绘制前
 * 直接写入 `--wallpaper-accent*` 与 `--wallpaper-ambient-*`，消除刷新“先蓝后变色”。
 */
export type FirstFrameWallpaperAccent = {
    /** `[accent, hover, active, foreground, masthead]` (light). */
    l: readonly [string, string, string, string, string];
    /** `[accent, hover, active, foreground, masthead]` (dark). */
    d: readonly [string, string, string, string, string];
    /** `[accent, hover, active]` (high-contrast light). */
    hl: readonly [string, string, string];
    /** `[accent, hover, active]` (high-contrast dark). */
    hd: readonly [string, string, string];
    /** `[ambientPrimary, ambientSecondary]` (dark ambient glaze). */
    a?: readonly [string, string];
    /** `[secondary, secondaryInk]` (vivid dual-ink complementary drum for wallpaper accent). */
    vs?: readonly [string, string];
};

/**
 * 为壁纸派生的主墨选择避免撞色的鲜明撞色（vivid）辅墨：
 * 主色落在暖橙/琥珀/暖黄区间（25°–105°）时切至钴蓝，其余使用琥珀黄。
 */
export function vividSecondaryForSeed(seed: {
    readonly hue: number;
    readonly chroma: number;
}): readonly [string, string] {
    const hue = ((seed.hue % 360) + 360) % 360;
    if (seed.chroma > 0 && hue >= 25 && hue <= 105) {
        return ["#2563EB", "#FFFFFF"];
    }
    return ["#F59E0B", "#18181B"];
}

/**
 * 首帧外观：页面绘制前就要呈现在 `<html>` 与标签图标上的外观字段。
 *
 * 完整外观缓存在 IndexedDB（异步，且可含数 MB 的本地壁纸），而登录身份要等
 * `/api/auth/me` 返回才能确定，两者都赶不上首帧。因此每个 owner 另在
 * localStorage 同步保存这几个小字段，并记录最近一次确定的 owner；`<head>`
 * 内联脚本（`first-frame-boot.ts`）与 `AppState` 的初始状态都从这里读取。
 * 快照按 owner 隔离，只是 IndexedDB 缓存与云端偏好的派生副本，不参与同步。
 */
export type FirstFrameAppearance = {
    theme: ThemeId;
    accent: AccentPreference;
    shape: SearchShape;
    glassIntensity: UiGlassIntensity;
    visualStyle: VisualStyle;
    tabIcon: TabIcon;
    wallpaperAccent?: FirstFrameWallpaperAccent;
};

export type FirstFrameUser = Pick<
    UserDto,
    "id" | "username" | "displayName" | "avatarUrl" | "role"
>;

const OWNER_KEY = "first-frame:owner";
const USER_KEY = "first-frame:user";
const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
const WALLPAPER_ACCENT_PREFIX = "--wallpaper-accent";
const WALLPAPER_AMBIENT_PREFIX = "--wallpaper-ambient-";
const WALLPAPER_ACCENT_SLOTS = [
    "",
    "-hover",
    "-active",
    "-foreground",
    "-masthead",
] as const;
const WALLPAPER_HC_SLOTS = ["-hc", "-hc-hover", "-hc-active"] as const;
const WALLPAPER_AMBIENT_SLOTS = ["primary", "secondary"] as const;

function snapshotKey(userId: string | null): string {
    return "first-frame:" + appearanceStorageKey(userId);
}

function hexTuple(value: unknown, length: number): string[] | undefined {
    if (
        !Array.isArray(value) ||
        value.length !== length ||
        !value.every(
            (item) => typeof item === "string" && HEX_COLOR_RE.test(item),
        )
    )
        return undefined;
    return value.slice();
}

export function normalizeFirstFrameWallpaperAccent(
    raw: unknown,
): FirstFrameWallpaperAccent | undefined {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return undefined;
    }
    const r = raw as Record<string, unknown>;
    const l = hexTuple(r.l, 5);
    const d = hexTuple(r.d, 5);
    const hl = hexTuple(r.hl, 3);
    const hd = hexTuple(r.hd, 3);
    if (!l || !d || !hl || !hd) return undefined;
    const result: FirstFrameWallpaperAccent = {
        l: l as unknown as FirstFrameWallpaperAccent["l"],
        d: d as unknown as FirstFrameWallpaperAccent["d"],
        hl: hl as unknown as FirstFrameWallpaperAccent["hl"],
        hd: hd as unknown as FirstFrameWallpaperAccent["hd"],
    };
    const a = hexTuple(r.a, 2);
    if (a) result.a = a as unknown as FirstFrameWallpaperAccent["a"];
    const vs = hexTuple(r.vs, 2);
    if (vs) result.vs = vs as unknown as FirstFrameWallpaperAccent["vs"];
    return result;
}

export function compactWallpaperAccent(
    accent: WallpaperAccent | null,
): FirstFrameWallpaperAccent | null {
    if (!accent) return null;
    return (
        normalizeFirstFrameWallpaperAccent({
            l: [
                accent.light.accent,
                accent.light.hover,
                accent.light.active,
                accent.light.foreground,
                accent.light.masthead,
            ],
            d: [
                accent.dark.accent,
                accent.dark.hover,
                accent.dark.active,
                accent.dark.foreground,
                accent.dark.masthead,
            ],
            hl: [
                accent.highContrast.light.accent,
                accent.highContrast.light.hover,
                accent.highContrast.light.active,
            ],
            hd: [
                accent.highContrast.dark.accent,
                accent.highContrast.dark.hover,
                accent.highContrast.dark.active,
            ],
            a: [
                accent.darkTone.ambientPrimary,
                accent.darkTone.ambientSecondary,
            ],
            vs: vividSecondaryForSeed(accent.seed),
        }) ?? null
    );
}

export function normalizeFirstFrame(
    saved: Record<string, unknown>,
    defaultAccent: AccentPreference = DEFAULT_ACCENT,
): FirstFrameAppearance {
    const result: FirstFrameAppearance = {
        theme: normalizeTheme(saved.theme),
        accent: normalizeAccent(saved.accent, defaultAccent),
        shape: "rounded",
        glassIntensity: normalizeUiGlassIntensity(saved.glassIntensity),
        visualStyle: normalizeVisualStyle(saved.visualStyle),
        tabIcon: normalizeTabIcon(saved.tabIcon),
    };
    const wallpaperAccent = normalizeFirstFrameWallpaperAccent(
        saved.wallpaperAccent,
    );
    if (wallpaperAccent) result.wallpaperAccent = wallpaperAccent;
    return result;
}

/** 隐私模式或禁用存储时访问 `localStorage` 本身会抛错；此时首帧使用默认外观。 */
export function firstFrameStorage(): Storage | null {
    try {
        return globalThis.localStorage ?? null;
    } catch {
        return null;
    }
}

function readJson(storage: Storage | null, key: string): unknown {
    if (!storage) return undefined;
    try {
        const raw = storage.getItem(key);
        return raw === null ? undefined : JSON.parse(raw);
    } catch {
        return undefined;
    }
}

function writeJson(storage: Storage | null, key: string, value: unknown) {
    if (!storage) return;
    try {
        storage.setItem(key, JSON.stringify(value));
    } catch {
        // 配额或禁用：下次载入回落为默认首帧，完整缓存不受影响。
    }
}

/** 指定 owner 的首帧外观；没有或损坏的快照按默认值补齐。 */
export function readFirstFrame(
    storage: Storage | null,
    userId: string | null,
): FirstFrameAppearance {
    const saved = readJson(storage, snapshotKey(userId));
    return normalizeFirstFrame(
        saved && typeof saved === "object" && !Array.isArray(saved)
            ? (saved as Record<string, unknown>)
            : {},
        userId === null ? DEFAULT_GUEST_ACCENT : DEFAULT_ACCENT,
    );
}

/** 只写首帧字段；壁纸等其余外观留在 IndexedDB。未显式传入 `wallpaperAccent` 时保留已有派生色。 */
export function writeFirstFrame(
    storage: Storage | null,
    userId: string | null,
    appearance: Omit<FirstFrameAppearance, "wallpaperAccent"> & {
        wallpaperAccent?: FirstFrameWallpaperAccent | null;
    },
): void {
    const key = snapshotKey(userId);
    const payload: FirstFrameAppearance = {
        theme: appearance.theme,
        accent: appearance.accent,
        shape: "rounded",
        glassIntensity: normalizeUiGlassIntensity(appearance.glassIntensity),
        visualStyle: normalizeVisualStyle(appearance.visualStyle),
        tabIcon: appearance.tabIcon,
    };
    if (appearance.wallpaperAccent === undefined) {
        const existing = readJson(storage, key);
        const preserved =
            existing && typeof existing === "object" && !Array.isArray(existing)
                ? normalizeFirstFrameWallpaperAccent(
                      (existing as Record<string, unknown>).wallpaperAccent,
                  )
                : undefined;
        if (preserved) payload.wallpaperAccent = preserved;
    } else if (appearance.wallpaperAccent !== null) {
        const normalized = normalizeFirstFrameWallpaperAccent(
            appearance.wallpaperAccent,
        );
        if (normalized) payload.wallpaperAccent = normalized;
    }
    writeJson(storage, key, payload);
}

/** 更新指定 owner 首帧快照中的壁纸派生色；传 `null` 清除。 */
export function writeFirstFrameWallpaperAccent(
    storage: Storage | null,
    userId: string | null,
    accent: FirstFrameWallpaperAccent | null,
): void {
    const current = readFirstFrame(storage, userId);
    writeFirstFrame(storage, userId, {
        ...current,
        wallpaperAccent: accent,
    });
}

/** 最近一次由登录、退出或会话检查确定的 owner；未知时为匿名。 */
export function readFirstFrameOwner(storage: Storage | null): string | null {
    const owner = readJson(storage, OWNER_KEY);
    return typeof owner === "string" && owner ? owner : null;
}

export function writeFirstFrameOwner(
    storage: Storage | null,
    userId: string | null,
): void {
    const changed = readFirstFrameOwner(storage) !== userId;
    writeJson(storage, OWNER_KEY, userId);
    if (userId === null || changed) clearFirstFrameUser(storage);
}

function pickFirstFrameUser(raw: unknown): FirstFrameUser | null {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const r = raw as Record<string, unknown>;
    if (
        typeof r.id !== "string" ||
        !r.id ||
        typeof r.username !== "string" ||
        !r.username ||
        typeof r.displayName !== "string" ||
        (r.role !== "user" && r.role !== "admin")
    )
        return null;
    const out: FirstFrameUser = {
        id: r.id,
        username: r.username,
        displayName: r.displayName,
        role: r.role,
    };
    if (r.avatarUrl === null || typeof r.avatarUrl === "string") {
        out.avatarUrl = r.avatarUrl;
    }
    return out;
}

/** 仅读取经过字段白名单校验的非敏感用户展示快照。 */
export function readFirstFrameUser(
    storage: Storage | null,
): FirstFrameUser | null {
    return pickFirstFrameUser(readJson(storage, USER_KEY));
}

export function writeFirstFrameUser(
    storage: Storage | null,
    user: FirstFrameUser,
): void {
    const clean = pickFirstFrameUser(user);
    if (clean) writeJson(storage, USER_KEY, clean);
}

export function clearFirstFrameUser(storage: Storage | null): void {
    try {
        storage?.removeItem(USER_KEY);
    } catch {
        // Ignore disabled/unavailable storage.
    }
}

export function applyTheme(
    root: HTMLElement,
    theme: ThemeId,
    prefersDark: boolean,
    visualStyle?: VisualStyle,
): void {
    const resolved = resolveTheme(theme, prefersDark);
    applyResolvedTheme(root, resolved);
    syncThemeColor(root, resolved, visualStyle ? { visualStyle } : undefined);
}

export function applyStyleAttributes(
    root: HTMLElement,
    appearance: Pick<
        FirstFrameAppearance,
        "accent" | "shape" | "glassIntensity" | "visualStyle"
    >,
): void {
    root.dataset.accent = appearance.accent;
    root.dataset.shape = "rounded";
    root.dataset.glass = normalizeUiGlassIntensity(appearance.glassIntensity);
    const style = normalizeVisualStyle(appearance.visualStyle);
    if (style !== "standard") {
        root.dataset.visualStyle = style;
    } else {
        delete root.dataset.visualStyle;
    }
    if (isOpaqueVisualStyle(style)) {
        root.dataset.visualOpaque = "true";
    } else {
        delete root.dataset.visualOpaque;
    }
}

export function applyFirstFrameWallpaperAccent(
    root: HTMLElement,
    accent: FirstFrameWallpaperAccent | null | undefined,
): void {
    const s = root.style;
    const set = (name: string, value: string | undefined) =>
        value ? s.setProperty(name, value) : s.removeProperty(name);
    for (let i = 0; i < WALLPAPER_ACCENT_SLOTS.length; i++) {
        const prop = WALLPAPER_ACCENT_PREFIX + WALLPAPER_ACCENT_SLOTS[i];
        const l = accent?.l[i];
        const d = accent?.d[i];
        set(prop, l && d ? `light-dark(${l}, ${d})` : undefined);
        set(prop + "-light", l);
        set(prop + "-dark", d);
    }
    for (let i = 0; i < WALLPAPER_HC_SLOTS.length; i++) {
        const prop = WALLPAPER_ACCENT_PREFIX + WALLPAPER_HC_SLOTS[i];
        const l = accent?.hl[i];
        const d = accent?.hd[i];
        set(prop, l && d ? `light-dark(${l}, ${d})` : undefined);
    }
    for (let i = 0; i < WALLPAPER_AMBIENT_SLOTS.length; i++) {
        set(
            WALLPAPER_AMBIENT_PREFIX + WALLPAPER_AMBIENT_SLOTS[i],
            accent?.a?.[i],
        );
    }
    set("--wallpaper-vivid-secondary", accent?.vs?.[0]);
    set("--wallpaper-vivid-secondary-ink", accent?.vs?.[1]);
}

export function applyTabIcon(doc: Document, tabIcon: TabIcon): void {
    const link = doc.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (link) link.href = `/icons/favicon-${tabIcon}.svg`;
}

export interface CoreFontPreloads {
    inter?: string;
    spaceGrotesk?: string;
    nunito?: string;
    pixel?: string;
    noto400?: string;
    noto600?: string;
    noto600CjkUi?: string;
    retroFontsCss?: string;
}

/**
 * Resolves the minimal core `.woff2` files to preload before CSS arrives,
 * scoped to the stored visual style and initial route so inactive themes
 * download zero extra font bytes.
 */
export function resolveCoreFontPreloads(
    appearance: Pick<FirstFrameAppearance, "visualStyle">,
    resolved: Pick<ReturnType<typeof resolveTheme>, "highContrast">,
    pathname: string,
    preloads: CoreFontPreloads,
): string[] {
    const style = normalizeVisualStyle(appearance.visualStyle);
    const candidates: Array<string | undefined> = [];
    if (style === "retro") {
        candidates.push(preloads.pixel);
    } else if (style === "vivid") {
        candidates.push(preloads.inter, preloads.spaceGrotesk);
    } else if (style === "pebble") {
        candidates.push(preloads.inter);
        if (!resolved.highContrast) {
            candidates.push(preloads.nunito);
        }
    } else {
        candidates.push(preloads.inter);
        if (pathname === "/") {
            candidates.push(preloads.noto400, preloads.noto600CjkUi);
        } else if (pathname === "/login" || pathname === "/register") {
            candidates.push(preloads.noto600);
        }
    }
    const seen = new Set<string>();
    const out: string[] = [];
    for (const url of candidates) {
        if (url && !seen.has(url)) {
            seen.add(url);
            out.push(url);
        }
    }
    return out;
}

export function injectCoreFontPreloads(
    doc: Document,
    urls: readonly string[],
): void {
    const head = doc.head;
    if (!head) return;
    for (const href of urls) {
        if (
            head.querySelector(`link[rel="preload"][as="font"][href="${href}"]`)
        ) {
            continue;
        }
        const link = doc.createElement("link");
        link.rel = "preload";
        link.as = "font";
        link.type = "font/woff2";
        link.crossOrigin = "";
        link.href = href;
        head.appendChild(link);
    }
}

export function injectRetroFontsStylesheet(doc: Document, href: string): void {
    const head = doc.head;
    if (!head) return;
    if (
        head.querySelector(
            `link[rel="stylesheet"][href="${href}"], link[data-retro-fonts="true"]`,
        )
    ) {
        return;
    }
    const link = doc.createElement("link");
    link.rel = "stylesheet";
    link.crossOrigin = "";
    link.dataset.retroFonts = "true";
    link.href = href;
    head.appendChild(link);
}

/** 首次绘制前按最近 owner 的快照呈现外观。 */
export function applyStoredFirstFrame(
    doc: Document,
    preloads?: CoreFontPreloads,
): void {
    const storage = firstFrameStorage();
    const appearance = readFirstFrame(storage, readFirstFrameOwner(storage));
    const root = doc.documentElement;
    applyStyleAttributes(root, appearance);
    const resolved = resolveTheme(
        appearance.theme,
        matchMedia("(prefers-color-scheme: dark)").matches,
    );
    applyResolvedTheme(root, resolved);
    syncThemeColor(root, resolved, { visualStyle: appearance.visualStyle });
    if (appearance.wallpaperAccent) {
        applyFirstFrameWallpaperAccent(root, appearance.wallpaperAccent);
    }
    applyTabIcon(doc, appearance.tabIcon);
    if (preloads) {
        const pathname =
            doc.location?.pathname ?? globalThis.location?.pathname ?? "/";
        injectCoreFontPreloads(
            doc,
            resolveCoreFontPreloads(appearance, resolved, pathname, preloads),
        );
        if (
            normalizeVisualStyle(appearance.visualStyle) === "retro" &&
            preloads.retroFontsCss
        ) {
            injectRetroFontsStylesheet(doc, preloads.retroFontsCss);
        }
    }
}
