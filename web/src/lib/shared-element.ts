import { createRandomId } from "./random-id.ts";

/** Root class that scopes the shared-element rules in styles/global.css. */
export const SHARED_ELEMENT_CLASS = "shared-element-transition";

/** Root class applied when a required shared-element anchor fails to mount synchronously. */
export const SHARED_ELEMENT_FALLBACK_CLASS = "shared-element-fallback";

const TARGET_TIMEOUT_MS = 2000;

export interface WaitForElementOptions {
    /** Returns true once the destination view has mounted, allowing early bailout if the anchor is absent. */
    isSettled?: () => boolean;
    timeoutMs?: number;
}

export interface SharedElementEnv {
    root: HTMLElement;
    /** `undefined` where View Transitions are unsupported. */
    startViewTransition:
        | ((update: () => Promise<void>) => { finished: Promise<unknown> })
        | undefined;
    uniqueId: () => string;
    /** Resolves the element once `find` returns it, or null on early settle/timeout. */
    waitForElement: (
        find: () => HTMLElement | null,
        options?: WaitForElementOptions,
    ) => Promise<HTMLElement | null>;
}

function waitForElement(
    find: () => HTMLElement | null,
    options?: WaitForElementOptions,
): Promise<HTMLElement | null> {
    const found = find();
    if (found) return Promise.resolve(found);
    if (options?.isSettled?.()) return Promise.resolve(null);
    const timeoutMs = options?.timeoutMs ?? TARGET_TIMEOUT_MS;
    if (timeoutMs <= 0) return Promise.resolve(null);
    return new Promise((resolve) => {
        const finish = (element: HTMLElement | null) => {
            observer.disconnect();
            clearTimeout(timer);
            resolve(element);
        };
        const observer = new MutationObserver(() => {
            const element = find();
            if (element) {
                finish(element);
                return;
            }
            if (options?.isSettled?.()) {
                finish(null);
            }
        });
        const timer = setTimeout(() => finish(find()), timeoutMs);
        observer.observe(document.body, { childList: true, subtree: true });
    });
}

function browserEnv(): SharedElementEnv {
    return {
        root: document.documentElement,
        startViewTransition: typeof document.startViewTransition === "function"
            ? (update) => document.startViewTransition(update)
            : undefined,
        uniqueId: () => createRandomId(),
        waitForElement,
    };
}

export function supportsSharedElementTransition(): boolean {
    return typeof document.startViewTransition === "function";
}

/**
 * Moves one object from its current container to another with the View
 * Transition shared-element contract (docs/design/VISUAL_LANGUAGE.md · 动效):
 * one `view-transition-name` per run, held by exactly one element in each
 * snapshot. Reduced motion is handled by the CSS scoped to SHARED_ELEMENT_CLASS.
 *
 * `update` must commit the new state before it returns or resolves (flushSync);
 * `findTarget` then yields the object's new container. When
 * `fallbackOnMissingTarget` is enabled and the target view mounts without the
 * matching anchor, the shared-element morph is aborted and falls back to a
 * pure 160ms cross-fade (`SHARED_ELEMENT_FALLBACK_CLASS`). Where the API is
 * missing the update simply runs and nothing animates.
 */
export async function runSharedElementTransition(
    options: {
        source: HTMLElement;
        update: () => void | Promise<unknown>;
        findTarget: () => HTMLElement | null;
        /** Optional fixed view-transition-name (e.g., `"ask-handoff-body"`). */
        name?: string;
        /** Fall back to a pure opacity cross-fade if `findTarget()` returns null. */
        fallbackOnMissingTarget?: boolean;
        /** Optional predicate indicating the destination view has mounted. */
        isTargetViewSettled?: () => boolean;
        /** Override max wait duration for the target anchor. */
        targetTimeoutMs?: number;
    },
    env: SharedElementEnv = browserEnv(),
): Promise<"morph" | "fade" | "instant"> {
    const {
        source,
        update,
        findTarget,
        name: explicitName,
        fallbackOnMissingTarget = false,
        isTargetViewSettled,
        targetTimeoutMs,
    } = options;
    if (!env.startViewTransition) {
        await update();
        return "instant";
    }
    const name = explicitName ?? `shared-${env.uniqueId()}`;
    let target: HTMLElement | null = null;
    let fellBackToFade = false;
    source.style.viewTransitionName = name;
    env.root.classList.add(SHARED_ELEMENT_CLASS);
    try {
        const transition = env.startViewTransition(async () => {
            await update();
            target = await env.waitForElement(
                findTarget,
                isTargetViewSettled !== undefined ||
                        targetTimeoutMs !== undefined
                    ? {
                        isSettled: isTargetViewSettled,
                        timeoutMs: targetTimeoutMs,
                    }
                    : undefined,
            );
            // The name is unique per snapshot: hand it over, never duplicate it.
            if (target !== source) {
                source.style.removeProperty("view-transition-name");
            }
            if (target) {
                target.style.viewTransitionName = name;
            } else if (fallbackOnMissingTarget) {
                fellBackToFade = true;
                env.root.classList.remove(SHARED_ELEMENT_CLASS);
                env.root.classList.add(SHARED_ELEMENT_FALLBACK_CLASS);
            }
        });
        await transition.finished;
        return fellBackToFade ? "fade" : "morph";
    } finally {
        source.style.removeProperty("view-transition-name");
        (target as HTMLElement | null)?.style.removeProperty(
            "view-transition-name",
        );
        env.root.classList.remove(SHARED_ELEMENT_CLASS);
        env.root.classList.remove(SHARED_ELEMENT_FALLBACK_CLASS);
    }
}
