import { useEffect, useRef } from "react";
import type { BotanicalSpecies } from "@shared/wallpaper.ts";
import type {
    BackdropPolarity,
    MastheadBands,
} from "../../design-system/wallpaper-accent.ts";
import { THEME_SYNC_EVENT } from "../../design-system/theme-transition.ts";
import {
    type BotanicalDockInsets,
    type BotanicalPalette,
    type BotanicalPointerState,
    type BotanicalScene,
    type BotanicalSpeciesModule,
    buildBotanicalPalette,
    type ConcreteBotanicalSpecies,
    createBotanicalRenderCache,
    createBotanicalRuntimeState,
    formatLocalDateKey,
    generateBotanicalScene,
    invalidateBotanicalCache,
    isBotanicalAmbientEnabled,
    isBotanicalSceneActive,
    loadBotanicalSpecies,
    nextBotanicalWakeDelayMs,
    renderBotanicalFrame,
    resolveBotanicalBackdropAdaptation,
    resolveBotanicalSpecies,
    resolveBotanicalViewport,
    resolveDiurnalWindScale,
    triggerBotanicalResonance,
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

function readDockInsets(embedded: boolean): BotanicalDockInsets | undefined {
    if (embedded) return undefined;
    const style = getComputedStyle(document.documentElement);
    const num = (prop: string) =>
        Number.parseFloat(style.getPropertyValue(prop)) || 0;
    return {
        top: num("--dock-inset-top"),
        right: num("--dock-inset-right"),
        bottom: num("--dock-inset-bottom"),
        left: num("--dock-inset-left"),
    };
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

function readThemePalette(
    canvas: HTMLCanvasElement,
    overPhoto: boolean,
    sceneSide: "left" | "right",
    species: ConcreteBotanicalSpecies,
    localHour: number,
    options?: {
        backdropPolarity?: BackdropPolarity;
        backdropBands?: MastheadBands | null;
        scheme?: "light" | "dark";
    },
): {
    hidden: boolean;
    inkPolarity: BackdropPolarity;
    palette: BotanicalPalette;
} {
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
    });
    const inkPolarity: BackdropPolarity = adaptation.isDark ? "dark" : "light";
    if (overPhoto) {
        canvas.dataset.inkPolarity = inkPolarity;
    } else {
        delete canvas.dataset.inkPolarity;
    }
    const computedRoot = getComputedStyle(root);
    const accent = getComputedStyle(canvas).color ||
        computedRoot.getPropertyValue("--accent");
    return {
        hidden: forcedColors || highContrast,
        inkPolarity,
        palette: buildBotanicalPalette(
            adaptation.isDark,
            accent,
            computedRoot.getPropertyValue("--foreground"),
            overPhoto,
            localHour,
            species,
            {
                photoSpread: adaptation.photoSpread,
                solidSurface: adaptation.solidSurface,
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
    const refreshThemeRef = useRef<(() => void) | null>(null);
    const onDormantChangeRef = useRef<((isDormant: boolean) => void) | null>(
        null,
    );

    useEffect(() => {
        refreshThemeRef.current?.();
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

        const nowDate = new Date();
        const dateKey = formatLocalDateKey(nowDate);
        const localHour = nowDate.getHours();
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

        const loadPalette = (side: "left" | "right", hour: number) => {
            const cur = propsRef.current;
            return readThemePalette(
                canvas,
                cur.overPhoto,
                side,
                concreteSpecies,
                hour,
                {
                    backdropPolarity: cur.backdropPolarity,
                    backdropBands: cur.backdropBands,
                    scheme: cur.scheme,
                },
            );
        };

        let cancelled = false;
        let speciesModule: BotanicalSpeciesModule | null = null;
        let width = 0;
        let height = 0;
        let dpr = Math.min(globalThis.devicePixelRatio || 1, 2);
        let viewport = resolveBotanicalViewport(0, 0, embedded);
        let scene: BotanicalScene | null = null;
        let effectiveSide = syncEffectiveSide();
        let paletteState = loadPalette(effectiveSide, localHour);
        let reducedMotion = reducedMotionQuery.matches;
        let pageHidden = document.hidden;
        let searchFocused = !embedded &&
            isEditableElement(document.activeElement);
        let windCalm = searchFocused ? 0.14 : 1.0;
        let frameSeq = 0;
        let prevFrameSec = 0;
        let rafId: number | null = null;
        let wakeTimerId: ReturnType<typeof setTimeout> | null = null;
        let dockInsets = readDockInsets(embedded);

        const playSignature = `${dateKey}:${species}`;
        const shouldAnimateGrowth = !embedded && !reducedMotion &&
            readPlayedKey() !== playSignature;
        const startSec = performance.now() / 1000;
        let growthStartSec = startSec - GROWTH_DURATION_SEC - 1;
        let lastDriftSpawn = growthStartSec + GROWTH_DURATION_SEC + 1.4;

        const drifters: Parameters<typeof renderBotanicalFrame>[0]["drifters"] =
            [];
        const runtime = createBotanicalRuntimeState();
        const renderCache = createBotanicalRenderCache();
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
            !paletteState.hidden && !propsRef.current.dormant;

        const fireResonance = (kind: BotanicalResonanceKind) => {
            triggerBotanicalResonance(
                runtime,
                kind,
                performance.now() / 1000,
                scene,
                drifters,
                windCalm,
                frameSeq,
                { isDark: paletteState.palette.isDark },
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
            if (!scene || width <= 0 || height <= 0) return;
            if (paletteState.hidden) {
                ctx.clearRect(0, 0, viewport.sceneWidth, viewport.sceneHeight);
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
                palette: paletteState.palette,
                pointer,
                drifters,
                lastDriftSpawn,
                frameSeq,
                runtime,
                sceneSide: effectiveSide,
                cache: embedded ? undefined : renderCache,
                dpr: dpr * viewport.renderScale,
            });

            if (staticMode || pageHidden) {
                canvas.dataset.motionState = "static";
                return;
            }
            if (propsRef.current.dormant) {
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
                drifters.length > 0;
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
            const nextDpr = Math.min(globalThis.devicePixelRatio || 1, 2);
            const nextInsets = readDockInsets(embedded);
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
            invalidateBotanicalCache(renderCache);
            paletteState = loadPalette(effectiveSide, new Date().getHours());
            scheduleRender();
        };

        const refreshTheme = () => {
            const nextSide = syncEffectiveSide();
            const nextInsets = readDockInsets(embedded);
            if (
                nextSide !== effectiveSide ||
                insetsChanged(nextInsets, dockInsets)
            ) {
                measureAndRebuild();
                return;
            }
            invalidateBotanicalCache(renderCache);
            paletteState = loadPalette(effectiveSide, new Date().getHours());
            if (paletteState.hidden) {
                cancelLoop();
                ctx.clearRect(0, 0, viewport.sceneWidth, viewport.sceneHeight);
            } else {
                scheduleRender();
            }
        };
        refreshThemeRef.current = refreshTheme;

        onDormantChangeRef.current = (isDormant: boolean) => {
            if (isDormant) {
                for (let i = drifters.length - 1; i >= 0; i--) {
                    if (drifters[i].ambient) drifters.splice(i, 1);
                }
                cancelLoop();
                renderFrame(performance.now());
            } else if (canAnimate()) {
                runtime.breezeImpulseStartSec = performance.now() / 1000;
                runtime.breezeImpulseStrength = 0.52;
                scheduleRender();
            }
        };

        const onThemeSync = () => {
            effectiveSide = syncEffectiveSide();
            invalidateBotanicalCache(renderCache);
            paletteState = loadPalette(effectiveSide, new Date().getHours());
            cancelLoop();
            if (paletteState.hidden) {
                ctx.clearRect(0, 0, viewport.sceneWidth, viewport.sceneHeight);
            } else {
                if (!embedded && !reducedMotion && !propsRef.current.dormant) {
                    fireResonance("theme-ripple");
                }
                renderFrame(performance.now());
            }
        };

        const onResonance = (e: Event) => {
            if (
                embedded || reducedMotion || paletteState.hidden ||
                propsRef.current.dormant
            ) return;
            const detail = (e as CustomEvent<BotanicalResonanceDetail>).detail;
            if (!detail?.kind) return;
            fireResonance(detail.kind);
            if (!pageHidden && rafId === null) scheduleRender();
        };

        const onPointerMove = (e: Event) => {
            if (!(e instanceof PointerEvent)) return;
            const now = performance.now();
            const dt = Math.max(8, now - pointer.lastT) / 1000;
            if (pointer.lastT > 0) {
                pointer.vx = (e.clientX - pointer.x) / dt;
                pointer.vy = (e.clientY - pointer.y) / dt;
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

        const themeObserver = new MutationObserver(refreshTheme);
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
        cleanups.push(() => themeObserver.disconnect());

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
        listen(forcedColorsQuery, "change", refreshTheme);
        listen(reducedTransparencyQuery, "change", refreshTheme);
        listen(document, "visibilitychange", () => {
            pageHidden = document.hidden;
            if (pageHidden) cancelLoop();
            else if (canAnimate()) scheduleRender();
        });
        listen(globalThis, THEME_SYNC_EVENT, onThemeSync);
        if (!embedded) {
            listen(globalThis, BOTANICAL_RESONANCE_EVENT, onResonance);
            listen(document, "focusin", (e) => {
                if (isEditableElement(e.target)) searchFocused = true;
            });
            listen(document, "focusout", () => {
                const wasFocused = searchFocused;
                searchFocused = isEditableElement(document.activeElement);
                if (
                    wasFocused && !searchFocused && canAnimate() &&
                    rafId === null
                ) {
                    scheduleRender();
                }
            });
            listen(globalThis, "pointermove", onPointerMove, { passive: true });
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
            cancelLoop();
            invalidateBotanicalCache(renderCache);
            refreshThemeRef.current = null;
            onDormantChangeRef.current = null;
            for (const fn of cleanups) fn();
        };
    }, [species, embedded]);

    return (
        <canvas
            ref={canvasRef}
            className="wallpaper-surface__scene"
            data-testid={testId ? `${testId}-scene` : undefined}
            data-botanical-species={species}
            data-scene-side={sceneSide}
            data-ink-polarity={backdropPolarity}
            aria-hidden="true"
        />
    );
}
