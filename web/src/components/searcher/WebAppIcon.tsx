import { GripVertical } from "lucide-react";
import { useState } from "react";
import {
    buildWebAppIconUrl,
    type IconPresentationMeta,
} from "@shared/webapp-icon-presentation.ts";
import { cn } from "../../lib/utils.ts";
import { iconFallback, iconFallbackPattern } from "./iconFallback.ts";

import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip.tsx";
export interface WebAppItem {
    id: string;
    name: string;
    url: string;
    iconUrl?: string | null;
    iconAssetId?: string | null;
    iconSource?: "website" | "upload" | "url" | "ai" | "default";
    iconPresentation?: IconPresentationMeta;
    groupId?: string | null;
    openMode?: "global" | "current" | "new_tab";
}

function resolveEffectiveIconSource(
    app: Pick<
        WebAppItem,
        "iconUrl" | "iconAssetId" | "iconSource" | "iconPresentation"
    >,
): string | null {
    if (
        app.iconPresentation?.lowRes === true &&
        (!app.iconSource || app.iconSource === "website")
    ) {
        return null;
    }
    const localPrefix = app.iconAssetId
        ? `/api/webapp-icons/${app.iconAssetId}`
        : null;
    if (app.iconUrl) {
        if (localPrefix && app.iconUrl === localPrefix) {
            return buildWebAppIconUrl(app.iconAssetId!);
        }
        return app.iconUrl;
    }
    return app.iconAssetId ? buildWebAppIconUrl(app.iconAssetId) : null;
}

export function WebAppGlyph({
    app,
    className = "",
    variant = "default",
}: {
    app: Pick<
        WebAppItem,
        | "name"
        | "url"
        | "iconUrl"
        | "iconAssetId"
        | "iconSource"
        | "iconPresentation"
    >;
    className?: string;
    variant?: "default" | "dock" | "command" | "mini" | "micro";
}) {
    const source = resolveEffectiveIconSource(app);
    const [failedSource, setFailedSource] = useState<string | null>(null);
    const effective = source !== failedSource ? source : null;
    const mode = effective
        ? (app.iconPresentation?.mode ?? "glyph")
        : undefined;
    const darkMono = effective && app.iconPresentation?.isDarkMonochrome
        ? "true"
        : undefined;
    const variantClasses = variant === "default"
        ? "w-[var(--launcher-icon,48px)] h-[var(--launcher-icon,48px)] rounded-[var(--radius-launcher-icon,11px)] text-[length:var(--font-title-size)] leading-[var(--font-title-line-height)]"
        : variant === "dock"
        ? "w-[var(--dock-glyph-size)] h-[var(--dock-glyph-size)] rounded-[var(--radius-dock-glyph)] text-[length:var(--font-body-size)] leading-none"
        : variant === "command"
        ? "w-[var(--icon-lg)] h-[var(--icon-lg)] rounded-[var(--radius-sm)] text-[length:var(--font-metadata-size)] leading-none"
        : variant === "micro"
        ? "rounded-[var(--radius-launcher-mini)] text-[length:var(--font-launcher-micro)]"
        : "rounded-[var(--radius-launcher-mini)] text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)]";
    return (
        <span
            className={cn(
                "webapp-glyph relative grid place-items-center flex-none text-[var(--foreground)] font-semibold overflow-hidden",
                variantClasses,
                className,
            )}
            data-fallback={effective ? undefined : "true"}
            data-fallback-pattern={effective
                ? undefined
                : iconFallbackPattern(app.url)}
            data-icon-mode={mode}
            data-dark-mono={darkMono}
            data-variant={variant}
            style={effective ? undefined : iconFallback(app.url)}
            aria-hidden="true"
        >
            {effective
                ? (
                    <img
                        src={effective}
                        alt=""
                        width={48}
                        height={48}
                        loading="lazy"
                        className={mode === "fullbleed"
                            ? "size-full object-cover p-0"
                            : "size-full object-contain p-0"}
                        onError={() => setFailedSource(source)}
                    />
                )
                : <span>{Array.from(app.name.trim())[0] || "W"}</span>}
        </span>
    );
}

export function WebAppIcon({
    app,
    onOpen,
    dragAttributes,
    dragListeners,
    movable = false,
    isDragging,
    showLabel = true,
}: {
    app: WebAppItem;
    onOpen: (app: WebAppItem) => void;
    dragAttributes?: object;
    dragListeners?: object;
    movable?: boolean;
    isDragging?: boolean;
    showLabel?: boolean;
}) {
    let hostname: string;
    try {
        hostname = new URL(app.url).hostname;
    } catch {
        hostname = app.url;
    }

    return (
        <Tooltip>
            <TooltipTrigger
                render={
                    <button
                        type="button"
                        className={`webapp-icon relative flex flex-col items-center border-0 rounded-[var(--radius)] bg-transparent text-[var(--foreground)]${
                            isDragging ? " is-dragging" : ""
                        }`}
                        data-app-id={app.id}
                        onClick={() => onOpen(app)}
                        {...dragAttributes}
                        {...dragListeners}
                        aria-label={movable
                            ? `编辑 ${app.name}；拖动或按方向键排序`
                            : `打开 ${app.name}`}
                    >
                        <WebAppGlyph app={app} />
                        {movable && (
                            <span
                                className="launcher-drag-cue absolute top-0.5 right-0.5 grid place-items-center size-3.5 text-[var(--muted)] pointer-events-none"
                                aria-hidden="true"
                            >
                                <GripVertical size="1em" className="size-3" />
                            </span>
                        )}
                        {showLabel && (
                            <span className="webapp-name block max-w-full truncate text-center text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--foreground)] [text-shadow:none]">
                                {app.name}
                            </span>
                        )}
                    </button>
                }
            />
            <TooltipContent>{app.name} ({hostname})</TooltipContent>
        </Tooltip>
    );
}
