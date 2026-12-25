import sharp from "sharp";
import { decodeIco } from "icojs";
import type { IconPresentationMeta } from "@shared/webapp-icon-presentation.ts";

export const ICON_OUTPUT_SIZE = 160;
const ICON_INNER_HEAVY = 90; // 56.25% for solid/heavy marks (fillRatio > 0.65)
const ICON_INNER_NORMAL = 96; // 60% for balanced marks
const ICON_INNER_LIGHT = 104; // 65% for thin/hollow/star marks (fillRatio < 0.40)

export interface NormalizedIconResult {
    bytes: Uint8Array;
    meta: IconPresentationMeta;
}

interface Bounds {
    left: number;
    top: number;
    width: number;
    height: number;
}

/** Only entirely opaque square artwork fills the tile; retained as helper for callers/tests. */
export function isFullBleed(
    rgba: Uint8Array,
    width: number,
    height: number,
): boolean {
    if (width !== height || width < 1) return false;
    for (let i = 3; i < rgba.length; i += 4) {
        if (rgba[i] < 250) return false;
    }
    return true;
}

export function trimTransparentBounds(
    rgba: Uint8Array,
    width: number,
    height: number,
    alphaThreshold = 8,
): Bounds | null {
    if (width < 1 || height < 1) return null;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const alpha = rgba[(y * width + x) * 4 + 3];
            if (alpha > alphaThreshold) {
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
            }
        }
    }
    if (maxX < minX || maxY < minY) return null;
    return {
        left: minX,
        top: minY,
        width: maxX - minX + 1,
        height: maxY - minY + 1,
    };
}

function isNearWhiteOpaque(
    r: number,
    g: number,
    b: number,
    a: number,
): boolean {
    if (a < 245 || r < 244 || g < 244 || b < 244) return false;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    return max - min <= 10;
}

function isWhiteMattePixel(
    r: number,
    g: number,
    b: number,
    a: number,
): boolean {
    if (a < 200 || r < 236 || g < 236 || b < 236) return false;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    return max - min <= 14;
}

/**
 * Strips a uniform near-white outer border using 4-neighbor BFS starting only
 * from the outer edges of `bounds`, so enclosed interior whites (e.g. GitHub
 * face, monochrome rings) remain completely untouched.
 * Returns null if the image does not look white-matted or stripping would wipe it out.
 */
function stripWhiteOuterMatte(
    rgba: Uint8Array,
    width: number,
    bounds: Bounds,
): Uint8Array | null {
    const { left, top, width: bw, height: bh } = bounds;
    if (bw < 3 || bh < 3) return null;

    const right = left + bw - 1;
    const bottom = top + bh - 1;
    const cornerCoords = [
        [left, top],
        [right, top],
        [left, bottom],
        [right, bottom],
    ];
    for (const [cx, cy] of cornerCoords) {
        const idx = (cy * width + cx) * 4;
        if (
            !isNearWhiteOpaque(
                rgba[idx],
                rgba[idx + 1],
                rgba[idx + 2],
                rgba[idx + 3],
            )
        ) {
            return null;
        }
    }

    let perimeterCount = 0;
    let perimeterWhite = 0;
    const checkPerimeter = (x: number, y: number) => {
        perimeterCount++;
        const idx = (y * width + x) * 4;
        if (
            isNearWhiteOpaque(
                rgba[idx],
                rgba[idx + 1],
                rgba[idx + 2],
                rgba[idx + 3],
            )
        ) {
            perimeterWhite++;
        }
    };
    for (let x = left; x <= right; x++) {
        checkPerimeter(x, top);
        if (bottom !== top) checkPerimeter(x, bottom);
    }
    for (let y = top + 1; y < bottom; y++) {
        checkPerimeter(left, y);
        if (right !== left) checkPerimeter(right, y);
    }
    if (perimeterWhite / perimeterCount < 0.8) {
        return null;
    }

    const total = bw * bh;
    const visited = new Uint8Array(total);
    const queue = new Int32Array(total);
    let head = 0;
    let tail = 0;

    const tryEnqueue = (lx: number, ly: number) => {
        const pos = ly * bw + lx;
        if (visited[pos]) return;
        const idx = ((top + ly) * width + (left + lx)) * 4;
        if (
            isNearWhiteOpaque(
                rgba[idx],
                rgba[idx + 1],
                rgba[idx + 2],
                rgba[idx + 3],
            )
        ) {
            visited[pos] = 1;
            queue[tail++] = pos;
        }
    };

    for (let lx = 0; lx < bw; lx++) {
        tryEnqueue(lx, 0);
        tryEnqueue(lx, bh - 1);
    }
    for (let ly = 1; ly < bh - 1; ly++) {
        tryEnqueue(0, ly);
        tryEnqueue(bw - 1, ly);
    }

    const out = new Uint8Array(rgba);
    let cleared = 0;
    while (head < tail) {
        const pos = queue[head++];
        const lx = pos % bw;
        const ly = (pos - lx) / bw;
        const idx = ((top + ly) * width + (left + lx)) * 4;
        out[idx + 3] = 0;
        cleared++;

        const neighbors: [number, number][] = [
            [lx - 1, ly],
            [lx + 1, ly],
            [lx, ly - 1],
            [lx, ly + 1],
        ];
        for (const [nx, ny] of neighbors) {
            if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue;
            const npos = ny * bw + nx;
            if (visited[npos]) continue;
            const nidx = ((top + ny) * width + (left + nx)) * 4;
            const nr = rgba[nidx];
            const ng = rgba[nidx + 1];
            const nb = rgba[nidx + 2];
            const na = rgba[nidx + 3];
            if (isNearWhiteOpaque(nr, ng, nb, na)) {
                visited[npos] = 1;
                queue[tail++] = npos;
            } else if (isWhiteMattePixel(nr, ng, nb, na)) {
                // Soften 1px anti-aliased fringe instead of creating a jagged white halo.
                visited[npos] = 1;
                const minCh = Math.min(nr, ng, nb);
                const t = Math.max(0, Math.min(1, (255 - minCh) / 24));
                const nextAlpha = Math.round(na * t);
                out[nidx + 3] = nextAlpha;
                if (nextAlpha <= 8) {
                    cleared++;
                }
            }
        }
    }

    if (cleared === 0 || cleared / total > 0.97) {
        return null;
    }
    return out;
}

