import { useLayoutEffect, useRef } from "react";

// Pending renders must not change the account, branch or draft seen by late callbacks.
export function useCommittedRef<T>(value: T): { readonly current: T } {
    const ref = useRef(value);
    useLayoutEffect(() => {
        ref.current = value;
    }, [value]);
    return ref;
}
