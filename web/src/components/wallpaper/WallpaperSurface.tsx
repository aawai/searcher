import {
    type CSSProperties,
    lazy,
    type ReactNode,
    Suspense,
    useEffect,
    useState,
    useSyncExternalStore,
} from "react";
import { cn } from "../../lib/utils.ts";
import { usePresence } from "../ui/presence.ts";
import {
    type BotanicalSpecies,
    normalizeBotanicalSpecies,
    parseBotanicalSceneSource,
    parseWallpaperSource,
} from "@shared/wallpaper.ts";
import {
    DEFAULT_WALLPAPER_PRESENTATION,
    type WallpaperPresentation,
} from "@shared/wallpaper-presentation.ts";
import type {
    BackdropPolarity,
    MastheadBands,
} from "../../design-system/wallpaper-accent.ts";
import { THEME_SWITCHING_ATTR } from "../../design-system/theme-transition.ts";

function isThemeSwitching(): boolean {
    return typeof document !== "undefined" &&
        document.documentElement.hasAttribute(THEME_SWITCHING_ATTR);
}

const BotanicalSceneCanvas = lazy(() => import("./BotanicalSceneCanvas.tsx"));
const RetroDitherWallpaper = lazy(() => import("./RetroDitherWallpaper.tsx"));
const PebbleGouacheWallpaper = lazy(() =>
    import("./PebbleGouacheWallpaper.tsx")
);

const docVisualListeners = new Set<() => void>();
let docVisualObserver: MutationObserver | null = null;
let docVisualObservedRoot: Element | null = null;
let cachedDocVisualKey = "0|standard";

function readDocVisualKey(): string {
    if (typeof document === "undefined") return "0|standard";
    const ds = document.documentElement.dataset;
    const flags = (ds.contrast === "more" ? 1 : 0) |
        (ds.theme === "dark" ? 2 : 0);
    return `${flags}|${ds.visualStyle ?? "standard"}`;
}

function subscribeDocVisual(listener: () => void): () => void {
    if (
        typeof document !== "undefined" &&
        typeof MutationObserver !== "undefined"
    ) {
        const root = document.documentElement;
        if (!docVisualObserver || docVisualObservedRoot !== root) {
            docVisualObserver?.disconnect();
            cachedDocVisualKey = readDocVisualKey();
            docVisualObserver = new MutationObserver(() => {
                const next = readDocVisualKey();
                if (next !== cachedDocVisualKey) {
                    cachedDocVisualKey = next;
                    for (const fn of docVisualListeners) fn();
                }
            });
            docVisualObserver.observe(root, {
                attributes: true,
                attributeFilter: [
                    "data-contrast",
                    "data-theme",
                    "data-visual-style",
                ],
            });
            docVisualObservedRoot = root;
        }
    }
    docVisualListeners.add(listener);
    return () => {
        docVisualListeners.delete(listener);
        if (docVisualListeners.size === 0) {
            docVisualObserver?.disconnect();
            docVisualObserver = null;
            docVisualObservedRoot = null;
        }
    };
}

function getDocVisualKeySnapshot(): string {
    return readDocVisualKey();
}

function useDocumentVisualState(): {
    highContrast: boolean;
    dark: boolean;
    visualStyle: string;
} {
    const key = useSyncExternalStore(
        subscribeDocVisual,
        getDocVisualKeySnapshot,
        () => "0|standard",
    );
    const [flagsRaw = "0", visualStyle = "standard"] = key.split("|");
    const flags = Number.parseInt(flagsRaw, 10) || 0;
    return {
        highContrast: (flags & 1) !== 0,
        dark: (flags & 2) !== 0,
        visualStyle,
    };
}

export interface WallpaperSurfaceProps {
    source?: string | null;
    botanicalScene?: BotanicalSpecies | null;
    presentation?: WallpaperPresentation | null;
    mode?: "image" | "ambient" | "canvas";
    backdropPolarity?: BackdropPolarity;
    backdropBands?: MastheadBands | null;
    scheme?: "light" | "dark";
    dormant?: boolean;
    className?: string;
    style?: CSSProperties;
    embedded?: boolean;
    derived?: boolean;
    disableScene?: boolean;
    disablePainterly?: boolean;
    testId?: string;
    children?: ReactNode;
}

