import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import {
    CROSSFADE_DURATION_MS,
    IRIS_DURATION_MAX_MS,
    IRIS_DURATION_MIN_MS,
    resolveThemeIrisDuration,
    resolveThemeTransitionKind,
    runThemeIrisTransition,
    THEME_IRIS_CLASS,
    THEME_SWITCHING_ATTR,
    type ThemeTransitionEnv,
} from "./theme-transition.ts";

function createRootMock() {
    const classes = new Set<string>();
    const attrs = new Map<string, string>();
    const rootClass = {
        set: classes,
        add(token: string) {
            classes.add(token);
        },
        remove(token: string) {
            classes.delete(token);
        },
        contains(token: string) {
            return classes.has(token);
        },
    };
    const root = {
        classList: rootClass,
        setAttribute(name: string, value: string) {
            attrs.set(name, value);
        },
        removeAttribute(name: string) {
            attrs.delete(name);
        },
        hasAttribute(name: string) {
            return attrs.has(name);
        },
    };
    return { root: root as unknown as HTMLElement, rootClass, attrs };
}

test("resolveThemeIrisDuration: clamps dynamic iris duration to 300–400ms by travel radius", () => {
    assertEquals(resolveThemeIrisDuration(0), IRIS_DURATION_MIN_MS);
    assertEquals(resolveThemeIrisDuration(500), IRIS_DURATION_MIN_MS);
    const compact = resolveThemeIrisDuration(900);
    const desktop = resolveThemeIrisDuration(1650);
    assert(compact >= IRIS_DURATION_MIN_MS && compact <= IRIS_DURATION_MAX_MS);
    assert(desktop > compact && desktop < IRIS_DURATION_MAX_MS);
    assertEquals(resolveThemeIrisDuration(2400), IRIS_DURATION_MAX_MS);
    assertEquals(resolveThemeIrisDuration(4200), IRIS_DURATION_MAX_MS);
});

test("resolveThemeTransitionKind: uses iris for all origin clicks (desktop & mobile) and crossfade when originless", () => {
    const origin = {
        getBoundingClientRect: () => ({
            left: 100,
            top: 20,
            width: 36,
            height: 36,
        }),
    } as unknown as HTMLElement;
    const vt = (update: () => void) => {
        update();
        return { ready: Promise.resolve(), finished: Promise.resolve() };
    };

    assertEquals(
        resolveThemeTransitionKind(origin, null),
        "instant",
    );
    assertEquals(
        resolveThemeTransitionKind(origin, {
            reducedMotion: true,
            startViewTransition: vt,
        }),
        "instant",
    );
    assertEquals(
        resolveThemeTransitionKind(origin, {
            reducedMotion: false,
            startViewTransition: undefined,
        }),
        "instant",
    );
    assertEquals(
        resolveThemeTransitionKind(null, {
            reducedMotion: false,
            startViewTransition: vt,
        }),
        "crossfade",
    );
    assertEquals(
        resolveThemeTransitionKind(origin, {
            reducedMotion: false,
            startViewTransition: vt,
        }),
        "iris",
    );
});

test("runThemeIrisTransition: unsupported freezes one frame; reduced motion switches directly", async () => {
    const calls: string[] = [];
    const { root, rootClass, attrs } = createRootMock();
    let releaseFrame: (() => void) | undefined;
    const baseEnv: ThemeTransitionEnv = {
        root,
        reducedMotion: false,
        viewportWidth: 1440,
        viewportHeight: 900,
        startViewTransition: undefined,
        animateRoot: () => calls.push("animate"),
        dispatchSync: () => calls.push("sync"),
        dispatchEnd: () => calls.push("end"),
        afterFrame: (fn) => {
            releaseFrame = fn;
        },
        flush: (fn) => fn(),
    };

    const unsupported = await runThemeIrisTransition(
        null,
        () => calls.push("apply"),
        baseEnv,
    );
    assertEquals(unsupported, "instant");
    assertEquals(calls, ["apply", "sync"]);
    assertEquals(rootClass.contains(THEME_IRIS_CLASS), false);
    assertEquals(attrs.has(THEME_SWITCHING_ATTR), true);
    assert(releaseFrame !== undefined);
    (releaseFrame as () => void)();
    assertEquals(attrs.has(THEME_SWITCHING_ATTR), false);
    assertEquals(calls, ["apply", "sync", "end"]);

    calls.length = 0;
    const reduced = await runThemeIrisTransition(
        null,
        () => calls.push("apply"),
        {
            ...baseEnv,
            reducedMotion: true,
            startViewTransition: (update) => {
                update();
                return {
                    ready: Promise.resolve(),
                    finished: Promise.resolve(),
                };
            },
        },
    );
    assertEquals(reduced, "instant");
    assertEquals(calls, ["apply", "sync", "end"]);
    assertEquals(attrs.has(THEME_SWITCHING_ATTR), false);
});

