import { assert, assertEquals } from "@std/assert";
import {
    IRIS_DURATION_MAX_MS,
    IRIS_DURATION_MIN_MS,
    resolveThemeIrisDuration,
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

Deno.test("resolveThemeIrisDuration: clamps dynamic iris duration to 280–380ms by travel radius", () => {
    assertEquals(resolveThemeIrisDuration(0), IRIS_DURATION_MIN_MS);
    assertEquals(resolveThemeIrisDuration(500), IRIS_DURATION_MIN_MS);
    const mobile = resolveThemeIrisDuration(900);
    const desktop = resolveThemeIrisDuration(1650);
    assert(mobile >= IRIS_DURATION_MIN_MS && mobile <= IRIS_DURATION_MAX_MS);
    assert(desktop > mobile && desktop < IRIS_DURATION_MAX_MS);
    assertEquals(resolveThemeIrisDuration(2400), IRIS_DURATION_MAX_MS);
    assertEquals(resolveThemeIrisDuration(4200), IRIS_DURATION_MAX_MS);
});

Deno.test("runThemeIrisTransition: falls back to instant synchronous switch when unsupported or under reduced motion", async () => {
    const calls: string[] = [];
    const { root, rootClass, attrs } = createRootMock();
    const baseEnv: ThemeTransitionEnv = {
        root,
        reducedMotion: false,
        viewportWidth: 1440,
        viewportHeight: 900,
        startViewTransition: undefined,
        animateRoot: () => calls.push("animate"),
        dispatchSync: () => calls.push("sync"),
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
    assertEquals(attrs.has(THEME_SWITCHING_ATTR), false);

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
    assertEquals(calls, ["apply", "sync"]);
    assertEquals(attrs.has(THEME_SWITCHING_ATTR), false);
});

Deno.test("runThemeIrisTransition: sets data-theme-switching for snapshot, removes it immediately after transition.ready, and scales duration", async () => {
    const { root, rootClass, attrs } = createRootMock();
    const order: string[] = [];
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
            // Snapshot freeze must already be cleared before the iris animation starts.
            assertEquals(attrs.has(THEME_SWITCHING_ATTR), false);
            animations.push({ keyframes, options });
        },
        dispatchSync: () => order.push("sync"),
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
        `expected iris duration in 280..380ms, got ${duration}`,
    );
    // Crucial: data-theme-switching is already removed while the iris sweep is still running.
    assertEquals(attrs.has(THEME_SWITCHING_ATTR), false);
    assert(rootClass.contains(THEME_IRIS_CLASS));

    fin2.resolve();
    const r2 = await p2;
    assertEquals(r2, "iris");
    assertEquals(rootClass.contains(THEME_IRIS_CLASS), false);
    assertEquals(attrs.has(THEME_SWITCHING_ATTR), false);
    assertEquals(order, [
        "vt-start-1",
        "apply1",
        "sync",
        "vt-start-2",
        "apply2",
        "sync",
    ]);
});
