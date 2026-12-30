import {
    createContext,
    type ReactNode,
    useCallback,
    useContext,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
    useSyncExternalStore,
} from "react";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";

export type EscapeLayerKind =
    | "host"
    | "overlay"
    | "window-overlay"
    | "tooltip";

type EscapeLayer = {
    kind: EscapeLayerKind;
    order: number;
    onEscape?: (event: KeyboardEvent) => void;
};

const LAYER_PRIORITY: Record<EscapeLayerKind, number> = {
    host: 0,
    overlay: 1,
    "window-overlay": 1,
    tooltip: 2,
};

/** Tracks active Escape owners; event snapshots keep closing overlays from falling through. */
export class EscapeLayerStack {
    private readonly layers = new Set<EscapeLayer>();
    private readonly eventLayers = new WeakMap<
        KeyboardEvent,
        EscapeLayer | null
    >();
    private readonly dispatchedEvents = new WeakSet<KeyboardEvent>();
    private readonly subscribers = new Set<() => void>();
    private nextOrder = 0;
    private lastEscapeAt = -Infinity;

    subscribe = (listener: () => void): () => void => {
        this.subscribers.add(listener);
        return () => this.subscribers.delete(listener);
    };

    register(
        kind: EscapeLayerKind,
        onEscape?: (event: KeyboardEvent) => void,
    ): () => void {
        const layer: EscapeLayer = { kind, order: this.nextOrder++, onEscape };
        this.layers.add(layer);
        this.notifySubscribers();
        return () => {
            if (this.layers.delete(layer)) this.notifySubscribers();
        };
    }

    capture(event: KeyboardEvent): void {
        if (event.key !== "Escape" || event.isComposing) return;
        this.lastEscapeAt = performance.now();
        this.eventLayers.set(event, this.topLayer());
    }

    isRecentEscape(windowMs = 600): boolean {
        return performance.now() - this.lastEscapeAt < windowMs;
    }

    dispatch(event: KeyboardEvent): boolean {
        if (
            event.key !== "Escape" || event.isComposing ||
            event.defaultPrevented || this.dispatchedEvents.has(event) ||
            !this.eventLayers.has(event)
        ) return false;

        this.dispatchedEvents.add(event);
        const layer = this.eventLayers.get(event);
        if (!layer) return false;

        event.preventDefault();
        if (layer.onEscape) layer.onEscape(event);
        return true;
    }

    hasLayer(kind?: EscapeLayerKind): boolean {
        if (!kind) return this.layers.size > 0;
        for (const layer of this.layers) {
            if (layer.kind === kind) return true;
        }
        return false;
    }

    private notifySubscribers(): void {
        for (const subscriber of this.subscribers) subscriber();
    }

    private topLayer(): EscapeLayer | null {
        let top: EscapeLayer | null = null;
        for (const layer of this.layers) {
            if (
                !top ||
                LAYER_PRIORITY[layer.kind] > LAYER_PRIORITY[top.kind] ||
                (LAYER_PRIORITY[layer.kind] === LAYER_PRIORITY[top.kind] &&
                    layer.order > top.order)
            ) {
                top = layer;
            }
        }
        return top;
    }
}

const EscapeLayerContext = createContext<EscapeLayerStack | null>(null);

export function EscapeLayerProvider({ children }: { children: ReactNode }) {
    const stackRef = useRef<EscapeLayerStack | null>(null);
    if (!stackRef.current) stackRef.current = new EscapeLayerStack();
    const stack = stackRef.current;

    useEffect(() => {
        const target = globalThis.window ?? globalThis;
        const capture = (event: KeyboardEvent) => stack.capture(event);
        const dispatch = (event: KeyboardEvent) => stack.dispatch(event);
        // Dispatch on window bubble so document-level primitive Escape handlers run first.
        target.addEventListener("keydown", capture, true);
        target.addEventListener("keydown", dispatch);
        return () => {
            target.removeEventListener("keydown", capture, true);
            target.removeEventListener("keydown", dispatch);
        };
    }, [stack]);

    return (
        <EscapeLayerContext.Provider value={stack}>
            {children}
        </EscapeLayerContext.Provider>
    );
}

export function useEscapeLayer(
    active: boolean,
    onEscape?: (event: KeyboardEvent) => void,
    kind: EscapeLayerKind = "host",
): void {
    const stack = useContext(EscapeLayerContext);
    const onEscapeRef = useCommittedRef(onEscape);

    useLayoutEffect(() => {
        if (!active) return;
        if (!stack) {
            throw new Error(
                "EscapeLayerProvider is required for active Escape layers",
            );
        }
        return stack.register(kind, (event) => {
            const handler = onEscapeRef.current;
            if (handler) handler(event);
        });
    }, [active, kind, stack, onEscapeRef]);
}

/** Mirrors primitive state; the overlay primitive owns Escape dismissal. */

export function useEscapeLayerForOpenState<Details>(
    open: boolean | undefined,
    defaultOpen: boolean | undefined,
    onOpenChange: ((open: boolean, details: Details) => void) | undefined,
    kind: EscapeLayerKind = "overlay",
    enabled = true,
): (open: boolean, details: Details) => void {
    const [uncontrolledOpen, setUncontrolledOpen] = useState(
        defaultOpen ?? false,
    );
    useEffect(() => {
        if (!enabled && open === undefined) setUncontrolledOpen(false);
    }, [enabled, open]);
    useEscapeLayer(enabled && (open ?? uncontrolledOpen), undefined, kind);

    return (nextOpen, details) => {
        onOpenChange?.(nextOpen, details);
        const canceled = typeof details === "object" && details !== null &&
            "canceled" in details && details.canceled === true;
        if (open === undefined && !canceled) setUncontrolledOpen(nextOpen);
    };
}

export function useOptionalEscapeLayerStack(): EscapeLayerStack | null {
    return useContext(EscapeLayerContext);
}

export function useEscapeLayerStack(): EscapeLayerStack {
    const stack = useContext(EscapeLayerContext);
    if (!stack) {
        throw new Error("EscapeLayerProvider is required to access the stack");
    }
    return stack;
}

export function useEscapeLayerActive(
    kind?: EscapeLayerKind,
): boolean {
    const stack = useEscapeLayerStack();
    const getSnapshot = useCallback(() => stack.hasLayer(kind), [kind, stack]);
    return useSyncExternalStore(
        stack.subscribe,
        getSnapshot,
        getSnapshot,
    );
}
