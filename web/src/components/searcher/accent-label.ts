import { type AccentPreference, ACCENTS } from "@shared/contracts.ts";

export function accentLabel(id: AccentPreference): string {
    if (id === "wallpaper") return "跟随壁纸";
    return ACCENTS.find((accent) => accent.id === id)?.label ?? id;
}
