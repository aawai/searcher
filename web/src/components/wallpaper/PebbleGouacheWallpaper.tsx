import { useEffect, useState } from "react";
import {
    applyPebbleGouache,
    type PebbleGouacheRadius,
    type PebbleGouacheVariant,
    renderPebbleGouacheWebGL,
} from "./pebble-gouache.ts";

const MAX_CACHE_ENTRIES = 6;
const gouacheCache = new Map<string, string>();

function readCached(key: string): string | null {
    const hit = gouacheCache.get(key);
    if (hit === undefined) return null;
    gouacheCache.delete(key);
    gouacheCache.set(key, hit);
    return hit;
}

function writeCached(key: string, value: string): void {
    const existing = gouacheCache.get(key);
    if (existing && existing !== value && existing.startsWith("blob:")) {
        URL.revokeObjectURL(existing);
    }
    gouacheCache.delete(key);
    gouacheCache.set(key, value);
    if (gouacheCache.size > MAX_CACHE_ENTRIES) {
        const oldestKey = gouacheCache.keys().next().value;
        if (oldestKey !== undefined) {
            const oldestVal = gouacheCache.get(oldestKey);
            if (oldestVal?.startsWith("blob:")) {
                URL.revokeObjectURL(oldestVal);
            }
            gouacheCache.delete(oldestKey);
        }
    }
}

function exportCanvasUrl(canvas: HTMLCanvasElement): Promise<string> {
    if (typeof canvas.toBlob === "function") {
        return new Promise((resolve) => {
            canvas.toBlob(
                (blob) => {
                    if (blob) {
                        resolve(URL.createObjectURL(blob));
                    } else {
                        resolve(canvas.toDataURL("image/png"));
                    }
                },
                "image/webp",
                0.92,
            );
        });
    }
    return Promise.resolve(canvas.toDataURL("image/png"));
}

export interface PebbleGouacheWallpaperProps {
    url: string;
    variant: PebbleGouacheVariant;
    focalX: number;
    focalY: number;
    maxEdge: number;
    brushRadius?: PebbleGouacheRadius;
    onReady: (ready: boolean) => void;
}

/**
 * Lazy-loaded static edge-preserving 8-sector Kuwahara gouache baker for
 * photo wallpapers in `pebble` mode. Prefers single-pass offscreen WebGL1
 * (~3-8ms, context released immediately) with deterministic CPU fallback.
 * Zero requestAnimationFrame loops; silently falls back on CORS errors.
 */
export default function PebbleGouacheWallpaper({
    url,
    variant,
    focalX,
    focalY,
    maxEdge,
    brushRadius = 4,
    onReady,
}: PebbleGouacheWallpaperProps) {
    const cacheKey = `${url}::${variant}::${maxEdge}::${brushRadius}`;
    const [paintedUrl, setPaintedUrl] = useState<string | null>(() =>
        readCached(cacheKey)
    );

    useEffect(() => {
        const cached = readCached(cacheKey);
        if (cached) {
            setPaintedUrl(cached);
            onReady(true);
            return;
        }
        setPaintedUrl(null);
        onReady(false);
        if (typeof window === "undefined" || typeof Image === "undefined") {
            return;
        }
        let cancelled = false;
        const img = new Image();
        if (!url.startsWith("data:") && !url.startsWith("blob:")) {
            img.crossOrigin = "anonymous";
        }
        img.decoding = "async";
        img.onload = () => {
            if (cancelled) return;
            try {
                const nw = img.naturalWidth;
                const nh = img.naturalHeight;
                if (!nw || !nh) {
                    onReady(false);
                    return;
                }
                const scale = Math.min(1, maxEdge / Math.max(nw, nh));
                const width = Math.max(1, Math.round(nw * scale));
                const height = Math.max(1, Math.round(nh * scale));
                const srcCanvas = document.createElement("canvas");
                srcCanvas.width = width;
                srcCanvas.height = height;
                const ctx = srcCanvas.getContext("2d", {
                    willReadFrequently: true,
                });
                if (!ctx) {
                    onReady(false);
                    return;
                }
                ctx.drawImage(img, 0, 0, width, height);

                let outCanvas = renderPebbleGouacheWebGL(
                    srcCanvas,
                    variant,
                    brushRadius,
                );
                if (!outCanvas) {
                    const imageData = ctx.getImageData(0, 0, width, height);
                    applyPebbleGouache(
                        imageData.data,
                        width,
                        height,
                        variant,
                        brushRadius,
                    );
                    ctx.putImageData(imageData, 0, 0);
                    outCanvas = srcCanvas;
                }

                void exportCanvasUrl(outCanvas)
                    .then((nextUrl) => {
                        if (cancelled) {
                            if (nextUrl.startsWith("blob:")) {
                                URL.revokeObjectURL(nextUrl);
                            }
                            return;
                        }
                        writeCached(cacheKey, nextUrl);
                        setPaintedUrl(nextUrl);
                        onReady(true);
                    })
                    .catch(() => {
                        if (!cancelled) {
                            setPaintedUrl(null);
                            onReady(false);
                        }
                    });
            } catch {
                // Tainted CORS canvas or unavailable context: stay on CSS fallback.
                if (!cancelled) {
                    setPaintedUrl(null);
                    onReady(false);
                }
            }
        };
        img.onerror = () => {
            if (!cancelled) {
                setPaintedUrl(null);
                onReady(false);
            }
        };
        img.src = url;
        return () => {
            cancelled = true;
            img.onload = null;
            img.onerror = null;
        };
    }, [url, variant, maxEdge, brushRadius, cacheKey, onReady]);

    if (!paintedUrl) return null;

    return (
        <img
            src={paintedUrl}
            alt=""
            aria-hidden="true"
            className="wallpaper-surface__pebble-gouache absolute inset-0 size-full object-cover pointer-events-none"
            style={{
                objectPosition: `${focalX * 100}% ${focalY * 100}%`,
            }}
        />
    );
}
