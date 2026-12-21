export const CURRENT_ICON_PRESENTATION_VERSION = 3 as const;

export type IconPresentationMode = "fullbleed" | "glyph";

export interface IconPresentationMeta {
    mode: IconPresentationMode;
    isDarkMonochrome?: boolean;
    dominantHue?: number;
    lowRes?: boolean;
}

export function buildWebAppIconUrl(iconAssetId: string): string {
    return `/api/webapp-icons/${iconAssetId}?v=${CURRENT_ICON_PRESENTATION_VERSION}`;
}
