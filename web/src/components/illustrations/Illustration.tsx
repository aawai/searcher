import { lazy, Suspense } from "react";
import { cn } from "../../lib/utils.ts";
import type { IllustrationName } from "./types.ts";

export type { IllustrationName } from "./types.ts";
export {
    ILLUSTRATION_CATALOG,
    ILLUSTRATION_NAMES,
    isIllustrationName,
} from "./types.ts";

const LazyBotanicalIllustration = lazy(() =>
    import("./botanical.tsx").then((m) => ({
        default: m.BotanicalIllustration,
    }))
);

export interface IllustrationProps {
    name: IllustrationName;
    size?: "sm" | "md" | "lg";
    className?: string;
}

const BASE_ILLUSTRATION_CLASS =
    "system-illustration block h-auto shrink-0 select-none pointer-events-auto overflow-visible";
const SIZE_CLASS: Record<"sm" | "md" | "lg", string> = {
    sm: "w-[140px]",
    md: "w-[192px]",
    lg: "w-[232px]",
};

function IllustrationFallback({
    name,
    size,
    className,
}: {
    name: IllustrationName;
    size: "sm" | "md" | "lg";
    className?: string;
}) {
    return (
        <svg
            viewBox="24 10 132 100"
            fill="none"
            aria-hidden="true"
            className={cn(BASE_ILLUSTRATION_CLASS, SIZE_CLASS[size], className)}
            data-illustration={name}
            data-illustration-style="botanical"
            data-size={size}
        />
    );
}

export function Illustration({
    name,
    size = "md",
    className,
}: IllustrationProps) {
    return (
        <Suspense
            fallback={
                <IllustrationFallback
                    name={name}
                    size={size}
                    className={className}
                />
            }
        >
            <LazyBotanicalIllustration
                name={name}
                size={size}
                className={cn(
                    BASE_ILLUSTRATION_CLASS,
                    SIZE_CLASS[size],
                    className,
                )}
            />
        </Suspense>
    );
}
