import { useEffect, useState } from "react";
import { applyBayer4x4Dither, type RetroDitherScheme } from "./bayer-dither.ts";

const MAX_EDGE = 640;
const MAX_CACHE_ENTRIES = 4;
const ditherCache = new Map<string, string>();

function readCached(key: string): string | null {
    const hit = ditherCache.get(key);
    if (hit === undefined) return null;
    // Refresh LRU order.
    ditherCache.delete(key);
    ditherCache.set(key, hit);
    return hit;
}

function writeCached(key: string, dataUrl: string): void {
    ditherCache.delete(key);
    ditherCache.set(key, dataUrl);
    if (ditherCache.size > MAX_CACHE_ENTRIES) {
        const oldest = ditherCache.keys().next().value;
        if (oldest !== undefined) ditherCache.delete(oldest);
    }
}

export interface RetroDitherWallpaperProps {
    url: string;
    scheme: RetroDitherScheme;
    focalX: number;
    focalY: number;
    onReady: (ready: boolean) => void;
}

/**
 * Lazy-loaded static 4×4 Bayer ordered-dithering renderer for photo wallpapers
 * in `retro` mode. Runs once per (url, scheme) with zero requestAnimationFrame
 * loops and silently falls back on CORS/tainted canvas errors.
 */
export default function RetroDitherWallpaper({
    url,
    scheme,
    focalX,
    focalY,
    onReady,
}: RetroDitherWallpaperProps) {
    const cacheKey = `${url}::${scheme}`;
    const [dataUrl, setDataUrl] = useState<string | null>(() =>
        readCached(cacheKey)
    );

    useEffect(() => {
        const cached = readCached(cacheKey);
        if (cached) {
            setDataUrl(cached);
            onReady(true);
            return;
        }
        setDataUrl(null);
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
                const scale = Math.min(1, MAX_EDGE / Math.max(nw, nh));
                const width = Math.max(1, Math.round(nw * scale));
                const height = Math.max(1, Math.round(nh * scale));
                const canvas = document.createElement("canvas");
                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext("2d", {
                    willReadFrequently: true,
                });
                if (!ctx) {
                    onReady(false);
                    return;
                }
                ctx.drawImage(img, 0, 0, width, height);
                const imageData = ctx.getImageData(0, 0, width, height);
                applyBayer4x4Dither(imageData.data, width, height, scheme);
                ctx.putImageData(imageData, 0, 0);
                const nextUrl = canvas.toDataURL("image/png");
                writeCached(cacheKey, nextUrl);
                setDataUrl(nextUrl);
                onReady(true);
            } catch {
                // Tainted CORS canvas or unavailable 2D context: stay on CSS fallback.
                if (!cancelled) {
                    setDataUrl(null);
                    onReady(false);
                }
            }
        };
        img.onerror = () => {
            if (!cancelled) {
                setDataUrl(null);
                onReady(false);
            }
        };
        img.src = url;
        return () => {
            cancelled = true;
            img.onload = null;
            img.onerror = null;
        };
    }, [url, scheme, cacheKey, onReady]);

    if (!dataUrl) return null;

    return (
        <img
            src={dataUrl}
            alt=""
            aria-hidden="true"
            className="wallpaper-surface__retro-dither absolute inset-0 size-full object-cover pointer-events-none"
            style={{
                objectPosition: `${focalX * 100}% ${focalY * 100}%`,
            }}
        />
    );
}
