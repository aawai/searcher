import { type SVGProps, useEffect, useSyncExternalStore } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "../../lib/utils.ts";
import type { RetroPixelExtIconName } from "./retro-pixel-icons-ext.tsx";

export type RetroPixelIconName =
    | "settings"
    | "sparkles"
    | "login"
    | "logout"
    | "user"
    | "shield"
    | "home"
    | "apps"
    | "notes"
    | "trash"
    | "close"
    | "maximize"
    | "minimize"
    | "expand"
    | "shrink"
    | "sliders"
    | "palette"
    | "refresh"
    | "keyboard"
    | "search"
    | "plus"
    | "check"
    | "send"
    | "folder";

export type AnyRetroPixelIconName = RetroPixelIconName | RetroPixelExtIconName;

/**
 * 24 bespoke single-tone 16×16 integer-grid pixel Chrome glyphs rendered with
 * `shape-rendering="crispEdges"` and `fill-rule="evenodd"`.
 * High-frequency workspace extensions (49 glyphs) live in lazy-loaded
 * `retro-pixel-icons-ext.tsx` for 0 extra initial JS bytes outside retro.
 * (The 5 dual-tone celestial theme glyphs live in `ThemeCelestialIcon.tsx`.)
 */
export const RETRO_PIXEL_PATHS: Readonly<Record<RetroPixelIconName, string>> = {
    settings:
        "M6 1h4v2h1v1h1V3h2v2h-1v1h2v4h-2v1h1v2h-2v-1h-1v1h-1v2H6v-2H5v-1H4v1H2v-2h1v-1H1V6h2V5H2V3h2v1h1V3h1zM6 6v4h4V6z",
    sparkles:
        "M7 1h2v3h1v2h3v2h-3v2H9v3H7v-3H6V8H3V6h3V4h1zM12 1h1v1h1v1h-1v1h-1V3h-1V2h1zM2 11h1v1h1v1H3v1H2v-1H1v-1h1z",
    login:
        "M8 2h6v12H8v-2h4V4H8zM5 4h2v1h1v1h1v1h1v2H9v1H8v1H7v1H5v-2h1V9H1V7h5V6H5z",
    logout:
        "M2 2h6v2H4v8h4v2H2zM10 4h2v1h1v1h1v1h1v2h-1v1h-1v1h-1v1h-2v-2h1V9H6V7h5V6h-1z",
    user: "M6 2h4v1h1v4h-1v1H6V7H5V3h1zM4 10h8v1h1v3H3v-3h1z",
    shield:
        "M2 2h12v5h-1v3h-1v2h-2v1H9v1H7v-1H6v-1H4v-2H3V7H2zM4 4v3h1v2h1v1h1v1h2v-1h1V9h1V7h1V4z",
    home:
        "M7 1h2v1h1v1h1v1h1v1h1v1h1v1h1v2h-2v5H9v-4H7v4H3V9H1V7h1V6h1V5h1V4h1V3h1V2h1z",
    apps: "M2 2h5v5H2zM9 2h5v5H9zM2 9h5v5H2zM9 9h5v5H9z",
    notes:
        "M3 1h7v1h1v1h1v1h1v11H3zM5 3v10h6V5H9V3zM6 7h4v1H6zM6 9h4v1H6zM6 11h3v1H6z",
    trash: "M6 1h4v1h4v2H2V2h4zM3 5h10v9h-1v1H4v-1H3zM5 7v6h2V7zM9 7v6h2V7z",
    close:
        "M3 3h2v2h2v2h2V5h2V3h2v2h-2v2H9v2h2v2h2v2h-2v-2H9V9H7v2H5v2H3v-2h2V9h2V7H5V5H3z",
    maximize: "M2 2h12v12H2zM4 5v7h8V5z",
    minimize: "M3 11h10v2H3z",
    expand: "M2 2h5v2H4v3H2zM9 2h5v5h-2V4H9zM2 9h2v3h3v2H2zM12 9h2v5H9v-2h3z",
    shrink: "M5 2h2v5H2V5h3zM9 2h2v3h3v2H9zM2 9h5v5H5v-3H2zM9 9h5v2h-3v3H9z",
    sliders:
        "M2 3h3v2H2zM6 2h2v4H6zM9 3h5v2H9zM2 7h7v2H2zM10 6h2v4h-2zM13 7h1v2h-1zM2 11h2v2H2zM5 10h2v4H5zM8 11h6v2H8z",
    palette:
        "M5 2h6v1h2v2h1v4h-1v1h-3v1h-1v2H6v-1H4v-1H3V9H2V5h1V3h2zM5 5h2v2H5zM9 4h2v2H9zM10 7h2v2h-2zM5 8h2v2H5z",
    refresh:
        "M3 3h7v2H5v3H3zM10 1h2v2h1v2h-1v1h-1v1h-1zM13 13H6v-2h5V8h2zM6 15H4v-2H3v-2h1v-1h1V9h1z",
    keyboard:
        "M1 3h14v10H1zM3 5v6h10V5zM4 6h2v1H4zM7 6h2v1H7zM10 6h2v1h-2zM4 8h8v2H4z",
    search:
        "M4 2h5v1h1v1h1v5h-1v1H9v1H4v-1H3V9H2V4h1V3h1zM4 4v5h5V4zM10 10h2v1h1v1h1v2h-2v-1h-1v-1h-1z",
    plus: "M7 2h2v5h5v2H9v5H7V9H2V7h5z",
    check: "M12 3h2v2h-1v2h-1v2h-1v2h-1v2H6v-2H5V9H3V7h2v1h1v1h2V8h1V6h1V4h2z",
    send: "M7 2h2v1h1v1h1v1h1v1h1v2h-2V7H9v7H7V7H5v1H3V6h1V5h1V4h1V3h1z",
    folder: "M1 3h5v1h1v1h8v8H1zM3 6v5h10V6z",
};

