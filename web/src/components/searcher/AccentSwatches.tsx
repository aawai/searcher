import { ImageIcon } from "lucide-react";
import { ChromeIcon } from "../ui/retro-pixel-icons.tsx";
import {
    ACCENT_PREFERENCES,
    type AccentPreference,
    type VisualStyle,
} from "@shared/contracts.ts";
import { RadioGroup, RadioGroupItem } from "../ui/radio-group.tsx";
import { accentLabel } from "./accent-label.ts";

export { accentLabel };

export function accentSwatchTitle(
    id: AccentPreference,
    hasWallpaper?: boolean,
    visualStyle: VisualStyle = "standard",
): string {
    if (id === "wallpaper" && hasWallpaper === false) {
        return "跟随壁纸（无壁纸时使用墨蓝）";
    }
    return accentLabel(id, visualStyle);
}

/**
 * The accent choice: "跟随壁纸" first, followed by the six curated presets
 * in a single balanced row.
 */
export function AccentSwatches(
    { value, hasWallpaper, visualStyle = "standard", onValueChange }: {
        value: AccentPreference;
        hasWallpaper?: boolean;
        visualStyle?: VisualStyle;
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
                    aria-label={accentLabel(id, visualStyle)}
                    title={accentSwatchTitle(id, hasWallpaper, visualStyle)}
                >
                    <span
                        className="accent-swatch-color"
                        data-accent={id}
                        aria-hidden="true"
                    >
                        {id === "wallpaper" && (
                            <ChromeIcon
                                name="image"
                                fallback={ImageIcon}
                                size="1em"
                                aria-hidden="true"
                            />
                        )}
                    </span>
                </RadioGroupItem>
            ))}
        </RadioGroup>
    );
}
