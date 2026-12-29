import { useEffect, useRef } from "react";
import type { BotanicalSpecies } from "@shared/wallpaper.ts";
import { useCalmClock } from "../../features/home-calm/useHomeCalm.ts";
import type {
    BackdropPolarity,
    MastheadBands,
} from "../../design-system/wallpaper-accent.ts";
import {
    THEME_SYNC_EVENT,
    THEME_TRANSITION_END_EVENT,
} from "../../design-system/theme-transition.ts";
import {
    type BotanicalDockInsets,
    type BotanicalPalette,
    type BotanicalPointerState,
    type BotanicalRenderCache,
    type BotanicalScene,
    type BotanicalSpeciesModule,
    type BotanicalTexturePack,
    buildBotanicalPalette,
    type ConcreteBotanicalSpecies,
    createBotanicalCachePool,
    createBotanicalRuntimeState,
    formatLocalDateKey,
    generateBotanicalScene,
    getLoadedBotanicalTextures,
    isBotanicalAmbientEnabled,
    isBotanicalSceneActive,
    isCompactBotanicalViewport,
    loadBotanicalSpecies,
    loadBotanicalTextures,
    nextBotanicalWakeDelayMs,
    renderBotanicalFrame,
    resolveBotanicalBackdropAdaptation,
    resolveBotanicalCanvasDpr,
    resolveBotanicalSpecies,
    resolveBotanicalViewport,
    resolveDiurnalWindScale,
    triggerBotanicalResonance,
    triggerBotanicalTap,
} from "./botanical/index.ts";
import {
    BOTANICAL_RESONANCE_EVENT,
    type BotanicalResonanceDetail,
    type BotanicalResonanceKind,
} from "./botanical-resonance.ts";

export interface BotanicalSceneCanvasProps {
    species: BotanicalSpecies;
    embedded?: boolean;
    overPhoto?: boolean;
    backdropPolarity?: BackdropPolarity;
    backdropBands?: MastheadBands | null;
    scheme?: "light" | "dark";
    dormant?: boolean;
    sceneSide?: "left" | "right";
    testId?: string;
}

export function resolveEffectiveSceneSide(
    embedded: boolean,
    propSide: "left" | "right",
    mastheadSide?: string,
): "left" | "right" {
    if (embedded) return propSide;
    if (mastheadSide === "left") return "right";
    if (mastheadSide === "right") return "left";
    return propSide;
}

const PLAYED_STORAGE_KEY = "searcher:botanical-played";
const GROWTH_DURATION_SEC = 2.55;
const AMBIENT_FRAME_INTERVAL_MS = 42;
const DORMANT_SETTLE_DELAY_MS = 260;
const DORMANT_WAKE_DELAY_MS = 240;
const THEME_TRANSITION_GUARD_MS = 750;
const TOUCH_TAP_COOLDOWN_MS = 900;
const TOUCH_TAP_MAX_MS = 260;
const TOUCH_TAP_MAX_DIST_PX = 10;
const COARSE_HEIGHT_JITTER_PX = 160;
const INTERACTIVE_SELECTOR =
    'button, a, input, textarea, select, label, [role="button"], [role="option"], [role="menuitem"], [contenteditable="true"], .search-form-wrap, .home-masthead__sheet, .home-masthead__stamp, .dock-container, .dialog-panel';

function readPlayedKey(): string {
    try {
        return sessionStorage.getItem(PLAYED_STORAGE_KEY) ?? "";
    } catch {
        return "";
    }
}

function writePlayedKey(key: string): void {
    try {
        sessionStorage.setItem(PLAYED_STORAGE_KEY, key);
    } catch {
        // Ignore storage errors in restricted environments.
    }
}

function readDockInsets(
    embedded: boolean,
    surface?: HTMLElement | null,
): BotanicalDockInsets | undefined {
    if (embedded) return undefined;
    const style = getComputedStyle(document.documentElement);
    const num = (prop: string) =>
        Number.parseFloat(style.getPropertyValue(prop)) || 0;
    const safeBottom = surface
        ? Number.parseFloat(
            getComputedStyle(surface).getPropertyValue(
                "--wallpaper-safe-bottom",
            ),
        ) || 0
        : 0;
    return {
        top: num("--dock-inset-top"),
        right: num("--dock-inset-right"),
        bottom: Math.max(num("--dock-inset-bottom"), safeBottom),
        left: num("--dock-inset-left"),
    };
}

function isInteractiveElement(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false;
    return Boolean(target.closest(INTERACTIVE_SELECTOR));
}

