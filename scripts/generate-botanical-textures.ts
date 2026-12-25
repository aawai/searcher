#!/usr/bin/env -S node
import { mkdir, rm, stat } from "node:fs/promises";
/**
 * Offline generator for seamless botanical ink-wash masks and Xuan-paper / silk grain textures.
 * Outputs 4 toroidal-periodic WebP files under web/public/textures/ and removes legacy dead assets.
 */
import sharp from "sharp";

const OUT_DIR = "web/public/textures";
const LEGACY_DEAD_ASSET = `${OUT_DIR}/botanical-rock-cun-mask.webp`;

function createRng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function clampByte(v: number): number {
    return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

/**
 * Strictly periodic 2D value-noise on a toroidal integer grid (periodX x periodY).
 * Guarantees zero edge seams and zero center cross seams.
 */
function createPeriodicField(
    periodX: number,
    periodY: number,
    seed: number,
): (u: number, v: number) => number {
    const rng = createRng(seed);
    const grid = new Float32Array(periodX * periodY);
    for (let i = 0; i < grid.length; i++) {
        grid[i] = rng();
    }
    const smooth = (t: number) => t * t * (3 - 2 * t);
    return (u: number, v: number): number => {
        const fx = (((u % 1) + 1) % 1) * periodX;
        const fy = (((v % 1) + 1) % 1) * periodY;
        const x0 = Math.floor(fx) % periodX;
        const y0 = Math.floor(fy) % periodY;
        const x1 = (x0 + 1) % periodX;
        const y1 = (y0 + 1) % periodY;
        const tx = smooth(fx - Math.floor(fx));
        const ty = smooth(fy - Math.floor(fy));

        const v00 = grid[y0 * periodX + x0];
        const v10 = grid[y0 * periodX + x1];
        const v01 = grid[y1 * periodX + x0];
        const v11 = grid[y1 * periodX + x1];

        const a = v00 + (v10 - v00) * tx;
        const b = v01 + (v11 - v01) * tx;
        return a + (b - a) * ty;
    };
}

function normalizePercentiles(
    values: Float32Array,
    lowPct: number,
    highPct: number,
): Float32Array {
    const sorted = Float32Array.from(values).sort();
    const lo = sorted[Math.floor(sorted.length * lowPct)];
    const hi = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * highPct))];
    const span = Math.max(1e-6, hi - lo);
    const out = new Float32Array(values.length);
    for (let i = 0; i < values.length; i++) {
        const t = (values[i] - lo) / span;
        out[i] = t <= 0 ? 0 : t >= 1 ? 1 : t;
    }
    return out;
}

/**
 * Stamps toroidal-wrapped short Xuan-paper fibers into a float accumulator.
 */
function stampPeriodicFibers(
    buf: Float32Array,
    w: number,
    h: number,
    count: number,
    minLen: number,
    maxLen: number,
    amp: number,
    seed: number,
): void {
    const rng = createRng(seed);
    for (let i = 0; i < count; i++) {
        const x0 = rng() * w;
        const y0 = rng() * h;
        const angle = rng() * Math.PI * 2;
        const len = minLen + rng() * (maxLen - minLen);
        const bend = (rng() - 0.5) * 0.45;
        const sign = rng() < 0.55 ? 1 : -1;
        const strength = amp * (0.45 + 0.55 * rng()) * sign;
        const steps = Math.max(4, Math.ceil(len * 1.4));
        for (let s = 0; s <= steps; s++) {
            const t = s / steps;
            const env = Math.sin(t * Math.PI);
            const curA = angle + bend * (t - 0.5);
            const px = x0 + Math.cos(curA) * len * t;
            const py = y0 + Math.sin(curA) * len * t;
            const ix = ((Math.round(px) % w) + w) % w;
            const iy = ((Math.round(py) % h) + h) % h;
            buf[iy * w + ix] += strength * env;
        }
    }
}

/**
 * 1. botanical-wash-mask.webp (256x256 RGBA)
 * White RGB + full-dynamic-range Alpha combining ink-water blooms & Xuan-paper short fibers.
 */
