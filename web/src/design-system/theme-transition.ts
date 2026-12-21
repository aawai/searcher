import { flushSync } from "react-dom";

export const THEME_IRIS_CLASS = "theme-iris-transition";
export const THEME_SWITCHING_ATTR = "data-theme-switching";
export const THEME_SYNC_EVENT = "searcher:theme-sync";
export const THEME_TRANSITION_END_EVENT = "searcher:theme-transition-end";
export const CROSSFADE_DURATION_MS = 200;
export const IRIS_DURATION_MIN_MS = 300;
export const IRIS_DURATION_MAX_MS = 400;
const IRIS_DURATION_BASE_RADIUS = 600;
const IRIS_DURATION_RADIUS_SPAN = 1800;
const IRIS_EASING = "cubic-bezier(0.4, 0, 0.2, 1)";
const CROSSFADE_EASING = "cubic-bezier(0.2, 0, 0, 1)";

export type ThemeTransitionKind = "iris" | "crossfade" | "instant";

/**
 * Scales the iris reveal duration smoothly between 300ms (compact viewports)
 * and 400ms (wide/4K viewports) according to the radial travel distance.
 */
export function resolveThemeIrisDuration(endRadius: number): number {
    if (!Number.isFinite(endRadius) || endRadius <= 0) {
        return IRIS_DURATION_MIN_MS;
    }
    const progress = (endRadius - IRIS_DURATION_BASE_RADIUS) /
        IRIS_DURATION_RADIUS_SPAN;
    const clamped = Math.max(0, Math.min(1, progress));
    return Math.round(
        IRIS_DURATION_MIN_MS +
            clamped * (IRIS_DURATION_MAX_MS - IRIS_DURATION_MIN_MS),
    );
}

export interface ThemeViewTransition {
    ready: Promise<unknown>;
    finished: Promise<unknown>;
}

export interface ThemeTransitionEnv {
    root: HTMLElement;
    reducedMotion: boolean;
    viewportWidth: number;
    viewportHeight: number;
    startViewTransition:
        | ((update: () => void) => ThemeViewTransition)
        | undefined;
    animateRoot: (
        keyframes: Keyframe[],
        options: KeyframeAnimationOptions,
    ) => void;
    dispatchSync: () => void;
    dispatchEnd?: () => void;
    afterFrame?: (fn: () => void) => void;
    flush: (fn: () => void) => void;
}

/**
 * Chooses the theme transition for the current entry:
 * - `"instant"` when View Transitions are unavailable or reduced motion is active
 * - `"crossfade"` (GPU compositor opacity) for originless switches (shortcuts, palette, system)
 * - `"iris"` (radial clip-path reveal) for both desktop and mobile clicks with an origin
 */
export function resolveThemeTransitionKind(
    origin: HTMLElement | null,
    env:
        | Pick<ThemeTransitionEnv, "reducedMotion" | "startViewTransition">
        | null,
): ThemeTransitionKind {
    if (!env || env.reducedMotion || !env.startViewTransition) {
        return "instant";
    }
    if (origin === null) {
        return "crossfade";
    }
    return "iris";
}

let activeTransitionToken = 0;

function defaultBrowserEnv(): ThemeTransitionEnv | null {
    if (typeof document === "undefined") return null;
    const hasMatchMedia = typeof globalThis.matchMedia === "function";
    return {
        root: document.documentElement,
        reducedMotion: hasMatchMedia
            ? globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches
            : false,
        viewportWidth: globalThis.innerWidth || 0,
        viewportHeight: globalThis.innerHeight || 0,
        startViewTransition: typeof document.startViewTransition === "function"
            ? (update) => document.startViewTransition(update)
            : undefined,
        animateRoot: (keyframes, options) => {
            document.documentElement.animate(keyframes, options);
        },
        dispatchSync: () => {
            globalThis.dispatchEvent(new Event(THEME_SYNC_EVENT));
        },
        dispatchEnd: () => {
            globalThis.dispatchEvent(new Event(THEME_TRANSITION_END_EVENT));
        },
        afterFrame: (fn) => {
            if (typeof requestAnimationFrame === "function") {
                requestAnimationFrame(() => requestAnimationFrame(fn));
            } else {
                fn();
            }
        },
        flush: flushSync,
    };
}

