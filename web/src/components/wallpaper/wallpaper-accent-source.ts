import { useEffect, useMemo, useState } from "react";
import {
    applyFirstFrameWallpaperAccent,
    compactWallpaperAccent,
} from "../../app/appearance-first-frame.ts";
import {
    deriveWallpaperAccent,
    type WallpaperAccent,
    type WallpaperPixels,
} from "../../design-system/wallpaper-accent.ts";
import { formatWallpaperCss } from "./WallpaperSurface.tsx";
import { hashFnv1a } from "./solar-terms.ts";

/** Longest side of the downsampled image; enough for hue histogram and texture spread. */
const SAMPLE_SIZE = 128;
const ACCENT_CACHE_KEY = "searcher:wallpaper-accent-cache-v7";
const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
const ACCENT_CACHE_MAX = 12;

export interface WallpaperSample {
    readonly pixels: WallpaperPixels;
}

function hashSourceKey(source: string): string {
    return `${source.length}:${hashFnv1a(source).toString(36)}`;
}

function readAccentCacheMap(): Record<string, WallpaperAccent> {
    try {
        const storage = globalThis.localStorage;
        if (!storage) return {};
        const raw = storage.getItem(ACCENT_CACHE_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? parsed as Record<string, WallpaperAccent>
            : {};
    } catch {
        return {};
    }
}

function isValidBandTone(band: unknown): boolean {
    if (!band || typeof band !== "object") return false;
    const record = band as Record<string, unknown>;
    return typeof record.lightness === "number" &&
        Number.isFinite(record.lightness) &&
        typeof record.spread === "number" && Number.isFinite(record.spread);
}

function readCachedWallpaperAccent(source: string): WallpaperAccent | null {
    if (!source) return null;
    const key = hashSourceKey(source);
    const hit = readAccentCacheMap()[key];
    if (
        !hit || typeof hit !== "object" ||
        typeof hit.darkTone?.lightness !== "number" ||
        typeof hit.darkTone?.ambientPrimary !== "string" ||
        !isValidBandTone(hit.mastheadBands?.left) ||
        !isValidBandTone(hit.mastheadBands?.right) ||
        !isValidBandTone(hit.topBand) ||
        !(hit.topEdgeColor === null ||
            (typeof hit.topEdgeColor === "string" &&
                HEX_COLOR_RE.test(hit.topEdgeColor)))
    ) {
        return null;
    }
    return hit;
}

function writeCachedWallpaperAccent(
    source: string,
    accent: WallpaperAccent,
): void {
    if (!source) return;
    try {
        const storage = globalThis.localStorage;
        if (!storage) return;
        const key = hashSourceKey(source);
        const existing = readAccentCacheMap();
        delete existing[key];
        existing[key] = accent;
        const keys = Object.keys(existing);
        if (keys.length > ACCENT_CACHE_MAX) {
            for (const stale of keys.slice(0, keys.length - ACCENT_CACHE_MAX)) {
                delete existing[stale];
            }
        }
        storage.setItem(ACCENT_CACHE_KEY, JSON.stringify(existing));
    } catch {
        // Ignore quota or disabled localStorage.
    }
}

function context2d(width: number, height: number) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Canvas 2D is unavailable");
    return context;
}

async function sampleImage(url: string): Promise<WallpaperPixels> {
    const image = new Image();
    // Remote images without CORS headers reject here instead of tainting the canvas.
    image.crossOrigin = "anonymous";
    image.src = url;
    await image.decode();
    const scale = SAMPLE_SIZE /
        Math.max(image.naturalWidth, image.naturalHeight, SAMPLE_SIZE);
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = context2d(width, height);
    context.drawImage(image, 0, 0, width, height);
    return {
        width,
        height,
        data: context.getImageData(0, 0, width, height).data,
    };
}

/**
 * Pixels of a wallpaper source as the page renders it; null when there is no
 * wallpaper or the image cannot be read (decode failure, remote without CORS).
 */
export async function sampleWallpaper(
    source: string,
): Promise<WallpaperSample | null> {
    const css = formatWallpaperCss(source);
    if (css === "none") return null;
    try {
        return { pixels: await sampleImage(JSON.parse(css.slice(4, -1))) };
    } catch {
        return null;
    }
}

/**
 * Accent derived from the full wallpaper (decoupled from composition focal
 * point). Reads synchronously from a lightweight local summary cache so
 * page reloads do not flash an unsampled light frame, then verifies in
 * background when needed.
 */
export function useWallpaperAccent(
    source: string,
): WallpaperAccent | null {
    const cached = useMemo(
        () => (source ? readCachedWallpaperAccent(source) : null),
        [source],
    );
    const [resolved, setResolved] = useState<
        { source: string; accent: WallpaperAccent | null } | null
    >(null);
    useEffect(() => {
        if (!source) return;
        let alive = true;
        void sampleWallpaper(source).then((value) => {
            if (!alive) return;
            const derived = value ? deriveWallpaperAccent(value.pixels) : null;
            if (derived) writeCachedWallpaperAccent(source, derived);
            setResolved({ source, accent: derived });
        });
        return () => {
            alive = false;
        };
    }, [source]);
    if (!source) return null;
    if (resolved?.source === source) return resolved.accent;
    return cached;
}

/** Writes the derived light / dark pairs onto `element`, or clears them for the fallback. */
export function applyWallpaperAccent(
    element: HTMLElement,
    accent: WallpaperAccent | null,
): void {
    applyFirstFrameWallpaperAccent(element, compactWallpaperAccent(accent));
}