test("runThemeIrisTransition: originless crossfade animates opacity and keeps data-theme-switching until finished", async () => {
    const { root, rootClass, attrs } = createRootMock();
    const animations: Array<{
        keyframes: Keyframe[];
        options: KeyframeAnimationOptions;
    }> = [];
    let endCount = 0;
    const ready = Promise.withResolvers<void>();
    const fin = Promise.withResolvers<void>();

    const env: ThemeTransitionEnv = {
        root,
        reducedMotion: false,
        viewportWidth: 390,
        viewportHeight: 844,
        startViewTransition: (update) => {
            update();
            return { ready: ready.promise, finished: fin.promise };
        },
        animateRoot: (keyframes, options) => {
            assertEquals(attrs.has(THEME_SWITCHING_ATTR), true);
            animations.push({ keyframes, options });
        },
        dispatchSync: () => {},
        dispatchEnd: () => endCount++,
        flush: (fn) => fn(),
    };

    const p = runThemeIrisTransition(null, () => {}, env);
    assertEquals(attrs.has(THEME_SWITCHING_ATTR), true);
    assert(rootClass.contains(THEME_IRIS_CLASS));

    ready.resolve();
    await Promise.resolve();
    assertEquals(animations.length, 1);
    assertEquals(animations[0].keyframes, [{ opacity: 0 }, { opacity: 1 }]);
    assertEquals(animations[0].options.duration, CROSSFADE_DURATION_MS);
    assertEquals(
        animations[0].options.pseudoElement,
        "::view-transition-new(root)",
    );
    assertEquals(attrs.has(THEME_SWITCHING_ATTR), true);
    assertEquals(endCount, 0);

    fin.resolve();
    const res = await p;
    assertEquals(res, "crossfade");
    assertEquals(attrs.has(THEME_SWITCHING_ATTR), false);
    assertEquals(rootClass.contains(THEME_IRIS_CLASS), false);
    assertEquals(endCount, 1);
});