const MAX_WALLPAPER_URL_CACHE = 16;
const dataUrlValidationCache = new Map<string, boolean>();
const decodedWallpaperUrls = new Set<string>();

function touchBoundedSet(set: Set<string>, value: string): void {
    set.delete(value);
    set.add(value);
    if (set.size > MAX_WALLPAPER_URL_CACHE) {
        const oldest = set.values().next().value;
        if (oldest !== undefined) set.delete(oldest);
    }
}

function isValidDataWallpaperUrl(trimmed: string): boolean {
    const cached = dataUrlValidationCache.get(trimmed);
    if (cached !== undefined) return cached;
    const valid =
        /^data:image\/(?:png|jpeg|webp|avif);base64,[A-Za-z0-9+/=]+$/.test(
            trimmed,
        );
    dataUrlValidationCache.delete(trimmed);
    dataUrlValidationCache.set(trimmed, valid);
    if (dataUrlValidationCache.size > MAX_WALLPAPER_URL_CACHE) {
        const oldest = dataUrlValidationCache.keys().next().value;
        if (oldest !== undefined) dataUrlValidationCache.delete(oldest);
    }
    return valid;
}

function extractWallpaperUrl(
    source: string | null | undefined,
): string | null {
    if (!source || typeof source !== "string") return null;
    const trimmed = source.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith("data:")) {
        return isValidDataWallpaperUrl(trimmed) ? trimmed : null;
    }
    const parsed = parseWallpaperSource(source);
    return parsed ? parsed.value : null;
}

export function formatWallpaperCss(source: string | null | undefined): string {
    const url = extractWallpaperUrl(source);
    return url ? `url(${JSON.stringify(url)})` : "none";
}