function detectFullBleedCard(
    rgba: Uint8Array,
    width: number,
    bounds: Bounds,
): { isFullBleed: boolean; hasTransparentCorners: boolean } {
    const { left, top, width: bw, height: bh } = bounds;
    const minDim = Math.min(bw, bh);
    const maxDim = Math.max(bw, bh);
    if (minDim < 1 || minDim / maxDim < 0.88) {
        return { isFullBleed: false, hasTransparentCorners: false };
    }

    let opaqueCount = 0;
    for (let y = top; y < top + bh; y++) {
        for (let x = left; x < left + bw; x++) {
            if (rgba[(y * width + x) * 4 + 3] >= 200) opaqueCount++;
        }
    }
    const opaqueRatio = opaqueCount / (bw * bh);
    if (opaqueRatio < 0.82) {
        return { isFullBleed: false, hasTransparentCorners: false };
    }

    // Check middle 50% segment along all 4 edges, inset by 1px to tolerate AA.
    const inset = minDim >= 6 ? 1 : 0;
    const xStart = left + Math.floor(bw * 0.25);
    const xEnd = left + Math.ceil(bw * 0.75);
    const yStart = top + Math.floor(bh * 0.25);
    const yEnd = top + Math.ceil(bh * 0.75);
    const topY = top + inset;
    const bottomY = top + bh - 1 - inset;
    const leftX = left + inset;
    const rightX = left + bw - 1 - inset;

    let edgeTotal = 0;
    let edgeOpaque = 0;
    for (let x = xStart; x < xEnd; x++) {
        edgeTotal += 2;
        if (rgba[(topY * width + x) * 4 + 3] >= 200) edgeOpaque++;
        if (rgba[(bottomY * width + x) * 4 + 3] >= 200) edgeOpaque++;
    }
    for (let y = yStart; y < yEnd; y++) {
        edgeTotal += 2;
        if (rgba[(y * width + leftX) * 4 + 3] >= 200) edgeOpaque++;
        if (rgba[(y * width + rightX) * 4 + 3] >= 200) edgeOpaque++;
    }
    if (edgeTotal === 0 || edgeOpaque / edgeTotal < 0.85) {
        return { isFullBleed: false, hasTransparentCorners: false };
    }

    // Detect rounded transparent corners in the outer 4% patches.
    const cornerSize = Math.max(1, Math.round(minDim * 0.04));
    let hasTransparentCorners = false;
    const cornerOrigins: [number, number][] = [
        [left, top],
        [left + bw - cornerSize, top],
        [left, top + bh - cornerSize],
        [left + bw - cornerSize, top + bh - cornerSize],
    ];
    outer:
    for (const [ox, oy] of cornerOrigins) {
        for (let y = oy; y < oy + cornerSize; y++) {
            for (let x = ox; x < ox + cornerSize; x++) {
                if (rgba[(y * width + x) * 4 + 3] < 200) {
                    hasTransparentCorners = true;
                    break outer;
                }
            }
        }
    }

    return { isFullBleed: true, hasTransparentCorners };
}

