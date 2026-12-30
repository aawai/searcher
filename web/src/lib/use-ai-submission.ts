import { useLayoutEffect, useRef } from "react";

/** A dismissed or replaced form cannot keep an actionable cost prompt alive. */
export function useAiSubmission(scope: string | boolean | undefined) {
    const current = useRef<AbortController | null>(null);
    useLayoutEffect(() => () => {
        current.current?.abort();
        current.current = null;
    }, [scope]);
    return () => {
        current.current ??= new AbortController();
        return current.current.signal;
    };
}