function buildWashMask(): { data: Uint8Array; width: number; height: number } {
    const width = 256;
    const height = 256;
    const f1 = createPeriodicField(4, 4, 101);
    const f2 = createPeriodicField(8, 8, 202);
    const f3 = createPeriodicField(16, 16, 303);
    const f4 = createPeriodicField(32, 32, 404);
    const warpX = createPeriodicField(6, 6, 505);
    const warpY = createPeriodicField(6, 6, 606);

    const raw = new Float32Array(width * height);
    for (let y = 0; y < height; y++) {
        const v = y / height;
        for (let x = 0; x < width; x++) {
            const u = x / width;
            const du = (warpX(u, v) - 0.5) * 0.08;
            const dv = (warpY(u, v) - 0.5) * 0.08;
            const bloom = f1(u + du, v + dv) * 0.40 +
                f2(u - du * 0.7, v + dv * 0.7) * 0.30 +
                f3(u + du * 0.4, v - dv * 0.4) * 0.20 +
                f4(u, v) * 0.10;
            raw[y * width + x] = bloom;
        }
    }

    // Add fine Xuan-paper short fibers for capillary mottling
    stampPeriodicFibers(raw, width, height, 1100, 5, 16, 0.16, 707);

    const norm = normalizePercentiles(raw, 0.04, 0.96);
    const data = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
        // Mild S-curve for rich organic contrast (p10 <= 25, p90 >= 215)
        const t = norm[i];
        const curved = t * t * (3 - 2 * t);
        const alpha = clampByte(curved * 255);
        const o = i * 4;
        data[o] = 255;
        data[o + 1] = 255;
        data[o + 2] = 255;
        data[o + 3] = alpha;
    }
    return { data, width, height };
}

/**
 * 2. botanical-dry-brush-mask.webp (256x64 RGBA)
 * Horizontally elongated (X-axis) 8+ bristle streaks with organic broken dry-brush gaps.
 */
function buildDryBrushMask(): { data: Uint8Array; width: number; height: number } {
    const width = 256;
    const height = 64;
    // Strong anisotropy: low X frequency (long strokes), high Y frequency (distinct bristles)
    const bristleFine = createPeriodicField(2, 24, 1101);
    const bristleMid = createPeriodicField(4, 14, 1202);
    const dryGapLong = createPeriodicField(6, 6, 1303);
    const dryGapShort = createPeriodicField(16, 12, 1404);
    const microGrain = createPeriodicField(32, 32, 1505);

    const raw = new Float32Array(width * height);
    for (let y = 0; y < height; y++) {
        const v = y / height;
        // Distinct bristle tracks across Y (10 periodic ridges)
        const ridge = 0.5 + 0.5 * Math.sin(v * Math.PI * 2 * 10 + bristleMid(0.1, v) * 2.2);
        for (let x = 0; x < width; x++) {
            const u = x / width;
            const streak = bristleFine(u, v) * 0.45 +
                bristleMid(u, v) * 0.30 +
                ridge * 0.25;
            const gap = dryGapLong(u, v) * 0.58 + dryGapShort(u, v) * 0.42;
            const micro = microGrain(u, v) * 0.14;
            // High alpha = strong feibai break / bristle streak
            raw[y * width + x] = streak * 0.62 + gap * 0.48 + micro;
        }
    }

    const norm = normalizePercentiles(raw, 0.05, 0.95);
    const data = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
        const t = norm[i];
        // S-curve pushes values toward crisp bristle streaks & clean gaps (p90 - p10 >= 160)
        const s = t * t * (3 - 2 * t);
        const alpha = clampByte(s * 255);
        const o = i * 4;
        data[o] = 255;
        data[o + 1] = 255;
        data[o + 2] = 255;
        data[o + 3] = alpha;
    }
    return { data, width, height };
}

/**
 * 3. xuan-paper-light.webp (512x512 RGB)
 * Spotless warm-white fine art Xuan paper micro-tooth (no low-frequency cloudy blotches).
 */
function buildXuanPaperLight(): { data: Uint8Array; width: number; height: number } {
    const width = 512;
    const height = 512;
    const pulpMid = createPeriodicField(24, 24, 2202);
    const pulpFine = createPeriodicField(64, 64, 2303);
    const grain = createPeriodicField(160, 160, 2404);

    const raw = new Float32Array(width * height);
    for (let y = 0; y < height; y++) {
        const v = y / height;
        for (let x = 0; x < width; x++) {
            const u = x / width;
            raw[y * width + x] = pulpMid(u, v) * 0.10 +
                pulpFine(u, v) * 0.38 +
                grain(u, v) * 0.52;
        }
    }
    // Stamp sparse, delicate short mulberry fibers
    stampPeriodicFibers(raw, width, height, 1600, 4, 12, 0.11, 2505);

    // Standardize to clean luminous warm-white mean=242, std=9.5
    let mean = 0;
    for (let i = 0; i < raw.length; i++) mean += raw[i];
    mean /= raw.length;
    let varSum = 0;
    for (let i = 0; i < raw.length; i++) {
        const d = raw[i] - mean;
        varSum += d * d;
    }
    const std = Math.sqrt(varSum / raw.length) || 1;
    const targetMean = 242;
    const targetStd = 9.5;

    const data = new Uint8Array(width * height * 3);
    for (let i = 0; i < width * height; i++) {
        const v = targetMean + ((raw[i] - mean) / std) * targetStd;
        const o = i * 3;
        data[o] = clampByte(v + 0.8);
        data[o + 1] = clampByte(v);
        data[o + 2] = clampByte(v - 1.4);
    }
    return { data, width, height };
}