const listeners = new Set<() => void>();
let observer: MutationObserver | null = null;
let observedRoot: Element | null = null;

const extListeners = new Set<() => void>();
let extPathsCache: Readonly<Record<RetroPixelExtIconName, string>> | null = null;
let extLoadPromise: Promise<void> | null = null;

function notifyExtListeners(): void {
    for (const fn of extListeners) fn();
}

function loadExtIcons(): void {
    if (extPathsCache || extLoadPromise) return;
    extLoadPromise = import("./retro-pixel-icons-ext.tsx").then((mod) => {
        extPathsCache = mod.RETRO_PIXEL_EXT_PATHS;
        extLoadPromise = null;
        notifyExtListeners();
    }).catch(() => {
        extLoadPromise = null;
    });
}

function subscribeExtIcons(listener: () => void): () => void {
    extListeners.add(listener);
    return () => {
        extListeners.delete(listener);
    };
}

function getExtIconsSnapshot(): Readonly<
    Record<RetroPixelExtIconName, string>
> | null {
    return extPathsCache;
}

function ensureObserver(): void {
    if (
        typeof document === "undefined" ||
        typeof MutationObserver === "undefined"
    ) {
        return;
    }
    const root = document.documentElement;
    if (observer && observedRoot === root) {
        return;
    }
    observer?.disconnect();
    observer = new MutationObserver(() => {
        for (const fn of listeners) fn();
    });
    observer.observe(root, {
        attributes: true,
        attributeFilter: ["data-visual-style"],
    });
    observedRoot = root;
}

function subscribeRetroStyle(listener: () => void): () => void {
    ensureObserver();
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
            observer?.disconnect();
            observer = null;
            observedRoot = null;
        }
    };
}

function getRetroStyleSnapshot(): boolean {
    return typeof document !== "undefined" &&
        document.documentElement.dataset.visualStyle === "retro";
}

export function useRetroStyle(): boolean {
    return useSyncExternalStore(
        subscribeRetroStyle,
        getRetroStyleSnapshot,
        () => false,
    );
}

function isCoreIcon(
    name: AnyRetroPixelIconName,
): name is RetroPixelIconName {
    return Object.prototype.hasOwnProperty.call(RETRO_PIXEL_PATHS, name);
}

type DataAttributes = {
    [key: `data-${string}`]: string | number | boolean | undefined;
};

function renderPixelSvg(
    path: string,
    size: string | number,
    className?: string,
    ariaHidden: boolean | "true" | "false" = true,
    rest?: DataAttributes & Pick<SVGProps<SVGSVGElement>, "role" | "focusable">,
) {
    return (
        <svg
            {...rest}
            viewBox="0 0 16 16"
            width={size}
            height={size}
            fill="currentColor"
            fillRule="evenodd"
            shapeRendering="crispEdges"
            className={cn("retro-pixel-icon", className)}
            aria-hidden={ariaHidden}
        >
            <path d={path} />
        </svg>
    );
}

export function RetroPixelIcon({
    name,
    size = "1em",
    className,
    "aria-hidden": ariaHidden = true,
    ...rest
}: {
    name: RetroPixelIconName;
    size?: string | number;
    className?: string;
    "aria-hidden"?: boolean | "true" | "false";
} & DataAttributes) {
    return renderPixelSvg(
        RETRO_PIXEL_PATHS[name],
        size,
        className,
        ariaHidden,
        rest,
    );
}

export function ChromeIcon({
    name,
    fallback: Fallback,
    size = "1em",
    className,
    fill,
    strokeWidth,
    "aria-hidden": ariaHidden = true,
    ...rest
}: {
    name: AnyRetroPixelIconName;
    fallback: LucideIcon;
    size?: string | number;
    className?: string;
    fill?: string;
    strokeWidth?: number;
    "aria-hidden"?: boolean | "true" | "false";
} & DataAttributes) {
    const isRetro = useRetroStyle();
    const isCore = isCoreIcon(name);
    const extPaths = useSyncExternalStore(
        subscribeExtIcons,
        getExtIconsSnapshot,
        () => null,
    );

    useEffect(() => {
        if (isRetro && !isCore && !extPaths) {
            loadExtIcons();
        }
    }, [isRetro, isCore, extPaths]);

    if (isRetro) {
        const path = isCore
            ? RETRO_PIXEL_PATHS[name]
            : extPaths?.[name];
        if (path) {
            return renderPixelSvg(path, size, className, ariaHidden, rest);
        }
    }
    return (
        <Fallback
            {...rest}
            size={size}
            className={className}
            {...(fill !== undefined ? { fill } : {})}
            {...(strokeWidth !== undefined ? { strokeWidth } : {})}
            aria-hidden={ariaHidden}
        />
    );
}
