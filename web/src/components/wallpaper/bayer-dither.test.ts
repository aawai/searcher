import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import {
    applyBayer4x4Dither,
    RETRO_DITHER_PALETTES,
    type RetroDitherScheme,
    type RgbTriple,
} from "./bayer-dither.ts";

function linearChannel(value: number): number {
    const s = value / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(rgb: RgbTriple): number {
    return 0.2126 * linearChannel(rgb[0]) +
        0.7152 * linearChannel(rgb[1]) +
        0.0722 * linearChannel(rgb[2]);
}

function contrastRatio(a: RgbTriple, b: RgbTriple): number {
    const la = relativeLuminance(a);
    const lb = relativeLuminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function makeGradientRgba(width: number, height: number): Uint8ClampedArray {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const v = Math.round((x / Math.max(1, width - 1)) * 255);
            const i = (y * width + x) * 4;
            data[i] = v;
            data[i + 1] = v;
            data[i + 2] = v;
            data[i + 3] = 180;
        }
    }
    return data;
}

function makeSolidRgba(
    width: number,
    height: number,
    value: number,
): Uint8ClampedArray {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
        const o = i * 4;
        data[o] = value;
        data[o + 1] = value;
        data[o + 2] = value;
        data[o + 3] = 128;
    }
    return data;
}

function avgLuminance(data: Uint8ClampedArray): number {
    let sum = 0;
    const count = data.length / 4;
    for (let i = 0; i < data.length; i += 4) {
        sum += relativeLuminance([data[i], data[i + 1], data[i + 2]]);
    }
    return sum / count;
}

test("applyBayer4x4Dither emits exact 4-tone palette pixels with alpha=255 and monotonic luminance", () => {
    const schemes: readonly RetroDitherScheme[] = ["light", "dark"];
    for (const scheme of schemes) {
        const paletteSet = new Set(
            RETRO_DITHER_PALETTES[scheme].map((c) => c.join(",")),
        );
        const grad = applyBayer4x4Dither(
            makeGradientRgba(64, 16),
            64,
            16,
            scheme,
        );
        for (let i = 0; i < grad.length; i += 4) {
            const key = `${grad[i]},${grad[i + 1]},${grad[i + 2]}`;
            assert(
                paletteSet.has(key),
                `${scheme}: unexpected color ${key}`,
            );
            assertEquals(grad[i + 3], 255);
        }

        const levels = [0, 64, 128, 192, 255];
        let prevLum = -1;
        for (const lvl of levels) {
            const out = applyBayer4x4Dither(
                makeSolidRgba(16, 16, lvl),
                16,
                16,
                scheme,
            );
            const lum = avgLuminance(out);
            assert(
                lum >= prevLum,
                `${scheme}: luminance dropped at input=${lvl} (${lum} < ${prevLum})`,
            );
            prevLum = lum;
        }
    }
});

test("RETRO_DITHER_PALETTES keep >= 9:1 contrast against home foreground inks", () => {
    const lightInk: RgbTriple = [11, 12, 14]; // #0B0C0E
    const darkInk: RgbTriple = [245, 246, 248]; // #F5F6F8
    for (const tone of RETRO_DITHER_PALETTES.light) {
        const ratio = contrastRatio(lightInk, tone);
        assert(
            ratio >= 9,
            `light tone ${tone.join(",")} contrast ${ratio.toFixed(2)}:1 < 9:1`,
        );
    }
    for (const tone of RETRO_DITHER_PALETTES.dark) {
        const ratio = contrastRatio(darkInk, tone);
        assert(
            ratio >= 9,
            `dark tone ${tone.join(",")} contrast ${ratio.toFixed(2)}:1 < 9:1`,
        );
    }
});