function rgbToHue(r: number, g: number, b: number): number {
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const d = max - min;
    if (d === 0) return 0;
    let h: number;
    if (max === rn) {
        h = ((gn - bn) / d) % 6;
    } else if (max === gn) {
        h = (bn - rn) / d + 2;
    } else {
        h = (rn - gn) / d + 4;
    }
    return ((h * 60) + 360) % 360;
}

function extractColorMeta(
    rgba: Uint8Array,
    width: number,
    bounds: Bounds,
): Pick<IconPresentationMeta, "isDarkMonochrome" | "dominantHue"> {
    let validCount = 0;
    let colorfulCount = 0;
    let lumaSum = 0;
    let sinSum = 0;
    let cosSum = 0;
    let weightSum = 0;

    for (let y = bounds.top; y < bounds.top + bounds.height; y++) {
        for (let x = bounds.left; x < bounds.left + bounds.width; x++) {
            const idx = (y * width + x) * 4;
            const a = rgba[idx + 3];
            if (a < 128) continue;
            const r = rgba[idx];
            const g = rgba[idx + 1];
            const b = rgba[idx + 2];
            const max = Math.max(r, g, b);
            const min = Math.min(r, g, b);
            const sat = max === 0 ? 0 : (max - min) / max;
            const luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

            validCount++;
            lumaSum += luma;

            if (sat > 0.22 && max > 30) {
                colorfulCount++;
                const hueRad = (rgbToHue(r, g, b) * Math.PI) / 180;
                const w = sat * (a / 255);
                sinSum += Math.sin(hueRad) * w;
                cosSum += Math.cos(hueRad) * w;
                weightSum += w;
            }
        }
    }

    if (validCount === 0) return {};

    const colorfulRatio = colorfulCount / validCount;
    const avgLuma = lumaSum / validCount;
    const result: Pick<
        IconPresentationMeta,
        "isDarkMonochrome" | "dominantHue"
    > = {};
    if (colorfulRatio < 0.12 && avgLuma < 0.26) {
        result.isDarkMonochrome = true;
    } else if (colorfulRatio >= 0.08 && weightSum > 0) {
        const hue = (Math.atan2(sinSum, cosSum) * 180) / Math.PI;
        result.dominantHue = Math.round((hue + 360) % 360) % 360;
    }
    return result;
}

function sampleEdgeAverageColor(
    rgba: Uint8Array,
    width: number,
    bounds: Bounds,
): { r: number; g: number; b: number } {
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let count = 0;
    const xStart = bounds.left + Math.floor(bounds.width * 0.25);
    const xEnd = bounds.left + Math.ceil(bounds.width * 0.75);
    const topY = bounds.top + Math.min(1, bounds.height - 1);
    const botY = bounds.top + Math.max(0, bounds.height - 2);
    for (let x = xStart; x < xEnd; x++) {
        for (const y of [topY, botY]) {
            const idx = (y * width + x) * 4;
            if (rgba[idx + 3] >= 200) {
                rSum += rgba[idx];
                gSum += rgba[idx + 1];
                bSum += rgba[idx + 2];
                count++;
            }
        }
    }
    if (count === 0) return { r: 255, g: 255, b: 255 };
    return {
        r: Math.round(rSum / count),
        g: Math.round(gSum / count),
        b: Math.round(bSum / count),
    };
}

function computeFillRatio(
    rgba: Uint8Array,
    width: number,
    bounds: Bounds,
): number {
    let filled = 0;
    for (let y = bounds.top; y < bounds.top + bounds.height; y++) {
        for (let x = bounds.left; x < bounds.left + bounds.width; x++) {
            if (rgba[(y * width + x) * 4 + 3] >= 64) filled++;
        }
    }
    const maxDim = Math.max(bounds.width, bounds.height);
    if (maxDim < 1) return 0;
    return filled / (maxDim * maxDim);
}

/**
 * Normalize an icon into a 160x160 WebP (v3):
 * - Detects low-resolution raster favicons (<32px, excluding SVGs).
 * - Strips uniform near-white outer borders via edge-seeded BFS flood-fill
 *   (self-heals flattened v2 icons without hollowing enclosed white interiors).
 * - Recognizes rounded-corner full-bleed cards and trims their tiny corners
 *   so the client can apply one consistent squircle mask.
 * - Keeps alpha transparency for standalone glyphs and normalizes their
 *   optical scale based on ink fill ratio.
 */