test("runThemeIrisTransition: keeps data-theme-switching through iris sweep, handles abort cleanly, and scales duration", async () => {
    const { root, rootClass, attrs } = createRootMock();
    const order: string[] = [];
    let endCount = 0;
    const animations: Array<{
        keyframes: Keyframe[];
        options: KeyframeAnimationOptions;
    }> = [];

    const origin = {
        getBoundingClientRect: () => ({
            left: 1300,
            top: 12,
            width: 36,
            height: 36,
        }),
    } as unknown as HTMLElement;

    const ready1 = Promise.withResolvers<void>();
    const fin1 = Promise.withResolvers<void>();
    const ready2 = Promise.withResolvers<void>();
    const fin2 = Promise.withResolvers<void>();
    let count = 0;

    const env: ThemeTransitionEnv = {
        root,
        reducedMotion: false,
        viewportWidth: 1440,
        viewportHeight: 900,
        startViewTransition: (update) => {
            count++;
            order.push(`vt-start-${count}`);
            assertEquals(attrs.has(THEME_SWITCHING_ATTR), true);
            update();
            return count === 1
                ? { ready: ready1.promise, finished: fin1.promise }
                : { ready: ready2.promise, finished: fin2.promise };
        },
        animateRoot: (keyframes, options) => {
            // Keep data-theme-switching active during the iris sweep to avoid frame-0 wildcard recalc.
            assertEquals(attrs.has(THEME_SWITCHING_ATTR), true);
            animations.push({ keyframes, options });
        },
        dispatchSync: () => order.push("sync"),
        dispatchEnd: () => endCount++,
        flush: (fn) => fn(),
    };

    const p1 = runThemeIrisTransition(origin, () => order.push("apply1"), env);
    assert(rootClass.contains(THEME_IRIS_CLASS));
    assertEquals(attrs.has(THEME_SWITCHING_ATTR), true);

    // Rapid second toggle aborts the first transition cleanly without stripping active state early
    const p2 = runThemeIrisTransition(origin, () => order.push("apply2"), env);
    ready1.reject(new DOMException("Aborted", "AbortError"));
    fin1.resolve();
    const r1 = await p1;
    assertEquals(r1, "instant");
    assert(rootClass.contains(THEME_IRIS_CLASS));
    assertEquals(attrs.has(THEME_SWITCHING_ATTR), true);
    assertEquals(endCount, 0);

    ready2.resolve();
    await Promise.resolve();
    assertEquals(animations.length, 1);
    assertEquals(
        animations[0].options.pseudoElement,
        "::view-transition-new(root)",
    );
    const duration = animations[0].options.duration as number;
    assert(
        duration >= IRIS_DURATION_MIN_MS && duration <= IRIS_DURATION_MAX_MS,
        `expected iris duration in 300..400ms, got ${duration}`,
    );
    assertEquals(attrs.has(THEME_SWITCHING_ATTR), true);
    assert(rootClass.contains(THEME_IRIS_CLASS));

    fin2.resolve();
    const r2 = await p2;
    assertEquals(r2, "iris");
    assertEquals(rootClass.contains(THEME_IRIS_CLASS), false);
    assertEquals(attrs.has(THEME_SWITCHING_ATTR), false);
    assertEquals(endCount, 1);
    assertEquals(order, [
        "vt-start-1",
        "apply1",
        "sync",
        "vt-start-2",
        "apply2",
        "sync",
    ]);
});

test("runThemeIrisTransition: staggers data-theme-switching teardown via afterFrame and invalidates stale callbacks", async () => {
    const { root, rootClass, attrs } = createRootMock();
    const pendingReleases: Array<() => void> = [];
    let endCount = 0;

    const ready1 = Promise.withResolvers<void>();
    const fin1 = Promise.withResolvers<void>();
    const ready2 = Promise.withResolvers<void>();
    const fin2 = Promise.withResolvers<void>();
    let count = 0;

    const env: ThemeTransitionEnv = {
        root,
        reducedMotion: false,
        viewportWidth: 3840,
        viewportHeight: 2160,
        startViewTransition: (update) => {
            count++;
            update();
            return count === 1
                ? { ready: ready1.promise, finished: fin1.promise }
                : { ready: ready2.promise, finished: fin2.promise };
        },
        animateRoot: () => {},
        dispatchSync: () => {},
        dispatchEnd: () => endCount++,
        afterFrame: (fn) => pendingReleases.push(fn),
        flush: (fn) => fn(),
    };

    // First transition finishes: iris class clears immediately, switching attr waits for afterFrame.
    const p1 = runThemeIrisTransition(null, () => {}, env);
    ready1.resolve();
    fin1.resolve();
    const r1 = await p1;
    assertEquals(r1, "crossfade");
    assertEquals(rootClass.contains(THEME_IRIS_CLASS), false);
    assertEquals(attrs.has(THEME_SWITCHING_ATTR), true);
    assertEquals(endCount, 0);
    assertEquals(pendingReleases.length, 1);

    // Start a second transition before the first afterFrame fires.
    const p2 = runThemeIrisTransition(null, () => {}, env);
    pendingReleases[0]();
    // Stale callback must not clear the active second transition's state.
    assertEquals(attrs.has(THEME_SWITCHING_ATTR), true);
    assertEquals(rootClass.contains(THEME_IRIS_CLASS), true);
    assertEquals(endCount, 0);

    ready2.resolve();
    fin2.resolve();
    const r2 = await p2;
    assertEquals(r2, "crossfade");
    assertEquals(rootClass.contains(THEME_IRIS_CLASS), false);
    assertEquals(attrs.has(THEME_SWITCHING_ATTR), true);
    assertEquals(endCount, 0);
    assertEquals(pendingReleases.length, 2);

    pendingReleases[1]();
    assertEquals(attrs.has(THEME_SWITCHING_ATTR), false);
    assertEquals(endCount, 1);
});
