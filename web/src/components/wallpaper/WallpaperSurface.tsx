import {
    type CSSProperties,
    lazy,
    type ReactNode,
    Suspense,
    useEffect,
    useState,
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

const BotanicalSceneCanvas = lazy(() => import("./BotanicalSceneCanvas.tsx"));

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
    testId?: string;
    children?: ReactNode;
}

function extractWallpaperUrl(
    source: string | null | undefined,
): string | null {
    if (!source || typeof source !== "string") return null;
    const trimmed = source.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith("data:")) {
        return /^data:image\/(?:png|jpeg|webp|avif);base64,[A-Za-z0-9+/=]+$/
                .test(trimmed)
            ? trimmed
            : null;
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
    testId,
    children,
}: WallpaperSurfaceProps) {
    const botanicalSpecies = !disableScene && !derived
        ? (normalizeBotanicalSpecies(botanicalScene) ??
            parseBotanicalSceneSource(source))
        : null;
    const wallpaperUrl = extractWallpaperUrl(source);
    const wallpaperCss = wallpaperUrl
        ? `url(${JSON.stringify(wallpaperUrl)})`
        : "none";
    const hasImage = wallpaperCss !== "none" && mode !== "canvas";
    const [displayedCss, setDisplayedCss] = useState<string>(() =>
        hasImage ? wallpaperCss : "none"
    );
    const [previousCss, setPreviousCss] = useState<string>("none");

    useEffect(() => {
        if (!hasImage || !wallpaperUrl) {
            setPreviousCss("none");
            return;
        }
        if (displayedCss === wallpaperCss) return;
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
        if (typeof window === "undefined" || typeof Image === "undefined") {
            commit();
            return;
        }
        const img = new Image();
        img.decoding = "async";
        img.src = wallpaperUrl;
        if (img.complete && img.naturalWidth > 0) {
            if (typeof img.decode === "function") {
                void img.decode().then(commit, commit);
            } else {
                commit();
            }
        } else {
            img.onload = () => {
                if (typeof img.decode === "function") {
                    void img.decode().then(commit, commit);
                } else {
                    commit();
                }
            };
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
        hasImage && displayedCss !== "none",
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
                "wallpaper-surface",
                embedded && "wallpaper-surface--embedded",
                derived && "wallpaper-surface--derived",
                className,
            )}
            data-substrate={substrate}
            data-wallpaper-mode={effectiveMode}
            data-wallpaper-image={hasImage ? "true" : undefined}
            data-wallpaper-scene={botanicalSpecies ?? undefined}
            data-scene-side={botanicalSpecies ? sceneSide : undefined}
            data-testid={testId}
            style={{
                ...style,
                "--wallpaper-image": imagePresence.mounted
                    ? displayedCss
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
                    className="wallpaper-surface__image wallpaper-surface__image--previous"
                    aria-hidden="true"
                />
            )}
            {imagePresence.mounted && (
                <div
                    key={displayedCss}
                    ref={imagePresence.ref}
                    className="wallpaper-surface__image"
                    data-ending-style={imagePresence.ending ? "" : undefined}
                    data-testid={testId ? `${testId}-image` : undefined}
                />
            )}
            {!derived && !embedded && (
                <div className="wallpaper-surface__grain" aria-hidden="true" />
            )}
            {derived && <div className="wallpaper-surface__mask" />}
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
