export const CHROME_SELECTOR =
    ".topbar, .dock-container, .dock-ball, .connection-banner";
const CHROME_ATTRS = ["data-edge", "data-auto-hide", "data-ball-side", "inert"];
const SKIP_SUBTREE = ".window-frame__content, .ProseMirror, .ask-thread";

function hasChromeNode(nodes: NodeList): boolean {
    for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        if (
            node instanceof Element &&
            (node.matches(CHROME_SELECTOR) ||
                node.querySelector(CHROME_SELECTOR) !== null)
        ) return true;
    }
    return false;
}

/** Shares chrome and viewport observers while at least one window is open. */
export class WindowGlobalCoordinator {
    private readonly listeners = new Set<() => void>();
    private bodyObserver: MutationObserver | null = null;
    private resizeObserver: ResizeObserver | null = null;
    private ballObserver: MutationObserver | null = null;
    private scheduled = false;

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        if (this.listeners.size === 1) this.connect();
        return () => {
            if (this.listeners.delete(listener) && !this.listeners.size) {
                this.disconnect();
            }
        };
    }

    get listenerCount(): number {
        return this.listeners.size;
    }

    private readonly schedule = () => {
        if (this.scheduled) return;
        this.scheduled = true;
        queueMicrotask(() => {
            this.scheduled = false;
            if (!this.listeners.size) return;
            for (const listener of this.listeners) listener();
        });
    };

    private readonly onBodyMutation = (records: MutationRecord[]) => {
        for (let i = 0; i < records.length; i++) {
            const r = records[i];
            const hit = r.type === "attributes"
                ? r.target instanceof Element &&
                    r.target.matches(CHROME_SELECTOR)
                : !(r.target instanceof Element &&
                    r.target.closest(SKIP_SUBTREE)) &&
                    (hasChromeNode(r.addedNodes) ||
                        hasChromeNode(r.removedNodes));
            if (hit) {
                this.observeChrome();
                this.schedule();
                return;
            }
        }
    };

    private observeChrome() {
        this.resizeObserver?.disconnect();
        this.ballObserver?.disconnect();
        if (typeof document === "undefined") return;
        const nodes = document.querySelectorAll(CHROME_SELECTOR);
        for (let i = 0; i < nodes.length; i++) {
            const node = nodes[i];
            this.resizeObserver?.observe(node);
            if (node.classList.contains("dock-ball")) {
                this.ballObserver?.observe(node, {
                    attributes: true,
                    attributeFilter: ["style"],
                });
            }
        }
    }

    private connect() {
        if (typeof document === "undefined" || !document.body) return;
        globalThis.addEventListener("resize", this.schedule);
        this.resizeObserver = typeof ResizeObserver === "function"
            ? new ResizeObserver(this.schedule)
            : null;
        this.ballObserver = typeof MutationObserver === "function"
            ? new MutationObserver(this.schedule)
            : null;
        this.bodyObserver = typeof MutationObserver === "function"
            ? new MutationObserver(this.onBodyMutation)
            : null;
        this.observeChrome();
        this.bodyObserver?.observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: CHROME_ATTRS,
        });
    }

    private disconnect() {
        globalThis.removeEventListener("resize", this.schedule);
        this.resizeObserver?.disconnect();
        this.ballObserver?.disconnect();
        this.bodyObserver?.disconnect();
        this.resizeObserver = null;
        this.ballObserver = null;
        this.bodyObserver = null;
        this.scheduled = false;
    }
}

export const windowGlobalCoordinator = new WindowGlobalCoordinator();