function resolveOriginPoint(
    origin: HTMLElement | null,
    viewportWidth: number,
    viewportHeight: number,
): { x: number; y: number } {
    if (origin && typeof origin.getBoundingClientRect === "function") {
        const rect = origin.getBoundingClientRect();
        if (rect.width > 0 || rect.height > 0) {
            return {
                x: rect.left + rect.width / 2,
                y: rect.top + rect.height / 2,
            };
        }
    }
    return { x: viewportWidth / 2, y: viewportHeight / 2 };
}

/**
 * Transitions between themes cleanly across desktop and mobile:
 * - Origin-triggered switches on both desktop and mobile use a balanced radial iris reveal.
 * - Originless switches (command palette, quick commands, system scheme) use an opacity crossfade.
 * - Unsupported browsers freeze CSS transitions for a single frame so controls
 *   switch synchronously without trailing 110ms background lag.
 *
 * `data-theme-switching` stays active for the full ViewTransition lifetime and,
 * when `afterFrame` is available, clears after ViewTransition teardown paints so
 * the full-DOM wildcard recalc does not collide with live `backdrop-filter`
 * restoration or the trailing botanical ripple on the finishing frame.
 */
export async function runThemeIrisTransition(
    origin: HTMLElement | null,
    applyTheme: () => void,
    env: ThemeTransitionEnv | null = defaultBrowserEnv(),
): Promise<ThemeTransitionKind> {
    const kind = resolveThemeTransitionKind(origin, env);
    if (kind === "instant" || !env || !env.startViewTransition) {
        if (!env || env.reducedMotion) {
            applyTheme();
            env?.dispatchSync();
            env?.dispatchEnd?.();
            return "instant";
        }
        const token = ++activeTransitionToken;
        env.root.setAttribute?.(THEME_SWITCHING_ATTR, "");
        try {
            env.flush(applyTheme);
            env.dispatchSync();
        } finally {
            const release = () => {
                if (activeTransitionToken === token) {
                    env.root.removeAttribute?.(THEME_SWITCHING_ATTR);
                    env.dispatchEnd?.();
                }
            };
            if (env.afterFrame) {
                env.afterFrame(release);
            } else {
                release();
            }
        }
        return "instant";
    }

    const token = ++activeTransitionToken;
    env.root.classList.add(THEME_IRIS_CLASS);
    env.root.setAttribute?.(THEME_SWITCHING_ATTR, "");
    let transition: ThemeViewTransition;
    try {
        transition = env.startViewTransition(() => {
            env.flush(applyTheme);
            env.dispatchSync();
        });
    } catch {
        if (activeTransitionToken === token) {
            env.root.removeAttribute?.(THEME_SWITCHING_ATTR);
            env.root.classList.remove(THEME_IRIS_CLASS);
        }
        applyTheme();
        env.dispatchSync();
        if (activeTransitionToken === token) {
            env.dispatchEnd?.();
        }
        return "instant";
    }

    try {
        await transition.ready;
        if (activeTransitionToken === token) {
            if (kind === "crossfade") {
                env.animateRoot(
                    [{ opacity: 0 }, { opacity: 1 }],
                    {
                        duration: CROSSFADE_DURATION_MS,
                        easing: CROSSFADE_EASING,
                        fill: "both",
                        pseudoElement: "::view-transition-new(root)",
                    },
                );
            } else {
                const { x, y } = resolveOriginPoint(
                    origin,
                    env.viewportWidth,
                    env.viewportHeight,
                );
                const endRadius = Math.hypot(
                    Math.max(x, env.viewportWidth - x),
                    Math.max(y, env.viewportHeight - y),
                );
                const duration = resolveThemeIrisDuration(endRadius);
                env.animateRoot(
                    [
                        { clipPath: `circle(0px at ${x}px ${y}px)` },
                        { clipPath: `circle(${endRadius}px at ${x}px ${y}px)` },
                    ],
                    {
                        duration,
                        easing: IRIS_EASING,
                        fill: "both",
                        pseudoElement: "::view-transition-new(root)",
                    },
                );
            }
        }
        await transition.finished;
        return kind;
    } catch {
        // Rapid consecutive toggles abort the superseded ViewTransition cleanly.
        return "instant";
    } finally {
        if (activeTransitionToken === token) {
            env.root.classList.remove(THEME_IRIS_CLASS);
            const release = () => {
                if (activeTransitionToken === token) {
                    env.root.removeAttribute?.(THEME_SWITCHING_ATTR);
                    env.dispatchEnd?.();
                }
            };
            if (env.afterFrame) {
                env.afterFrame(release);
            } else {
                release();
            }
        }
    }
}

export const runThemeTransition = runThemeIrisTransition;
