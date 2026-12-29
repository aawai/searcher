export interface DevicePreferenceStorage {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
}

export interface DevicePreferences {
    toolbarCollapsed: boolean | null;
    outlineOpen: boolean;
}

export const SIDEBAR_WIDTH = { min: 180, max: 400, default: 240 } as const;
export const OUTLINE_WIDTH = { min: 180, max: 400, default: 260 } as const;

type WidthLimits = { min: number; max: number; default: number };

export function deviceStorage(): Storage | null {
    try {
        return globalThis.localStorage;
    } catch {
        return null;
    }
}

export function effectivePaneWidth(
    savedWidth: number,
    hostWidth: number,
    contentMinWidth: number,
    limits: WidthLimits,
): number {
    if (hostWidth <= 0) return savedWidth;
    return Math.min(
        savedWidth,
        Math.max(limits.min, hostWidth - contentMinWidth),
    );
}

export function maxPaneWidth(
    hostWidth: number,
    contentMinWidth: number,
    limits: WidthLimits,
): number {
    return hostWidth > 0
        ? Math.max(
            limits.min,
            Math.min(limits.max, hostWidth - contentMinWidth),
        )
        : limits.max;
}

const preferenceKey = (userId: string, preference: string): string =>
    `document:device:${encodeURIComponent(userId)}:${preference}`;

function readWidth(
    storage: DevicePreferenceStorage | null,
    userId: string,
    name: string,
    limits: WidthLimits,
): number {
    try {
        const raw = storage?.getItem(preferenceKey(userId, name));
        if (raw == null || raw.trim() === "") return limits.default;
        const value = Number(raw);
        return Number.isFinite(value)
            ? Math.max(limits.min, Math.min(limits.max, value))
            : limits.default;
    } catch {
        return limits.default;
    }
}

function writeWidth(
    storage: DevicePreferenceStorage | null,
    userId: string,
    name: string,
    value: number,
    limits: WidthLimits,
): void {
    if (!Number.isFinite(value)) return;
    try {
        storage?.setItem(
            preferenceKey(userId, name),
            String(Math.max(limits.min, Math.min(limits.max, value))),
        );
    } catch {
        // Preferences remain usable in memory if storage is unavailable.
    }
}

function readBoolean(
    storage: DevicePreferenceStorage | null,
    key: string,
): boolean | null {
    try {
        const value = storage?.getItem(key);
        return value === "true" ? true : value === "false" ? false : null;
    } catch {
        return null;
    }
}

function writeBoolean(
    storage: DevicePreferenceStorage | null,
    key: string,
    value: boolean,
): void {
    try {
        storage?.setItem(key, String(value));
    } catch {
        // Preferences remain usable in memory if storage is unavailable.
    }
}

export const readSidebarWidth = (
    storage: DevicePreferenceStorage | null,
    userId: string,
): number => readWidth(storage, userId, "sidebarWidth", SIDEBAR_WIDTH);

export const writeSidebarWidth = (
    storage: DevicePreferenceStorage | null,
    userId: string,
    value: number,
): void => writeWidth(storage, userId, "sidebarWidth", value, SIDEBAR_WIDTH);

export const readOutlineWidth = (
    storage: DevicePreferenceStorage | null,
    userId: string,
): number => readWidth(storage, userId, "outlineWidth", OUTLINE_WIDTH);

export const writeOutlineWidth = (
    storage: DevicePreferenceStorage | null,
    userId: string,
    value: number,
): void => writeWidth(storage, userId, "outlineWidth", value, OUTLINE_WIDTH);

export type ReadingPreferences = Record<
    "font" | "width",
    "small" | "normal" | "large"
>;

export function readReadingPreferences(
    storage: DevicePreferenceStorage | null,
    userId: string,
): ReadingPreferences {
    const read = (key: keyof ReadingPreferences) => {
        try {
            const value = storage?.getItem(preferenceKey(userId, key));
            return value === "small" || value === "large" ? value : "normal";
        } catch {
            return "normal";
        }
    };
    return { font: read("font"), width: read("width") };
}

export function writeReadingPreferences(
    storage: DevicePreferenceStorage | null,
    userId: string,
    preferences: ReadingPreferences,
) {
    try {
        storage?.setItem(preferenceKey(userId, "font"), preferences.font);
        storage?.setItem(preferenceKey(userId, "width"), preferences.width);
    } catch {
        // A restricted browser can still use these settings in the open editor.
    }
}

export const readDevicePreferences = (
    storage: DevicePreferenceStorage | null,
    userId: string,
): DevicePreferences => ({
    toolbarCollapsed: readBoolean(storage, preferenceKey(userId, "toolbar")),
    outlineOpen: readBoolean(storage, preferenceKey(userId, "outline")) ??
        false,
});

export const writeToolbarCollapsed = (
    storage: DevicePreferenceStorage | null,
    userId: string,
    collapsed: boolean,
): void => writeBoolean(storage, preferenceKey(userId, "toolbar"), collapsed);

export const writeOutlineOpen = (
    storage: DevicePreferenceStorage | null,
    userId: string,
    open: boolean,
): void => writeBoolean(storage, preferenceKey(userId, "outline"), open);

export const readSidebarCollapsed = (
    storage: DevicePreferenceStorage | null,
    userId: string,
): boolean => readBoolean(storage, preferenceKey(userId, "sidebar")) ?? false;

export const writeSidebarCollapsed = (
    storage: DevicePreferenceStorage | null,
    userId: string,
    collapsed: boolean,
): void => writeBoolean(storage, preferenceKey(userId, "sidebar"), collapsed);

export const resolveToolbarCollapsed = (
    preference: boolean | null,
    width: number,
    coarsePointer: boolean,
): boolean => preference ?? (width < 768 || coarsePointer);