/**
 * 4. silk-grain-dark.webp (384x384 RGB)
 * Ultra-fine matte micro-grain with whisper-thin short silk weave centered on sRGB 128.
 * Zero coarse burlap streaks, zero low-frequency blotches.
 */
function buildSilkGrainDark(): { data: Uint8Array; width: number; height: number } {
    const width = 384;
    const height = 384;
    const fineA = createPeriodicField(128, 128, 3101);
    const fineB = createPeriodicField(192, 192, 3202);
    const microWarp = createPeriodicField(192, 64, 3303);
    const microWeft = createPeriodicField(64, 192, 3404);

    const raw = new Float32Array(width * height);
    for (let y = 0; y < height; y++) {
        const v = y / height;
        for (let x = 0; x < width; x++) {
            const u = x / width;
            raw[y * width + x] = (fineA(u, v) - 0.5) * 0.42 +
                (fineB(u, v) - 0.5) * 0.36 +
                (microWarp(u, v) - 0.5) * 0.11 +
                (microWeft(u, v) - 0.5) * 0.11;
        }
    }

    // Standardize to neutral soft-light center mean=128, restrained std=14.0
    let mean = 0;
    for (let i = 0; i < raw.length; i++) mean += raw[i];
    mean /= raw.length;
    let varSum = 0;
    for (let i = 0; i < raw.length; i++) {
        const d = raw[i] - mean;
        varSum += d * d;
    }
    const std = Math.sqrt(varSum / raw.length) || 1;
    const targetMean = 128;
    const targetStd = 14.0;

    const data = new Uint8Array(width * height * 3);
    for (let i = 0; i < width * height; i++) {
        const v = targetMean + ((raw[i] - mean) / std) * targetStd;
        const b = clampByte(v);
        const o = i * 3;
        data[o] = b;
        data[o + 1] = b;
        data[o + 2] = b;
    }
    return { data, width, height };
}

async function main(): Promise<void> {
    await mkdir(OUT_DIR, { recursive: true });

    try {
        await rm(LEGACY_DEAD_ASSET);
        console.log(`Removed legacy dead asset: ${LEGACY_DEAD_ASSET}`);
    } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
    }

    const wash = buildWashMask();
    await sharp(wash.data, {
        raw: { width: wash.width, height: wash.height, channels: 4 },
    })
        .webp({ quality: 82, alphaQuality: 85, effort: 6 })
        .toFile(`${OUT_DIR}/botanical-wash-mask.webp`);

    const dryBrush = buildDryBrushMask();
    await sharp(dryBrush.data, {
        raw: { width: dryBrush.width, height: dryBrush.height, channels: 4 },
    })
        .webp({ quality: 82, alphaQuality: 88, effort: 6 })
        .toFile(`${OUT_DIR}/botanical-dry-brush-mask.webp`);

    const xuan = buildXuanPaperLight();
    await sharp(xuan.data, {
        raw: { width: xuan.width, height: xuan.height, channels: 3 },
    })
        .webp({ quality: 62, effort: 6 })
        .toFile(`${OUT_DIR}/xuan-paper-light.webp`);

    const silk = buildSilkGrainDark();
    await sharp(silk.data, {
        raw: { width: silk.width, height: silk.height, channels: 3 },
    })
        .webp({ quality: 68, effort: 6 })
        .toFile(`${OUT_DIR}/silk-grain-dark.webp`);

    const files = [
        "botanical-wash-mask.webp",
        "botanical-dry-brush-mask.webp",
        "xuan-paper-light.webp",
        "silk-grain-dark.webp",
    ];
    let totalBytes = 0;
    for (const f of files) {
        const info = await stat(`${OUT_DIR}/${f}`);
        totalBytes += info.size;
        console.log(`Generated ${OUT_DIR}/${f}: ${info.size} bytes`);
    }
    console.log(`Total textures size: ${totalBytes} bytes (${(totalBytes / 1024).toFixed(1)} KB)`);
}

if (import.meta.main) {
    await main();
}
