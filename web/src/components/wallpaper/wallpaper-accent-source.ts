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
const ACCENT_CACHE_KEY = "searcher:wallpaper-accent-cache-v9";
const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
const ACCENT_CACHE_MAX = 12;
const MEMORY_CACHE_MAX = 24;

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

export interface WallpaperAccentCacheOptions {
    readonly maxEntries?: number;
    readonly sample?: (source: string) => Promise<WallpaperSample | null>;
    readonly derive?: (pixels: WallpaperPixels) => WallpaperAccent;
    readonly readPersisted?: (source: string) => WallpaperAccent | null;
    readonly writePersisted?: (
        source: string,
        accent: WallpaperAccent,
    ) => void;
}

/**
 * Bounded in-memory LRU cache + in-flight Promise deduplication for derived
 * wallpaper accents so simultaneous callers share a single decode/sample and
 * cache hits never re-decode the image.
 */
export class WallpaperAccentCache {
    readonly #maxEntries: number;
    readonly #sample: (source: string) => Promise<WallpaperSample | null>;
    readonly #derive: (pixels: WallpaperPixels) => WallpaperAccent;
    readonly #readPersisted: (source: string) => WallpaperAccent | null;
    readonly #writePersisted: (
        source: string,
        accent: WallpaperAccent,
    ) => void;
    readonly #entries = new Map<string, WallpaperAccent>();
    readonly #inFlight = new Map<string, Promise<WallpaperAccent | null>>();
    #generation = 0;

    constructor(options: WallpaperAccentCacheOptions = {}) {
        const requested = options.maxEntries ?? MEMORY_CACHE_MAX;
        this.#maxEntries = Math.max(1, Math.floor(requested));
        this.#sample = options.sample ?? sampleWallpaper;
        this.#derive = options.derive ?? deriveWallpaperAccent;
        this.#readPersisted = options.readPersisted ??
            readCachedWallpaperAccent;
        this.#writePersisted = options.writePersisted ??
            writeCachedWallpaperAccent;
    }

    get size(): number {
        return this.#entries.size;
    }

    get(source: string): WallpaperAccent | null {
        if (!source) return null;
        const key = hashSourceKey(source);
        if (this.#entries.has(key)) {
            const hit = this.#entries.get(key)!;
            this.#touch(key, hit);
            return hit;
        }
        const persisted = this.#readPersisted(source);
        if (persisted) {
            this.#touch(key, persisted);
            return persisted;
        }
        return null;
    }

    load(source: string): Promise<WallpaperAccent | null> {
        if (!source) return Promise.resolve(null);
        const cached = this.get(source);
        if (cached) return Promise.resolve(cached);

        const key = hashSourceKey(source);
        const existing = this.#inFlight.get(key);
        if (existing) return existing;

        const gen = this.#generation;
        const promise = (async () => {
            try {
                return await this.#sample(source);
            } catch {
                return null;
            }
        })().then((value) => {
            const derived = value ? this.#derive(value.pixels) : null;
            if (derived && this.#generation === gen) {
                this.#touch(key, derived);
                this.#writePersisted(source, derived);
            }
            return derived;
        }).finally(() => {
            if (this.#inFlight.get(key) === promise) {
                this.#inFlight.delete(key);
            }
        });

        this.#inFlight.set(key, promise);
        return promise;
    }

    clear(): void {
        this.#generation += 1;
        this.#entries.clear();
        this.#inFlight.clear();
    }

    #touch(key: string, value: WallpaperAccent): void {
        this.#entries.delete(key);
        this.#entries.set(key, value);
        while (this.#entries.size > this.#maxEntries) {
            const oldest = this.#entries.keys().next().value;
            if (oldest === undefined) break;
            this.#entries.delete(oldest);
        }
    }
}

const defaultAccentCache = new WallpaperAccentCache();

/**
 * Accent derived from the full wallpaper (decoupled from composition focal
 * point). Reads synchronously from the in-memory LRU and localStorage summary
 * cache so page reloads do not flash an unsampled frame, and short-circuits
 * decoding when cached. Simultaneous uncached callers share one in-flight sample.
 */
export function useWallpaperAccent(
    source: string,
): WallpaperAccent | null {
    const cached = useMemo(
        () => (source ? defaultAccentCache.get(source) : null),
        [source],
    );
    const [resolved, setResolved] = useState<
        { source: string; accent: WallpaperAccent | null } | null
    >(null);
    useEffect(() => {
        if (!source || cached) return;
        let alive = true;
        void defaultAccentCache.load(source).then((derived) => {
            if (!alive) return;
            setResolved({ source, accent: derived });
        });
        return () => {
            alive = false;
        };
    }, [source, cached]);
    if (!source) return null;
    if (cached) return cached;
    if (resolved?.source === source) return resolved.accent;
    return null;
}

/** Writes the derived light / dark pairs onto `element`, or clears them for the fallback. */
export function applyWallpaperAccent(
    element: HTMLElement,
    accent: WallpaperAccent | null,
): void {
    applyFirstFrameWallpaperAccent(element, compactWallpaperAccent(accent));
}