export async function normalizeIcon(
    bytes: Uint8Array,
    contentType: string,
    options?: { forceFullBleed?: boolean },
): Promise<NormalizedIconResult> {
    let input = bytes;
    const isSvg = contentType === "image/svg+xml";

    if (contentType === "image/x-icon") {
        const images = await decodeIco(
            new Uint8Array(bytes).buffer,
            "image/png",
        );
        const largest = images.sort((a, b) =>
            b.width * b.height - a.width * a.height
        )[0];
        if (!largest) throw new Error("ICO 未包含有效图像");
        input = new Uint8Array(largest.buffer);
    }

    let lowRes = false;
    if (!isSvg && options?.forceFullBleed !== true) {
        const origMeta = await sharp(input, {
            limitInputPixels: 4096 * 4096,
        }).metadata();
        const maxOrig = Math.max(origMeta.width ?? 0, origMeta.height ?? 0);
        if (maxOrig > 0 && maxOrig < 32) {
            lowRes = true;
        }
    }

    const { data, info } = await sharp(input, {
        limitInputPixels: 4096 * 4096,
        density: 192,
    }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });

    if (options?.forceFullBleed === true) {
        const out = await sharp(data, {
            raw: { width: info.width, height: info.height, channels: 4 },
        })
            .resize(ICON_OUTPUT_SIZE, ICON_OUTPUT_SIZE, {
                fit: "cover",
                background: "#ffffff",
            })
            .flatten({ background: "#ffffff" })
            .webp({ quality: 90, effort: 4 })
            .toBuffer();
        return {
            bytes: out,
            meta: { mode: "fullbleed" },
        };
    }

    let working: Uint8Array = data;
    const fullBounds: Bounds = {
        left: 0,
        top: 0,
        width: info.width,
        height: info.height,
    };
    const initialBounds =
        trimTransparentBounds(working, info.width, info.height) ??
            fullBounds;

    // Attempt edge-seeded BFS strip of uniform white outer padding (e.g. legacy v2 icons).
    const stripped = stripWhiteOuterMatte(working, info.width, initialBounds);
    if (stripped) {
        working = stripped;
    }

    const contentRect =
        trimTransparentBounds(working, info.width, info.height) ??
            initialBounds;
    const { isFullBleed: isCard, hasTransparentCorners } = detectFullBleedCard(
        working,
        info.width,
        contentRect,
    );

    if (isCard) {
        let cropRect = contentRect;
        if (hasTransparentCorners) {
            const minDim = Math.min(contentRect.width, contentRect.height);
            const inset = Math.max(1, Math.round(minDim * 0.05));
            if (
                contentRect.width - inset * 2 > 8 &&
                contentRect.height - inset * 2 > 8
            ) {
                cropRect = {
                    left: contentRect.left + inset,
                    top: contentRect.top + inset,
                    width: contentRect.width - inset * 2,
                    height: contentRect.height - inset * 2,
                };
            }
        }
        const edgeBg = sampleEdgeAverageColor(working, info.width, cropRect);
        const out = await sharp(working, {
            raw: { width: info.width, height: info.height, channels: 4 },
        })
            .extract(cropRect)
            .resize(ICON_OUTPUT_SIZE, ICON_OUTPUT_SIZE, {
                fit: "cover",
                background: edgeBg,
            })
            .flatten({ background: edgeBg })
            .webp({ quality: 90, effort: 4 })
            .toBuffer();

        const meta: IconPresentationMeta = { mode: "fullbleed" };
        if (lowRes) meta.lowRes = true;
        return { bytes: out, meta };
    }

    // Standalone glyph: optical scaling + preserve alpha transparency.
    const fillRatio = computeFillRatio(working, info.width, contentRect);
    const innerEdge = fillRatio > 0.65
        ? ICON_INNER_HEAVY
        : fillRatio < 0.40
        ? ICON_INNER_LIGHT
        : ICON_INNER_NORMAL;
    const padTotal = ICON_OUTPUT_SIZE - innerEdge;
    const padTop = Math.floor(padTotal / 2);
    const padBottom = padTotal - padTop;
    const padLeft = Math.floor(padTotal / 2);
    const padRight = padTotal - padLeft;

    const colorMeta = extractColorMeta(working, info.width, contentRect);
    const out = await sharp(working, {
        raw: { width: info.width, height: info.height, channels: 4 },
    })
        .extract(contentRect)
        .resize(innerEdge, innerEdge, {
            fit: "contain",
            background: { r: 0, g: 0, b: 0, alpha: 0 },
        })
        .extend({
            top: padTop,
            bottom: padBottom,
            left: padLeft,
            right: padRight,
            background: { r: 0, g: 0, b: 0, alpha: 0 },
        })
        .webp({ quality: 90, alphaQuality: 95, effort: 4 })
        .toBuffer();

    const meta: IconPresentationMeta = {
        mode: "glyph",
        ...colorMeta,
    };
    if (lowRes) meta.lowRes = true;
    return { bytes: out, meta };
}
