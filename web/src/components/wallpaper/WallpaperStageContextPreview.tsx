import { Search } from "lucide-react";

/**
 * Static simulation of the home search bar over the wallpaper stage.
 * Strictly non-interactive, aria-hidden, pointer-events: none.
 * Purpose: assess wallpaper readability against the search surface.
 */
export function WallpaperStageContextPreview() {
    return (
        <div
            className="wallpaper-stage-context-preview absolute inset-0 flex items-center justify-center -translate-y-[20%] pointer-events-none select-none"
            aria-hidden="true"
        >
            <div className="wallpaper-stage-context-preview__search-bar flex items-center gap-2 w-[min(72%,280px)] px-3">
                <Search size="1em" className="icon-md" />
                <span className="wallpaper-stage-context-preview__placeholder flex-1 truncate">
                    搜索或输入网址
                </span>
            </div>
        </div>
    );
}