function insetsChanged(
    a: BotanicalDockInsets | undefined,
    b: BotanicalDockInsets | undefined,
): boolean {
    return a?.top !== b?.top || a?.right !== b?.right ||
        a?.bottom !== b?.bottom || a?.left !== b?.left;
}

function isEditableElement(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || target.isContentEditable;
}

function hourBucket(localHour: number): "dawn" | "dusk" | "base" {
    const h = ((Math.floor(localHour) % 24) + 24) % 24;
    if (h >= 5 && h <= 8) return "dawn";
    if (h >= 17 && h <= 19) return "dusk";
    return "base";
}

interface PaletteDescriptor {
    readonly key: string;
    readonly hidden: boolean;
    readonly inkPolarity: BackdropPolarity;
    readonly build: () => BotanicalPalette;
}

function readPaletteDescriptor(
    canvas: HTMLCanvasElement,
    overPhoto: boolean,
    sceneSide: "left" | "right",
    species: ConcreteBotanicalSpecies,
    localHour: number,
    options?: {
        backdropPolarity?: BackdropPolarity;
        backdropBands?: MastheadBands | null;
        scheme?: "light" | "dark";
        compact?: boolean;
    },
): PaletteDescriptor {
    const root = document.documentElement;
    const forcedColors =
        globalThis.matchMedia("(forced-colors: active)").matches;
    const reducedTransparency =
        globalThis.matchMedia("(prefers-reduced-transparency: reduce)").matches;
    const highContrast = root.dataset.contrast === "more";
    const solidSurface = root.dataset.glass === "off" || reducedTransparency ||
        highContrast;
    const scheme: "light" | "dark" = options?.scheme ??
        (root.dataset.theme === "dark" ? "dark" : "light");
    const adaptation = resolveBotanicalBackdropAdaptation({
        overPhoto,
        scheme,
        sceneSide,
        backdropBands: options?.backdropBands,
        fallbackPolarity: options?.backdropPolarity,
        solidSurface,
        compact: options?.compact,
    });
    const inkPolarity: BackdropPolarity = adaptation.isDark ? "dark" : "light";
    if (overPhoto) {
        if (canvas.dataset.inkPolarity !== inkPolarity) {
            canvas.dataset.inkPolarity = inkPolarity;
        }
    } else if (canvas.dataset.inkPolarity !== undefined) {
        delete canvas.dataset.inkPolarity;
    }
    const computedRoot = getComputedStyle(root);
    const accent = overPhoto
        ? (getComputedStyle(canvas).color ||
            computedRoot.getPropertyValue("--accent"))
        : computedRoot.getPropertyValue("--accent");
    const foreground = computedRoot.getPropertyValue("--foreground");
    const compact = Boolean(options?.compact);
    const hidden = forcedColors || highContrast;
    const key = [
        adaptation.isDark ? "dark" : "light",
        overPhoto ? "photo" : "canvas",
        adaptation.photoStyle,
        adaptation.photoSpread.toFixed(3),
        adaptation.solidSurface ? "solid" : "glass",
        compact ? "compact" : "full",
        hidden ? "hidden" : "visible",
        inkPolarity,
        accent.trim(),
        foreground.trim(),
        hourBucket(localHour),
    ].join("|");
    return {
        key,
        hidden,
        inkPolarity,
        build: () =>
            buildBotanicalPalette(
                adaptation.isDark,
                accent,
                foreground,
                overPhoto,
                localHour,
                species,
                {
                    photoSpread: adaptation.photoSpread,
                    solidSurface: adaptation.solidSurface,
                    compact,
                },
            ),
    };
}

