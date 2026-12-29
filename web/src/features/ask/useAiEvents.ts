import { useEffect, useEffectEvent } from "react";
import type { AiChange } from "@shared/ai/spaces.ts";

// Visibility alone leaves every tiled browser window connected under HTTP/1.
export function watchAiForeground(update: (active: boolean) => void) {
    const page = window.document;
    const sync = () => update(!page || (!page.hidden && page.hasFocus()));
    const blur = () => update(false);
    window.addEventListener("blur", blur);
    window.addEventListener("focus", sync);
    page?.addEventListener("visibilitychange", sync);
    sync();
    return () => {
        window.removeEventListener("blur", blur);
        window.removeEventListener("focus", sync);
        page?.removeEventListener("visibilitychange", sync);
    };
}

export function subscribeAiEvents(onChange: (change: AiChange) => void) {
    let source: EventSource | undefined;
    let latest = -1,
        disposed = false;
    function reset() {
        if (!disposed) onChange({ kind: "reset", id: "", sequence: latest });
    }
    function receive(event: MessageEvent) {
        let change: AiChange;
        try {
            change = JSON.parse(event.data);
        } catch {
            reset();
            return;
        }
        if (
            !change ||
            !Number.isSafeInteger(change.sequence) ||
            ![
                "reset",
                "source",
                "space",
                "conversation",
                "task",
                "memory",
            ].includes(change.kind) ||
            typeof change.id !== "string"
        ) {
            reset();
            return;
        }
        if (change.kind === "reset") {
            latest = change.sequence;
            reset();
            return;
        }
        if (change.sequence <= latest) return;
        const gap = change.sequence !== latest + 1;
        latest = change.sequence;
        if (gap) reset();
        else onChange(change);
    }
    const unwatch = watchAiForeground((active) => {
        if (!active) {
            source?.close();
            source = undefined;
        } else if (!source) {
            const current = new EventSource("/api/ai/events");
            source = current;
            current.onmessage = (event) => {
                if (source === current) receive(event);
            };
            current.onerror = () => {
                if (source === current) reset();
            };
        } else reset();
    });
    window.addEventListener("online", reset);
    window.addEventListener("searcher:auth-expired", close);
    function close() {
        if (disposed) return;
        disposed = true;
        unwatch();
        source?.close();
        source = undefined;
        window.removeEventListener("online", reset);
        window.removeEventListener("searcher:auth-expired", close);
    }
    return close;
}
export function useAiEvents(
    userId: string | null | undefined,
    onChange: (change: AiChange) => void,
) {
    const handle = useEffectEvent(onChange);
    useEffect(() => {
        if (userId && typeof EventSource !== "undefined")
            return subscribeAiEvents((event) => handle(event));
    }, [userId]);
}
