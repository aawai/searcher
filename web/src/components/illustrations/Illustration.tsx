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
            className={cn("system-illustration", className)}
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
                className={cn("system-illustration", className)}
            />
        </Suspense>
    );
}
