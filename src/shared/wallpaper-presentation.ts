import {
    DEFAULT_WALLPAPER_COMPOSITION,
    parseWallpaperSource,
    type WallpaperComposition,
} from "./wallpaper.ts";

export interface WallpaperPresentation {
    composition: WallpaperComposition;
}

export const DEFAULT_WALLPAPER_PRESENTATION: WallpaperPresentation = Object
    .freeze({
        composition: DEFAULT_WALLPAPER_COMPOSITION,
    });

export const MAX_REMOTE_PRESENTATIONS = 24;
const VALID_DATA_IMAGE_REGEX =
    /^data:image\/(?:png|jpeg|webp|avif);base64,[A-Za-z0-9+/=]+$/;

function isValidDataImageUrl(source: string): boolean {
    return VALID_DATA_IMAGE_REGEX.test(source);
}

function clampCoord(value: unknown, fallback: number): number {
    return typeof value === "number" && Number.isFinite(value)
        ? Math.max(0, Math.min(1, value))
        : fallback;
}

function normalizeComposition(raw: unknown): WallpaperComposition {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return { ...DEFAULT_WALLPAPER_COMPOSITION };
    }
    const r = raw as Record<string, unknown>;
    return {
        focalX: clampCoord(r.focalX, DEFAULT_WALLPAPER_COMPOSITION.focalX),
        focalY: clampCoord(r.focalY, DEFAULT_WALLPAPER_COMPOSITION.focalY),
    };
}

function resolveCanonicalKey(
    raw: string,
    requireProtectedData?: ReadonlySet<string>,
): string | null {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === "__base__") return null;
    if (trimmed.startsWith("data:")) {
        if (!isValidDataImageUrl(trimmed)) return null;
        if (requireProtectedData && !requireProtectedData.has(trimmed)) {
            return null;
        }
        return trimmed;
    }
    const parsed = parseWallpaperSource(trimmed);
    if (!parsed || parsed.value.startsWith("http://")) return null;
    return parsed.value;
}

export function normalizeWallpaperPresentation(
    raw: unknown,
): WallpaperPresentation {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return { ...DEFAULT_WALLPAPER_PRESENTATION };
    }
    const r = raw as Record<string, unknown>;
    return { composition: normalizeComposition(r.composition) };
}

export function migrateLegacyWallpaperPresentation(
    raw: Record<string, unknown>,
): WallpaperPresentation {
    return { composition: normalizeComposition(raw.composition) };
}

export function wallpaperPresentation(
    source: string | null | undefined,
    records: Record<string, WallpaperPresentation> | null | undefined,
): WallpaperPresentation {
    if (!source || typeof source !== "string") {
        return { ...DEFAULT_WALLPAPER_PRESENTATION };
    }
    const key = resolveCanonicalKey(source);
    const found = key ? records?.[key] : undefined;
    return found
        ? normalizeWallpaperPresentation(found)
        : { ...DEFAULT_WALLPAPER_PRESENTATION };
}

export interface NormalizeWallpaperPresentationsOptions {
    currentSource?: string | null;
    additionalSources?: readonly (string | null | undefined)[];
    legacy?: Record<string, unknown>;
    legacyCompositions?: Record<string, WallpaperComposition>;
}

function toProtectedSet(
    sources?: string | null | readonly (string | null | undefined)[],
): Set<string> {
    const list = typeof sources === "string" ? [sources] : (sources ?? []);
    const set = new Set<string>();
    for (const item of list) {
        if (typeof item === "string" && item.length > 0) set.add(item);
    }
    return set;
}

export function normalizeWallpaperPresentations(
    raw: unknown,
    options?: NormalizeWallpaperPresentationsOptions,
): Record<string, WallpaperPresentation> {
    const records: Record<string, WallpaperPresentation> = {};
    const protectedSources = toProtectedSet([
        options?.currentSource,
        ...(options?.additionalSources ?? []),
    ]);

    const hasNewRecords = raw !== null &&
        raw !== undefined &&
        typeof raw === "object" &&
        !Array.isArray(raw);

    if (hasNewRecords) {
        for (
            const [key, value] of Object.entries(raw as Record<string, unknown>)
        ) {
            const canonical = resolveCanonicalKey(key, protectedSources);
            if (canonical) {
                records[canonical] = normalizeWallpaperPresentation(value);
            }
        }
    } else {
        if (options?.legacyCompositions) {
            for (
                const [key, comp] of Object.entries(options.legacyCompositions)
            ) {
                const canonical = resolveCanonicalKey(key, protectedSources);
                if (!canonical) continue;
                records[canonical] = migrateLegacyWallpaperPresentation({
                    ...(options.legacy ?? {}),
                    composition: comp,
                });
            }
        }
        for (const cs of protectedSources) {
            const canonical = resolveCanonicalKey(cs);
            if (canonical && !records[canonical]) {
                records[canonical] = migrateLegacyWallpaperPresentation({
                    ...(options?.legacy ?? {}),
                    composition: options?.legacyCompositions?.[canonical] ??
                        options?.legacyCompositions?.[cs],
                });
            }
        }
    }

    enforcePresentationRetention(records, [...protectedSources]);
    return records;
}

function enforcePresentationRetention(
    records: Record<string, WallpaperPresentation>,
    protectedSources?: string | null | readonly (string | null | undefined)[],
): void {
    const protectedSet = toProtectedSet(protectedSources);
    const remoteKeys: string[] = [];
    for (const key of Object.keys(records)) {
        if (key.startsWith("data:")) {
            if (!protectedSet.has(key) || !isValidDataImageUrl(key)) {
                delete records[key];
            }
            continue;
        }
        if (parseWallpaperSource(key)?.type === "remote") {
            remoteKeys.push(key);
        }
    }

    if (remoteKeys.length > MAX_REMOTE_PRESENTATIONS) {
        const excess = remoteKeys.length - MAX_REMOTE_PRESENTATIONS;
        let removed = 0;
        for (const key of remoteKeys) {
            if (removed >= excess) break;
            if (protectedSet.has(key)) continue;
            delete records[key];
            removed++;
        }
    }
}

export function touchWallpaperPresentation(
    records: Record<string, WallpaperPresentation>,
    source: string,
    presentation?: WallpaperPresentation,
    protectedSources?: readonly (string | null | undefined)[],
): Record<string, WallpaperPresentation> {
    const trimmed = source.trim();
    const canonicalKey = resolveCanonicalKey(trimmed);
    if (!canonicalKey) return records;

    const normalized = normalizeWallpaperPresentation(
        presentation ?? records[canonicalKey] ?? DEFAULT_WALLPAPER_PRESENTATION,
    );

    // Delete then set to move key to end of LRU iteration order
    delete records[canonicalKey];
    delete records[trimmed];
    records[canonicalKey] = normalized;

    enforcePresentationRetention(records, [
        canonicalKey,
        ...(protectedSources ?? []),
    ]);
    return records;
}

export function purgeWallpaperPresentation(
    records: Record<string, WallpaperPresentation>,
    source: string,
): Record<string, WallpaperPresentation> {
    const trimmed = source.trim();
    if (!trimmed) return records;

    delete records[trimmed];
    const parsed = parseWallpaperSource(trimmed);
    if (parsed) delete records[parsed.value];
    return records;
}
