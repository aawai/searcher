export class LazyChunkLoader<T> {
    #cached: T | null = null;
    #inFlight: Promise<T> | null = null;
    readonly #loadFn: () => Promise<T>;

    constructor(loadFn: () => Promise<T>) {
        this.#loadFn = loadFn;
    }

    getCached(): T | null {
        return this.#cached;
    }

    load(): Promise<T> {
        if (this.#cached !== null) return Promise.resolve(this.#cached);
        if (this.#inFlight !== null) return this.#inFlight;
        const promise = this.#loadFn().then(
            (value) => {
                this.#cached = value;
                this.#inFlight = null;
                return value;
            },
            (err) => {
                this.#inFlight = null;
                throw err;
            },
        );
        this.#inFlight = promise;
        return promise;
    }
}

export type DockFocusTarget =
    | { kind: "attr"; attr: string; value: string }
    | { kind: "error" }
    | null;

export function captureDockFocusTarget(
    nav: HTMLElement | null,
    activeEl: Element | null,
): DockFocusTarget {
    if (!nav || !activeEl || !nav.contains(activeEl)) return null;
    for (
        const attr of [
            "data-dock-id",
            "data-dock-app-id",
            "data-dock-action",
        ] as const
    ) {
        const value = activeEl.getAttribute(attr);
        if (value !== null) return { kind: "attr", attr, value };
    }
    if (activeEl.classList.contains("dock-item--error")) {
        return { kind: "error" };
    }
    return null;
}

export function findDockFocusable(
    nav: HTMLElement | null,
    target: DockFocusTarget,
): HTMLElement | null {
    if (!nav || !target) return null;
    if (target.kind === "error") {
        return nav.querySelector<HTMLElement>("button.dock-item--error");
    }
    for (const button of nav.querySelectorAll<HTMLButtonElement>("button")) {
        if (button.getAttribute(target.attr) === target.value) {
            return button;
        }
    }
    return null;
}

export function moveArrayItem<T>(
    items: readonly T[],
    from: number,
    to: number,
): T[] {
    const next = [...items];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    return next;
}
