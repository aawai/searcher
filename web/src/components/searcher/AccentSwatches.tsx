import { ImageIcon } from "lucide-react";
import {
    ACCENT_PREFERENCES,
    type AccentPreference,
    ACCENTS,
} from "@shared/contracts.ts";
import { RadioGroup, RadioGroupItem } from "../ui/radio-group.tsx";

export function accentLabel(id: AccentPreference): string {
    if (id === "wallpaper") return "跟随壁纸";
    return ACCENTS.find((accent) => accent.id === id)?.label ?? id;
}

export function accentSwatchTitle(
    id: AccentPreference,
    hasWallpaper?: boolean,
): string {
    if (id === "wallpaper" && hasWallpaper === false) {
        return "跟随壁纸（无壁纸时使用墨蓝）";
    }
    return accentLabel(id);
}

/**
 * The accent choice: "跟随壁纸" first, followed by the six curated presets
 * in a single balanced row.
 */
export function AccentSwatches(
    { value, hasWallpaper, onValueChange }: {
        value: AccentPreference;
        hasWallpaper?: boolean;
        onValueChange: (next: AccentPreference) => void;
    },
) {
    return (
        <RadioGroup
            variant="swatch"
            value={value}
            onValueChange={(next) => {
                const id = ACCENT_PREFERENCES.find((item) => item === next);
                if (id) onValueChange(id);
            }}
            aria-label="强调色"
        >
            {ACCENT_PREFERENCES.map((id) => (
                <RadioGroupItem
                    key={id}
                    value={id}
                    aria-label={accentLabel(id)}
                    title={accentSwatchTitle(id, hasWallpaper)}
                >
                    <span
                        className="accent-swatch-color"
                        data-accent={id}
                        aria-hidden="true"
                    >
                        {id === "wallpaper" && <ImageIcon />}
                    </span>
                </RadioGroupItem>
            ))}
        </RadioGroup>
    );
}
