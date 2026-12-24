import { lazy, Suspense } from "react";
import { cn } from "../../lib/utils.ts";
import { useRetroStyle } from "../ui/retro-pixel-icons.tsx";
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

const LazyRetroPixelIllustration = lazy(() =>
    import("./retro-pixel.tsx").then((m) => ({
        default: m.RetroPixelIllustration,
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
    style,
    className,
}: {
    name: IllustrationName;
    size: "sm" | "md" | "lg";
    style: "botanical" | "retro-pixel";
    className?: string;
}) {
    return (
        <svg
            viewBox={style === "retro-pixel" ? "0 0 40 30" : "24 10 132 100"}
            fill="none"
            aria-hidden="true"
            className={cn(BASE_ILLUSTRATION_CLASS, SIZE_CLASS[size], className)}
            data-illustration={name}
            data-illustration-style={style}
            data-size={size}
        />
    );
}

export function Illustration({
    name,
    size = "md",
    className,
}: IllustrationProps) {
    const isRetro = useRetroStyle();
    const style = isRetro ? "retro-pixel" : "botanical";
    const cls = cn(BASE_ILLUSTRATION_CLASS, SIZE_CLASS[size], className);
    return (
        <Suspense
            fallback={
                <IllustrationFallback
                    name={name}
                    size={size}
                    style={style}
                    className={className}
                />
            }
        >
            {isRetro
                ? (
                    <LazyRetroPixelIllustration
                        name={name}
                        size={size}
                        className={cls}
                    />
                )
                : (
                    <LazyBotanicalIllustration
                        name={name}
                        size={size}
                        className={cls}
                    />
                )}
        </Suspense>
    );
}