export function WallpaperSurface({
    source,
    botanicalScene,
    presentation,
    mode,
    backdropPolarity,
    backdropBands,
    scheme,
    dormant = false,
    className,
    style,
    embedded = false,
    derived = false,
    disableScene = false,
    disablePainterly = false,
    testId,
    children,
}: WallpaperSurfaceProps) {
    const wallpaperUrl = extractWallpaperUrl(source);
    const wallpaperCss = wallpaperUrl
        ? `url(${JSON.stringify(wallpaperUrl)})`
        : "none";
    const hasImage = wallpaperCss !== "none" && mode !== "canvas";
    const botanicalSpecies = !disableScene && !(derived && hasImage)
        ? (normalizeBotanicalSpecies(botanicalScene) ??
            parseBotanicalSceneSource(source))
        : null;
    const [displayedCss, setDisplayedCss] = useState<string>(() =>
        hasImage ? wallpaperCss : "none"
    );
    const [previousCss, setPreviousCss] = useState<string>("none");

    // Fast path: during a theme switch, if the target custom wallpaper was already
    // decoded in this session, swap synchronously during render so it lands inside
    // the ViewTransition snapshot instead of flashing after an async Image.decode().
    // Normal wallpaper picker changes still crossfade over `previousCss`.
    const effectiveDisplayedCss = isThemeSwitching() && hasImage &&
            wallpaperUrl && decodedWallpaperUrls.has(wallpaperUrl)
        ? wallpaperCss
        : displayedCss;

    useEffect(() => {
        if (!hasImage || !wallpaperUrl) {
            setPreviousCss("none");
            return;
        }
        if (displayedCss === wallpaperCss) {
            if (
                decodedWallpaperUrls.has(wallpaperUrl) ||
                typeof window === "undefined" ||
                typeof Image === "undefined"
            ) {
                return;
            }
            let cancelled = false;
            const markDecoded = () => {
                if (!cancelled) {
                    touchBoundedSet(decodedWallpaperUrls, wallpaperUrl);
                }
            };
            const probe = new Image();
            probe.decoding = "async";
            probe.src = wallpaperUrl;
            const decodeProbe = () => {
                if (typeof probe.decode === "function") {
                    void probe.decode().then(markDecoded, () => {});
                } else {
                    markDecoded();
                }
            };
            if (probe.complete && probe.naturalWidth > 0) {
                decodeProbe();
            } else {
                probe.onload = decodeProbe;
            }
            return () => {
                cancelled = true;
                probe.onload = null;
            };
        }
        if (decodedWallpaperUrls.has(wallpaperUrl)) {
            if (isThemeSwitching()) {
                setDisplayedCss(wallpaperCss);
                setPreviousCss("none");
            } else {
                setDisplayedCss((current) => {
                    if (current !== "none" && current !== wallpaperCss) {
                        setPreviousCss(current);
                    }
                    return wallpaperCss;
                });
            }
            return;
        }
        let cancelled = false;
        const commit = () => {
            if (cancelled) return;
            setDisplayedCss((current) => {
                if (current !== "none" && current !== wallpaperCss) {
                    setPreviousCss(current);
                }
                return wallpaperCss;
            });
        };
        const onDecoded = () => {
            if (cancelled) return;
            touchBoundedSet(decodedWallpaperUrls, wallpaperUrl);
            commit();
        };
        if (typeof window === "undefined" || typeof Image === "undefined") {
            commit();
            return;
        }
        const img = new Image();
        img.decoding = "async";
        img.src = wallpaperUrl;
        const decodeAndCommit = () => {
            if (typeof img.decode === "function") {
                void img.decode().then(onDecoded, commit);
            } else {
                onDecoded();
            }
        };
        if (img.complete && img.naturalWidth > 0) {
            decodeAndCommit();
        } else {
            img.onload = decodeAndCommit;
            img.onerror = commit;
        }
        return () => {
            cancelled = true;
            img.onload = null;
            img.onerror = null;
        };
    }, [hasImage, wallpaperUrl, wallpaperCss, displayedCss]);

    useEffect(() => {
        if (previousCss === "none") return;
        const timer = globalThis.setTimeout(() => {
            setPreviousCss("none");
        }, 320);
        return () => globalThis.clearTimeout(timer);
    }, [previousCss, displayedCss]);

    const imagePresence = usePresence<HTMLDivElement>(
        hasImage && effectiveDisplayedCss !== "none",
    );
    useEffect(() => {
        if (!hasImage && !imagePresence.mounted && displayedCss !== "none") {
            setDisplayedCss("none");
        }
    }, [hasImage, imagePresence.mounted, displayedCss]);

    const substrate = hasImage ? "image" : "canvas";
    const effectiveMode = !hasImage
        ? "canvas"
        : mode === "ambient"
        ? "ambient"
        : "image";
    const docVisual = useDocumentVisualState();
    const effectiveScheme: "light" | "dark" = scheme ??
        (docVisual.dark ? "dark" : "light");
    const isRetro = docVisual.visualStyle === "retro";
    const shouldRetroDither = isRetro && effectiveMode === "image" &&
        !derived && !embedded && Boolean(wallpaperUrl) &&
        !docVisual.highContrast;
    const [retroDitherReady, setRetroDitherReady] = useState(false);
    useEffect(() => {
        if (!shouldRetroDither) {
            setRetroDitherReady(false);
        }
    }, [shouldRetroDither]);
    const isPebble = docVisual.visualStyle === "pebble";
    const shouldPebbleGouache = isPebble && effectiveMode === "image" &&
        !derived && !disablePainterly && Boolean(wallpaperUrl) &&
        !docVisual.highContrast;
    const pebbleVariant = effectiveScheme === "dark"
        ? (backdropPolarity === "light" ? "darkHighkey" : "dark")
        : "light";
    const [pebblePaintedReady, setPebblePaintedReady] = useState(false);
    useEffect(() => {
        if (!shouldPebbleGouache) {
            setPebblePaintedReady(false);
        }
    }, [shouldPebbleGouache]);
    const intent = presentation ?? DEFAULT_WALLPAPER_PRESENTATION;
    const focal = substrate === "canvas"
        ? { focalX: 0.5, focalY: 0.5 }
        : intent.composition;
    const sceneSide: "left" | "right" = !embedded && hasImage &&
            focal.focalX < 0.5
        ? "left"
        : "right";
    return (
        <div
            className={cn(
                "wallpaper-surface inset-0 isolate overflow-hidden pointer-events-none",
                embedded
                    ? "wallpaper-surface--embedded absolute"
                    : "fixed",
                derived && "wallpaper-surface--derived",
                className,
            )}
            data-substrate={substrate}
            data-wallpaper-mode={effectiveMode}
            data-wallpaper-image={hasImage ? "true" : undefined}
            data-backdrop-polarity={hasImage && backdropPolarity
                ? backdropPolarity
                : undefined}
            data-retro-dithered={shouldRetroDither && retroDitherReady
                ? "true"
                : undefined}
            data-pebble-painted={shouldPebbleGouache && pebblePaintedReady
                ? "true"
                : undefined}
            data-wallpaper-scene={botanicalSpecies ?? undefined}
            data-scene-side={botanicalSpecies ? sceneSide : undefined}
            data-testid={testId}
            style={{
                ...style,
                "--wallpaper-image": imagePresence.mounted
                    ? effectiveDisplayedCss
                    : "none",
                "--wallpaper-previous-image": previousCss,
                "--wallpaper-position": `${focal.focalX * 100}% ${
                    focal.focalY * 100
                }%`,
            } as CSSProperties}
            aria-hidden={!children}
        >
            {previousCss !== "none" && imagePresence.mounted && (
                <div
                    className="wallpaper-surface__image wallpaper-surface__image--previous absolute inset-0"
                    aria-hidden="true"
                />
            )}
            {imagePresence.mounted && (
                <div
                    key={effectiveDisplayedCss}
                    ref={imagePresence.ref}
                    className="wallpaper-surface__image absolute inset-0"
                    data-ending-style={imagePresence.ending ? "" : undefined}
                    data-testid={testId ? `${testId}-image` : undefined}
                />
            )}
            {shouldRetroDither && wallpaperUrl &&
                typeof window !== "undefined" && (
                <Suspense fallback={null}>
                    <RetroDitherWallpaper
                        url={wallpaperUrl}
                        scheme={effectiveScheme}
                        focalX={focal.focalX}
                        focalY={focal.focalY}
                        onReady={setRetroDitherReady}
                    />
                </Suspense>
            )}
            {shouldPebbleGouache && wallpaperUrl &&
                typeof window !== "undefined" && (
                <Suspense fallback={null}>
                    <PebbleGouacheWallpaper
                        url={wallpaperUrl}
                        variant={pebbleVariant}
                        focalX={focal.focalX}
                        focalY={focal.focalY}
                        maxEdge={embedded ? 480 : 1024}
                        brushRadius={embedded ? 2 : 4}
                        onReady={setPebblePaintedReady}
                    />
                </Suspense>
            )}
            {!derived && !embedded && (
                <div
                    className="wallpaper-surface__grain absolute inset-0 pointer-events-none"
                    aria-hidden="true"
                />
            )}
            {derived && (
                <div className="wallpaper-surface__mask absolute inset-0" />
            )}
            {botanicalSpecies && typeof window !== "undefined" && (
                <Suspense fallback={null}>
                    <BotanicalSceneCanvas
                        species={botanicalSpecies}
                        embedded={embedded}
                        overPhoto={effectiveMode === "image"}
                        backdropPolarity={effectiveMode === "image"
                            ? backdropPolarity
                            : undefined}
                        backdropBands={effectiveMode === "image"
                            ? backdropBands
                            : undefined}
                        scheme={scheme}
                        dormant={dormant}
                        sceneSide={sceneSide}
                        testId={testId}
                    />
                </Suspense>
            )}
            {children}
        </div>
    );
}
