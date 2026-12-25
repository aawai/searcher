import {
    type AccentPreference,
    ACCENTS,
    type VisualStyle,
} from "@shared/contracts.ts";

export function accentLabel(
    id: AccentPreference,
    visualStyle: VisualStyle = "standard",
): string {
    if (id === "wallpaper") return "跟随壁纸";
    if (visualStyle === "vivid" && id === "violet") return "电光紫";
    if (visualStyle === "retro" && id === "rose") return "信号红";
    return ACCENTS.find((accent) => accent.id === id)?.label ?? id;
}