export default function BotanicalSceneCanvas({
    species,
    embedded = false,
    overPhoto = false,
    backdropPolarity,
    backdropBands,
    scheme,
    dormant = false,
    sceneSide = "right",
    testId,
}: BotanicalSceneCanvasProps) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const dateKey = formatLocalDateKey(useCalmClock("day"));
    const propsRef = useRef({
        overPhoto,
        backdropPolarity,
        backdropBands,
        scheme,
        dormant,
        sceneSide,
    });
    propsRef.current = {
        overPhoto,
        backdropPolarity,
        backdropBands,
        scheme,
        dormant,
        sceneSide,
    };
    const prevDormantRef = useRef(dormant);
    const refreshThemeRef = useRef<((checkInsets?: boolean) => void) | null>(
        null,
    );
    const onDormantChangeRef = useRef<((isDormant: boolean) => void) | null>(
        null,
    );

    useEffect(() => {
        refreshThemeRef.current?.(false);
    }, [overPhoto, backdropPolarity, backdropBands, scheme, sceneSide]);

    useEffect(() => {
        if (prevDormantRef.current !== dormant) {
            prevDormantRef.current = dormant;
            onDormantChangeRef.current?.(dormant);
        }
    }, [dormant]);

    useEffect(() => {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext("2d");
        if (!canvas || !ctx) return;

        const reducedMotionQuery = globalThis.matchMedia(
            "(prefers-reduced-motion: reduce)",
        );
        const forcedColorsQuery = globalThis.matchMedia(
            "(forced-colors: active)",
        );
        const reducedTransparencyQuery = globalThis.matchMedia(
            "(prefers-reduced-transparency: reduce)",
        );

        const localHour = new Date().getHours();
        const diurnalWind = resolveDiurnalWindScale(localHour);
        const concreteSpecies = resolveBotanicalSpecies(species, dateKey);

        const syncEffectiveSide = (): "left" | "right" => {
            const side = resolveEffectiveSceneSide(
                embedded,
                propsRef.current.sceneSide,
                document.documentElement.dataset.mastheadSide,
            );
            canvas.dataset.sceneSide = side;
            if (!embedded && canvas.parentElement) {
                canvas.parentElement.dataset.sceneSide = side;
            }
            return side;
        };

        const loadPalette = (
            side: "left" | "right",
            hour: number,
            w = width || globalThis.innerWidth,
            h = height || globalThis.innerHeight,
        ): PaletteDescriptor => {
            const cur = propsRef.current;
            return readPaletteDescriptor(
                canvas,
                cur.overPhoto,
                side,
                concreteSpecies,
                hour,
                {
                    backdropPolarity: cur.backdropPolarity,
                    backdropBands: cur.backdropBands,
                    scheme: cur.scheme,
                    compact: isCompactBotanicalViewport(w, h, embedded),
                },
            );
        };

        let cancelled = false;
        let speciesModule: BotanicalSpeciesModule | null = null;
        let width = 0;
        let height = 0;
        let dpr = resolveBotanicalCanvasDpr(
            globalThis.innerWidth || 0,
            globalThis.innerHeight || 0,
            globalThis.devicePixelRatio || 1,
            embedded,
        );
        let viewport = resolveBotanicalViewport(0, 0, embedded);
        let scene: BotanicalScene | null = null;
        let effectiveSide = syncEffectiveSide();
        let textures: BotanicalTexturePack | null = getLoadedBotanicalTextures();
        const cachePool = createBotanicalCachePool<BotanicalPalette>();
        let geometrySeq = 0;
        let geometryKey = "";
        let activePaletteKey = "";
        let renderedPaletteKey = "";
        let activeCache: BotanicalRenderCache | null = null;
        let paletteHidden = false;
        let activePalette: BotanicalPalette | null = null;
        let themeTransitionActive = false;
        let pendingThemeRipple = false;
        let transitionGuardTimerId: ReturnType<typeof setTimeout> | null = null;
        let dormantTimerId: ReturnType<typeof setTimeout> | null = null;
        let themeEndRafId: number | null = null;

        const clearThemeEndRaf = () => {
            if (themeEndRafId !== null) {
                cancelAnimationFrame(themeEndRafId);
                themeEndRafId = null;
            }
        };

        const clearDormantTimer = () => {
            if (dormantTimerId !== null) {
                globalThis.clearTimeout(dormantTimerId);
                dormantTimerId = null;
            }
        };

        const clearTransitionGuard = () => {
            if (transitionGuardTimerId !== null) {
                globalThis.clearTimeout(transitionGuardTimerId);
                transitionGuardTimerId = null;
            }
            clearThemeEndRaf();
        };

        const syncPaletteSlot = (
            side: "left" | "right",
            hour: number,
            w = width || globalThis.innerWidth,
            h = height || globalThis.innerHeight,
        ): { changed: boolean; hidden: boolean } => {
            const desc = loadPalette(side, hour, w, h);
            if (
                desc.key === activePaletteKey &&
                activePalette !== null &&
                activeCache !== null
            ) {
                return { changed: false, hidden: desc.hidden };
            }
            activePaletteKey = desc.key;
            paletteHidden = desc.hidden;
            const slot = cachePool.acquire(desc.key, geometryKey, desc.build);
            activePalette = slot.palette;
            activeCache = slot.cache;
            return { changed: true, hidden: desc.hidden };
        };

        // Prime initial palette metadata for early calls before scene geometry exists.
        {
            const initDesc = loadPalette(effectiveSide, localHour);
            activePaletteKey = initDesc.key;
            paletteHidden = initDesc.hidden;
            activePalette = initDesc.build();
        }
        let reducedMotion = reducedMotionQuery.matches;
        let pageHidden = document.hidden;
        let searchFocused = !embedded &&
            isEditableElement(document.activeElement);
        let windCalm = searchFocused ? 0.14 : 1.0;
        let frameSeq = 0;
        let prevFrameSec = 0;
        let rafId: number | null = null;
        let wakeTimerId: ReturnType<typeof setTimeout> | null = null;
        let focusRebuildTimerId: ReturnType<typeof setTimeout> | null = null;
        let dockInsets = readDockInsets(embedded, canvas.parentElement);
        let lastTouchTapMs = -TOUCH_TAP_COOLDOWN_MS;
        let activeTouch: {
            id: number;
            startX: number;
            startY: number;
            startMs: number;
            isScroll: boolean;
        } | null = null;

        const playSignature = `${dateKey}:${species}`;
        const shouldAnimateGrowth = !embedded && !reducedMotion &&
            readPlayedKey() !== playSignature;
        const startSec = performance.now() / 1000;
        let growthStartSec = startSec - GROWTH_DURATION_SEC - 1;
        let lastDriftSpawn = growthStartSec + GROWTH_DURATION_SEC + 1.4;

        const drifters: Parameters<typeof renderBotanicalFrame>[0]["drifters"] =
            [];
        const runtime = createBotanicalRuntimeState();
        const pointer: BotanicalPointerState = {
            x: -9999,
            y: -9999,
            vx: 0,
            vy: 0,
            lastT: 0,
            lastRustleSpawn: 0,
        };

        const canAnimate = () =>
            !embedded && !reducedMotion && !pageHidden &&
            !paletteHidden && !propsRef.current.dormant &&
            !themeTransitionActive;

        const fireResonance = (kind: BotanicalResonanceKind) => {
            triggerBotanicalResonance(
                runtime,
                kind,
                performance.now() / 1000,
                scene,
                drifters,
                windCalm,
                frameSeq,
                { isDark: activePalette?.isDark ?? false },
            );
        };

        const cancelLoop = () => {
            if (rafId !== null) {
                cancelAnimationFrame(rafId);
                rafId = null;
            }
            if (wakeTimerId !== null) {
                globalThis.clearTimeout(wakeTimerId);
                wakeTimerId = null;
            }
        };

        const renderFrame = (nowMs: number) => {
            rafId = null;
            if (!scene || !activePalette || width <= 0 || height <= 0) return;
            if (paletteHidden) {
                ctx.clearRect(0, 0, viewport.sceneWidth, viewport.sceneHeight);
                renderedPaletteKey = activePaletteKey;
                canvas.dataset.motionState = "static";
                return;
            }

            frameSeq++;
            const timeSec = nowMs / 1000;
            const dt = prevFrameSec > 0
                ? Math.min(timeSec - prevFrameSec, 0.065)
                : 0.016;
            prevFrameSec = timeSec;

            const targetCalm = (searchFocused ? 0.14 : 1.0) * diurnalWind;
            windCalm += (targetCalm - windCalm) * Math.min(1, dt * 4.5);

            const staticMode = embedded || reducedMotion;
            const rawProgress = staticMode || propsRef.current.dormant
                ? 1
                : Math.max(
                    0,
                    Math.min(
                        1,
                        (timeSec - growthStartSec) / GROWTH_DURATION_SEC,
                    ),
                );

            lastDriftSpawn = renderBotanicalFrame({
                ctx,
                scene,
                width: viewport.sceneWidth,
                height: viewport.sceneHeight,
                timeSec,
                dt,
                rawProgress,
                reducedMotion: staticMode,
                windCalm,
                searchFocused,
                embedded,
                palette: activePalette,
                pointer,
                drifters,
                lastDriftSpawn,
                frameSeq,
                runtime,
                sceneSide: effectiveSide,
                cache: embedded ? undefined : (activeCache ?? undefined),
                textures: embedded ? null : textures,
                dpr: dpr * viewport.renderScale,
            });
            renderedPaletteKey = activePaletteKey;

            if (staticMode || pageHidden) {
                canvas.dataset.motionState = "static";
                return;
            }
            if (propsRef.current.dormant || themeTransitionActive) {
                canvas.dataset.motionState = "idle";
                prevFrameSec = 0;
                return;
            }

            const active = isBotanicalSceneActive({
                runtime,
                rawProgress,
                timeSec,
                scene,
                drifters,
                reducedMotion: staticMode,
                embedded,
            });
            const ambientEnabled = isBotanicalAmbientEnabled({
                rawProgress,
                reducedMotion: staticMode,
                embedded,
                dormant: propsRef.current.dormant,
                searchFocused,
                pageHidden,
            });
            const drainingAmbient = !staticMode && !embedded && !pageHidden &&
                !propsRef.current.dormant && searchFocused &&
                (drifters.length > 0 || runtime.lightMotes.length > 0);
            if (active) {
                canvas.dataset.motionState = "active";
                rafId = requestAnimationFrame(renderFrame);
            } else if (ambientEnabled || drainingAmbient) {
                canvas.dataset.motionState = "ambient";
                if (wakeTimerId !== null) globalThis.clearTimeout(wakeTimerId);
                wakeTimerId = globalThis.setTimeout(() => {
                    wakeTimerId = null;
                    if (canAnimate()) {
                        rafId = requestAnimationFrame(renderFrame);
                    }
                }, AMBIENT_FRAME_INTERVAL_MS);
            } else {
                canvas.dataset.motionState = "idle";
                prevFrameSec = 0;
                const delayMs = nextBotanicalWakeDelayMs(
                    runtime,
                    timeSec,
                    scene,
                );
                if (wakeTimerId !== null) globalThis.clearTimeout(wakeTimerId);
                wakeTimerId = globalThis.setTimeout(() => {
                    wakeTimerId = null;
                    if (canAnimate()) scheduleRender();
                }, delayMs);
            }
        };

        const scheduleRender = () => {
            cancelLoop();
            prevFrameSec = 0;
            rafId = requestAnimationFrame(renderFrame);
        };

        const measureAndRebuild = () => {
            if (!speciesModule) return;
            const host = canvas.parentElement;
            const nextW = Math.round(
                embedded && host ? host.clientWidth : globalThis.innerWidth,
            );
            const nextH = Math.round(
                embedded && host ? host.clientHeight : globalThis.innerHeight,
            );
            if (nextW <= 0 || nextH <= 0) return;
            if (!embedded && scene && nextW === width) {
                if (searchFocused) return;
                const isCoarse = globalThis.matchMedia("(pointer: coarse)")
                    .matches;
                if (
                    isCoarse &&
                    Math.abs(nextH - height) < COARSE_HEIGHT_JITTER_PX
                ) {
                    return;
                }
            }
            const nextDpr = resolveBotanicalCanvasDpr(
                nextW,
                nextH,
                globalThis.devicePixelRatio || 1,
                embedded,
            );
            const nextInsets = readDockInsets(embedded, canvas.parentElement);
            const nextSide = syncEffectiveSide();
            if (
                scene && nextW === width && nextH === height &&
                nextDpr === dpr && !insetsChanged(nextInsets, dockInsets) &&
                nextSide === effectiveSide
            ) {
                return;
            }
            dockInsets = nextInsets;
            effectiveSide = nextSide;
            width = nextW;
            height = nextH;
            dpr = nextDpr;
            viewport = resolveBotanicalViewport(width, height, embedded);
            canvas.width = Math.round(width * dpr);
            canvas.height = Math.round(height * dpr);
            const scale = dpr * viewport.renderScale;
            ctx.setTransform(scale, 0, 0, scale, 0, 0);
            scene = generateBotanicalScene(
                speciesModule,
                viewport.sceneWidth,
                viewport.sceneHeight,
                dateKey,
                embedded,
                dockInsets,
                { sceneSide: effectiveSide },
            );
            drifters.length = 0;
            runtime.lightMotes.length = 0;
            runtime.nextLightMoteSec = -999;
            geometrySeq++;
            geometryKey = `${geometrySeq}|${width}x${height}|${dpr}|${effectiveSide}|${
                textures ? "tex" : "raw"
            }`;
            activePaletteKey = "";
            renderedPaletteKey = "";
            cachePool.clear();
            syncPaletteSlot(
                effectiveSide,
                new Date().getHours(),
                width,
                height,
            );
            scheduleRender();
        };

        const refreshTheme = (checkInsets = true) => {
            const nextSide = syncEffectiveSide();
            if (nextSide !== effectiveSide) {
                measureAndRebuild();
                return;
            }
            if (checkInsets) {
                const nextInsets = readDockInsets(
                    embedded,
                    canvas.parentElement,
                );
                if (insetsChanged(nextInsets, dockInsets)) {
                    measureAndRebuild();
                    return;
                }
            }
            const { changed, hidden } = syncPaletteSlot(
                effectiveSide,
                new Date().getHours(),
            );
            if (!changed) return;
            if (hidden) {
                cancelLoop();
                ctx.clearRect(0, 0, viewport.sceneWidth, viewport.sceneHeight);
                renderedPaletteKey = activePaletteKey;
            } else {
                scheduleRender();
            }
        };
        refreshThemeRef.current = refreshTheme;

        onDormantChangeRef.current = (isDormant: boolean) => {
            clearDormantTimer();
            if (isDormant) {
                const hadActiveMotion = rafId !== null ||
                    wakeTimerId !== null ||
                    runtime.lightMotes.length > 0;
                let removedAmbient = false;
                for (let i = drifters.length - 1; i >= 0; i--) {
                    if (drifters[i].ambient) {
                        drifters.splice(i, 1);
                        removedAmbient = true;
                    }
                }
                runtime.lightMotes.length = 0;
                runtime.nextLightMoteSec = -999;
                cancelLoop();
                if (hadActiveMotion || removedAmbient) {
                    dormantTimerId = globalThis.setTimeout(() => {
                        dormantTimerId = null;
                        if (
                            !cancelled &&
                            propsRef.current.dormant &&
                            !themeTransitionActive
                        ) {
                            renderFrame(performance.now());
                        }
                    }, DORMANT_SETTLE_DELAY_MS);
                }
            } else if (canAnimate()) {
                dormantTimerId = globalThis.setTimeout(() => {
                    dormantTimerId = null;
                    if (
                        !cancelled &&
                        !propsRef.current.dormant &&
                        canAnimate()
                    ) {
                        runtime.breezeImpulseStartSec = performance.now() /
                            1000;
                        runtime.breezeImpulseStrength = 0.52;
                        scheduleRender();
                    }
                }, DORMANT_WAKE_DELAY_MS);
            }
        };

        const finishThemeTransition = () => {
            clearTransitionGuard();
            if (!themeTransitionActive) return;
            themeTransitionActive = false;
            const runResume = () => {
                if (cancelled || themeTransitionActive || !canAnimate()) {
                    pendingThemeRipple = false;
                    return;
                }
                if (pendingThemeRipple) {
                    pendingThemeRipple = false;
                    fireResonance("theme-ripple");
                    scheduleRender();
                } else if (rafId === null) {
                    scheduleRender();
                }
            };
            if (typeof requestAnimationFrame === "function") {
                themeEndRafId = requestAnimationFrame(() => {
                    themeEndRafId = null;
                    runResume();
                });
            } else {
                runResume();
            }
        };

        let themeObserver: MutationObserver | null = null;
        const onThemeSync = () => {
            effectiveSide = syncEffectiveSide();
            // Consume queued attribute mutation records so themeObserver does not
            // fire a redundant microtask pass after this synchronous snapshot draw.
            themeObserver?.takeRecords();
            const { changed, hidden } = syncPaletteSlot(
                effectiveSide,
                new Date().getHours(),
            );
            if (!changed && renderedPaletteKey === activePaletteKey) return;
            themeTransitionActive = true;
            clearTransitionGuard();
            clearDormantTimer();
            transitionGuardTimerId = globalThis.setTimeout(
                finishThemeTransition,
                THEME_TRANSITION_GUARD_MS,
            );
            if (!embedded && !reducedMotion && !propsRef.current.dormant) {
                pendingThemeRipple = true;
            }
            cancelLoop();
            if (hidden) {
                ctx.clearRect(0, 0, viewport.sceneWidth, viewport.sceneHeight);
                renderedPaletteKey = activePaletteKey;
            } else {
                renderFrame(performance.now());
            }
        };

        const onResonance = (e: Event) => {
            if (
                embedded || reducedMotion || paletteHidden ||
                propsRef.current.dormant
            ) return;
            const detail = (e as CustomEvent<BotanicalResonanceDetail>).detail;
            if (!detail?.kind) return;
            fireResonance(detail.kind);
            if (!pageHidden && !themeTransitionActive && rafId === null) {
                scheduleRender();
            }
        };

        const onPointerDown = (e: Event) => {
            if (!(e instanceof PointerEvent) || e.pointerType !== "touch") {
                return;
            }
            if (isInteractiveElement(e.target)) {
                activeTouch = null;
                return;
            }
            const now = performance.now();
            activeTouch = {
                id: e.pointerId,
                startX: e.clientX,
                startY: e.clientY,
                startMs: now,
                isScroll: false,
            };
            pointer.x = e.clientX;
            pointer.y = e.clientY;
            pointer.vx = 0;
            pointer.vy = 0;
            pointer.lastT = now;
        };

        const onPointerMove = (e: Event) => {
            if (!(e instanceof PointerEvent)) return;
            const now = performance.now();
            let velocityScale = 1;
            if (e.pointerType === "touch") {
                if (!activeTouch || activeTouch.id !== e.pointerId) return;
                const dx = e.clientX - activeTouch.startX;
                const dy = e.clientY - activeTouch.startY;
                if (
                    !activeTouch.isScroll &&
                    Math.abs(dy) > 10 &&
                    Math.abs(dy) > Math.abs(dx) * 1.2
                ) {
                    activeTouch.isScroll = true;
                }
                if (activeTouch.isScroll) {
                    pointer.vx = 0;
                    pointer.vy = 0;
                    return;
                }
                velocityScale = 0.75;
            }
            const dt = Math.max(8, now - pointer.lastT) / 1000;
            if (pointer.lastT > 0) {
                pointer.vx = ((e.clientX - pointer.x) / dt) * velocityScale;
                pointer.vy = ((e.clientY - pointer.y) / dt) * velocityScale;
            }
            pointer.x = e.clientX;
            pointer.y = e.clientY;
            pointer.lastT = now;

            const pad = 112 * (scene?.scale ?? 1);
            const bounds = scene?.bounds;
            const inBotanicalZone = bounds
                ? e.clientX >= bounds.minX - pad &&
                    e.clientX <= bounds.maxX + pad &&
                    e.clientY >= bounds.minY - pad &&
                    e.clientY <= bounds.maxY + pad
                : (effectiveSide === "left"
                    ? e.clientX < width * 0.52
                    : e.clientX > width * 0.48);
            if (inBotanicalZone && canAnimate()) {
                runtime.lastInteractionSec = now / 1000;
                if (rafId === null) scheduleRender();
            }
        };

        const onPointerUp = (e: Event) => {
            if (!(e instanceof PointerEvent) || e.pointerType !== "touch") {
                return;
            }
            const touch = activeTouch;
            activeTouch = null;
            pointer.vx = 0;
            pointer.vy = 0;
            if (!touch || touch.id !== e.pointerId || touch.isScroll) return;
            if (isInteractiveElement(e.target)) return;
            const now = performance.now();
            const dist = Math.hypot(
                e.clientX - touch.startX,
                e.clientY - touch.startY,
            );
            const elapsed = now - touch.startMs;
            if (
                dist >= TOUCH_TAP_MAX_DIST_PX ||
                elapsed >= TOUCH_TAP_MAX_MS ||
                now - lastTouchTapMs < TOUCH_TAP_COOLDOWN_MS ||
                !canAnimate()
            ) {
                return;
            }
            const nowSec = now / 1000;
            const res = triggerBotanicalTap({
                x: e.clientX,
                y: e.clientY,
                timeSec: nowSec,
                scene,
                runtime,
                drifters,
                windCalm,
                frameSeq,
                width: viewport.sceneWidth,
                isDark: activePalette?.isDark ?? false,
                reducedMotion,
            });
            if (res.kind !== "none") {
                lastTouchTapMs = now;
                runtime.lastInteractionSec = nowSec;
                if (rafId === null) scheduleRender();
            }
        };

        const onPointerCancel = (e: Event) => {
            if (!(e instanceof PointerEvent) || e.pointerType !== "touch") {
                return;
            }
            if (activeTouch && activeTouch.id === e.pointerId) {
                activeTouch = null;
            }
            pointer.vx = 0;
            pointer.vy = 0;
        };

        const cleanups: Array<() => void> = [];
        const listen = (
            target: EventTarget,
            type: string,
            handler: EventListener,
            opts?: AddEventListenerOptions,
        ) => {
            target.addEventListener(type, handler, opts);
            cleanups.push(() => target.removeEventListener(type, handler));
        };

        themeObserver = new MutationObserver((records) => {
            const checkInsets = records.some(
                (r) =>
                    r.attributeName === "data-masthead-side" ||
                    r.attributeName === "style",
            );
            refreshTheme(checkInsets);
        });
        themeObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: [
                "data-theme",
                "data-contrast",
                "data-accent",
                "data-glass",
                "data-masthead-side",
                "style",
            ],
        });
        cleanups.push(() => themeObserver?.disconnect());

        if (
            embedded && canvas.parentElement &&
            typeof ResizeObserver !== "undefined"
        ) {
            const ro = new ResizeObserver(measureAndRebuild);
            ro.observe(canvas.parentElement);
            cleanups.push(() => ro.disconnect());
        } else {
            listen(globalThis, "resize", measureAndRebuild);
        }

        listen(reducedMotionQuery, "change", (e) => {
            reducedMotion = (e as MediaQueryListEvent).matches;
            drifters.length = 0;
            scheduleRender();
        });
        listen(forcedColorsQuery, "change", () => refreshTheme(false));
        listen(reducedTransparencyQuery, "change", () => refreshTheme(false));
        listen(document, "visibilitychange", () => {
            pageHidden = document.hidden;
            if (pageHidden) cancelLoop();
            else if (canAnimate()) scheduleRender();
        });
        listen(globalThis, THEME_SYNC_EVENT, onThemeSync);
        listen(globalThis, THEME_TRANSITION_END_EVENT, finishThemeTransition);
        if (!embedded) {
            listen(globalThis, BOTANICAL_RESONANCE_EVENT, onResonance);
            listen(document, "focusin", (e) => {
                if (isEditableElement(e.target)) searchFocused = true;
            });
            listen(document, "focusout", () => {
                const wasFocused = searchFocused;
                searchFocused = isEditableElement(document.activeElement);
                if (wasFocused && !searchFocused) {
                    if (width < 768 && canAnimate()) {
                        runtime.breezeImpulseStartSec = performance.now() /
                            1000;
                        runtime.breezeImpulseStrength = Math.max(
                            runtime.breezeImpulseStrength,
                            0.28,
                        );
                    }
                    if (canAnimate() && rafId === null) {
                        scheduleRender();
                    }
                    if (focusRebuildTimerId !== null) {
                        globalThis.clearTimeout(focusRebuildTimerId);
                    }
                    focusRebuildTimerId = globalThis.setTimeout(() => {
                        focusRebuildTimerId = null;
                        if (
                            !searchFocused &&
                            (globalThis.innerWidth !== width ||
                                Math.abs(globalThis.innerHeight - height) >=
                                    COARSE_HEIGHT_JITTER_PX)
                        ) {
                            measureAndRebuild();
                        }
                    }, 180);
                }
            });
            listen(globalThis, "pointerdown", onPointerDown, { passive: true });
            listen(globalThis, "pointermove", onPointerMove, { passive: true });
            listen(globalThis, "pointerup", onPointerUp, { passive: true });
            listen(globalThis, "pointercancel", onPointerCancel, {
                passive: true,
            });
            cleanups.push(() => {
                if (focusRebuildTimerId !== null) {
                    globalThis.clearTimeout(focusRebuildTimerId);
                    focusRebuildTimerId = null;
                }
            });
        }

        if (!embedded && !textures) {
            void loadBotanicalTextures().then((pack) => {
                if (cancelled || !pack) return;
                textures = pack;
                geometrySeq++;
                geometryKey = `${geometrySeq}|${width}x${height}|${dpr}|${effectiveSide}|tex`;
                activePaletteKey = "";
                renderedPaletteKey = "";
                cachePool.clear();
                if (scene) {
                    syncPaletteSlot(
                        effectiveSide,
                        new Date().getHours(),
                        width,
                        height,
                    );
                    scheduleRender();
                }
            });
        }

        void loadBotanicalSpecies(concreteSpecies).then((mod) => {
            if (cancelled) return;
            speciesModule = mod;
            const readySec = performance.now() / 1000;
            if (shouldAnimateGrowth) {
                writePlayedKey(playSignature);
                growthStartSec = readySec;
            } else {
                growthStartSec = readySec - GROWTH_DURATION_SEC - 1;
            }
            lastDriftSpawn = growthStartSec + GROWTH_DURATION_SEC + 1.4;
            measureAndRebuild();
        });

        return () => {
            cancelled = true;
            clearTransitionGuard();
            clearDormantTimer();
            cancelLoop();
            cachePool.clear();
            activeCache = null;
            refreshThemeRef.current = null;
            onDormantChangeRef.current = null;
            for (const fn of cleanups) fn();
        };
    }, [species, embedded, dateKey]);

    return (
        <canvas
            ref={canvasRef}
            className="wallpaper-surface__scene absolute inset-0 w-full h-full block pointer-events-none"
            data-testid={testId ? `${testId}-scene` : undefined}
            data-botanical-species={species}
            data-scene-side={sceneSide}
            data-ink-polarity={backdropPolarity}
            aria-hidden="true"
        />
    );
}
