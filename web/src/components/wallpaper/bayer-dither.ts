export type RetroDitherScheme = "light" | "dark";
export type RgbTriple = readonly [number, number, number];

/**
 * Low-contrast anti-moiré 4-tone palettes validated via A/B lab so home
 * foreground text keeps >= 9:1 contrast over ordered Bayer 4×4 wallpapers.
 */
export const RETRO_DITHER_PALETTES: Readonly<
    Record<RetroDitherScheme, readonly [RgbTriple, RgbTriple, RgbTriple, RgbTriple]>
> = {
    light: [
        [180, 186, 200],
        [207, 212, 222],
        [230, 233, 238],
        [244, 245, 247],
    ],
    dark: [
        [7, 8, 10],
        [13, 16, 22],
        [21, 26, 35],
        [34, 41, 54],
    ],
};

/** Standard 4×4 Bayer ordered-dithering matrix normalized to [0..15]. */
const BAYER_4X4 = [
    [0, 8, 2, 10],
    [12, 4, 14, 6],
    [3, 11, 1, 9],
    [15, 7, 13, 5],
] as const;

/**
 * In-place luminance-ordered 4×4 Bayer dithering into the fixed 4-tone
 * anti-moiré palette for the given scheme. Preserves alpha = 255.
 */
export function applyBayer4x4Dither(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    scheme: RetroDitherScheme,
): Uint8ClampedArray {
    const palette = RETRO_DITHER_PALETTES[scheme];
    const maxTone = palette.length - 1;
    // Scale spread across 1 interval so highlights/shadows retain clean grain
    // without hard banding.
    const spread = 1 / maxTone;
    for (let y = 0; y < height; y++) {
        const row = BAYER_4X4[y & 3];
        const rowOffset = y * width * 4;
        for (let x = 0; x < width; x++) {
            const idx = rowOffset + x * 4;
            const r = rgba[idx];
            const g = rgba[idx + 1];
            const b = rgba[idx + 2];
            const luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
            const threshold = (row[x & 3] + 0.5) / 16 - 0.5;
            const shifted = Math.max(0, Math.min(1, luma + threshold * spread));
            const toneIdx = Math.max(
                0,
                Math.min(maxTone, Math.round(shifted * maxTone)),
            );
            const [pr, pg, pb] = palette[toneIdx];
            rgba[idx] = pr;
            rgba[idx + 1] = pg;
            rgba[idx + 2] = pb;
            rgba[idx + 3] = 255;
        }
    }
    return rgba;
}
