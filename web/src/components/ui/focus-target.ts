import type { RefObject } from "react";
import type {
    DialogFinalFocus,
    DialogInitialFocus,
} from "@ui-sdk/react/dialog";

export type CompatInitialFocus =
    | DialogInitialFocus
    | boolean
    | RefObject<HTMLElement | null>
    | (() => HTMLElement | boolean | null | undefined);

export type CompatFinalFocus =
    | DialogFinalFocus
    | boolean
    | RefObject<HTMLElement | null>
    | (() => HTMLElement | boolean | null | undefined);

function isRefObject(
    value: unknown,
): value is RefObject<HTMLElement | null> {
    return typeof value === "object" && value !== null && "current" in value;
}

export function adaptInitialFocus(
    target?: CompatInitialFocus,
): DialogInitialFocus | undefined {
    if (target === undefined) return undefined;
    if (target === false) return "none";
    if (target === true) return "auto";
    if (typeof target === "string") return target;
    if (typeof target === "function") {
        return () => {
            const result = target();
            if (result === true || result === false) return undefined;
            return result;
        };
    }
    if (isRefObject(target)) {
        return () => target.current;
    }
    return target;
}

export function adaptFinalFocus(
    target?: CompatFinalFocus,
): DialogFinalFocus | undefined {
    if (target === undefined) return undefined;
    if (target === false) return "none";
    if (target === true) return "trigger";
    if (typeof target === "string") return target;
    if (typeof target === "function") {
        return () => {
            const result = target();
            if (result === true || result === false) return undefined;
            return result;
        };
    }
    if (isRefObject(target)) {
        return () => target.current;
    }
    return target;
}
