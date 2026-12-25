import {
    PEBBLE_CLAY_CURVES,
    PEBBLE_CLAY_MATRICES,
    type PebbleClayChannelTable,
} from "./pebble-clay-filter.ts";

export type PebbleGouacheVariant = keyof typeof PEBBLE_CLAY_CURVES;
export type PebbleGouacheRadius = 2 | 4;

const DEFAULT_RADIUS: PebbleGouacheRadius = 4;
const SECTOR_COUNT = 8;
const VARIANCE_EPS = 0.0001;
const BASE_DETAIL_MIX = 0.10;
const MAX_EXTRA_DETAIL_MIX = 0.10;
const DETAIL_DIFF_SCALE = 0.40;

export interface SectorOffset {
    readonly dx: number;
    readonly dy: number;
}

/**
 * Symmetric 8-sector angular binning centered on cardinal and diagonal axes
 * (boundary slope = tan(22.5°) ≈ 0.41421356). Zero atan2; gives exact
 * [3,4,3,4,3,4,3,4] balance at r=2 and [9,8,9,8,9,8,9,8] at r=4.
 */
const TAN_22_5 = 0.41421356;

function octantIndex(dx: number, dy: number): number {
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);
    if (absY <= absX * TAN_22_5) return dx >= 0 ? 0 : 4;
    if (absX <= absY * TAN_22_5) return dy >= 0 ? 2 : 6;
    if (dy >= 0) return dx >= 0 ? 1 : 3;
    return dx < 0 ? 5 : 7;
}

function buildDiskSectors(
    radius: PebbleGouacheRadius,
): readonly (readonly SectorOffset[])[] {
    const radiusSq = radius === 4 ? 18 : 5; // r=4: 61px disk, r=2: 21px disk
    const sectors: SectorOffset[][] = Array.from(
        { length: SECTOR_COUNT },
        () => [{ dx: 0, dy: 0 }],
    );
    for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
            if (dx === 0 && dy === 0) continue;
            if (dx * dx + dy * dy > radiusSq) continue;
            sectors[octantIndex(dx, dy)].push({ dx, dy });
        }
    }
    return sectors;
}

/** Precomputed 8-sector circular Kuwahara offsets (zero per-pixel atan2). */
export const GOUACHE_DISK_SECTORS_BY_RADIUS: Readonly<
    Record<PebbleGouacheRadius, readonly (readonly SectorOffset[])[]>
> = {
    2: buildDiskSectors(2),
    4: buildDiskSectors(4),
};

export const GOUACHE_DISK_SECTORS = GOUACHE_DISK_SECTORS_BY_RADIUS[DEFAULT_RADIUS];

function sampleCurve(table: PebbleClayChannelTable, x: number): number {
    const clamped = x < 0 ? 0 : x > 1 ? 1 : x;
    const scaled = clamped * 10;
    const idx = Math.floor(scaled);
    if (idx >= 10) return table[10];
    const frac = scaled - idx;
    return table[idx] + (table[idx + 1] - table[idx]) * frac;
}

function buildChannelLut(table: PebbleClayChannelTable): Uint8ClampedArray {
    const lut = new Uint8ClampedArray(256);
    for (let i = 0; i < 256; i++) {
        lut[i] = Math.round(sampleCurve(table, i / 255) * 255);
    }
    return lut;
}

function buildToneLuts(variant: PebbleGouacheVariant) {
    const curve = PEBBLE_CLAY_CURVES[variant];
    return {
        r: buildChannelLut(curve.r),
        g: buildChannelLut(curve.g),
        b: buildChannelLut(curve.b),
    };
}

function clampByte(value: number): number {
    return value < 0 ? 0 : value > 255 ? 255 : Math.round(value);
}

/**
 * Deterministic CPU implementation of 8-sector circular soft-weight Kuwahara
 * (Papari smooth-min, q=3) + balanced detail-aware blend (10%-20%) + clear
 * gouache saturation/tone LUT. Preserves crisp edges with natural hand-painted
 * storybook blocks and zero defocus fatigue.
 */
export function applyPebbleGouache(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    variant: PebbleGouacheVariant,
    radius: PebbleGouacheRadius = DEFAULT_RADIUS,
): Uint8ClampedArray {
    if (width <= 0 || height <= 0) return rgba;
    const src = new Uint8ClampedArray(rgba);
    const sectors = GOUACHE_DISK_SECTORS_BY_RADIUS[radius];
    const matrix = PEBBLE_CLAY_MATRICES[variant];
    const luts = buildToneLuts(variant);
    const maxX = width - 1;
    const maxY = height - 1;
    const inv255 = 1 / 255;

    const m0 = matrix[0];
    const m1 = matrix[1];
    const m2 = matrix[2];
    const m5 = matrix[5];
    const m6 = matrix[6];
    const m7 = matrix[7];
    const m10 = matrix[10];
    const m11 = matrix[11];
    const m12 = matrix[12];

    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            let accR = 0;
            let accG = 0;
            let accB = 0;
            let accW = 0;

            for (let s = 0; s < SECTOR_COUNT; s++) {
                const offsets = sectors[s];
                const count = offsets.length;
                let sr = 0;
                let sg = 0;
                let sb = 0;
                let sl = 0;
                let sl2 = 0;
                for (let k = 0; k < count; k++) {
                    const off = offsets[k];
                    let sx = x + off.dx;
                    let sy = y + off.dy;
                    if (sx < 0) sx = 0;
                    else if (sx > maxX) sx = maxX;
                    if (sy < 0) sy = 0;
                    else if (sy > maxY) sy = maxY;
                    const pIdx = (sy * width + sx) * 4;
                    const pr = src[pIdx];
                    const pg = src[pIdx + 1];
                    const pb = src[pIdx + 2];
                    sr += pr;
                    sg += pg;
                    sb += pb;
                    const luma = (0.2126 * pr + 0.7152 * pg + 0.0722 * pb) * inv255;
                    sl += luma;
                    sl2 += luma * luma;
                }
                const invCount = 1 / count;
                const meanL = sl * invCount;
                const variance = Math.max(0, sl2 * invCount - meanL * meanL);
                const d = variance + VARIANCE_EPS;
                const w = 1 / (d * d * d);
                accR += sr * invCount * w;
                accG += sg * invCount * w;
                accB += sb * invCount * w;
                accW += w;
            }

            const invW = 1 / accW;
            const kr = accR * invW;
            const kg = accG * invW;
            const kb = accB * invW;

            const cIdx = (y * width + x) * 4;
            const origR = src[cIdx];
            const origG = src[cIdx + 1];
            const origB = src[cIdx + 2];

            // Restrained detail-aware blend protects anime pupils, lashes, and fine strokes.
            const diff =
                (Math.abs(origR - kr) + Math.abs(origG - kg) + Math.abs(origB - kb)) /
                (3 * 255);
            const detailMix =
                BASE_DETAIL_MIX + Math.min(MAX_EXTRA_DETAIL_MIX, diff * DETAIL_DIFF_SCALE);
            const keepK = 1 - detailMix;

            const br = (kr * keepK + origR * detailMix) * inv255;
            const bg = (kg * keepK + origG * detailMix) * inv255;
            const bb = (kb * keepK + origB * detailMix) * inv255;

            const satR = clampByte((m0 * br + m1 * bg + m2 * bb) * 255);
            const satG = clampByte((m5 * br + m6 * bg + m7 * bb) * 255);
            const satB = clampByte((m10 * br + m11 * bg + m12 * bb) * 255);

            rgba[cIdx] = luts.r[satR];
            rgba[cIdx + 1] = luts.g[satG];
            rgba[cIdx + 2] = luts.b[satB];
            rgba[cIdx + 3] = 255;
        }
    }
    return rgba;
}

const VERTEX_SHADER_SRC = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
    vUv = aPos * 0.5 + 0.5;
    gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

function buildFragmentShaderSource(radius: PebbleGouacheRadius): string {
    const radiusSq = radius === 4 ? 18 : 5;
    return `
precision highp float;
varying vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uTexelSize;
uniform vec3 uSatRow0;
uniform vec3 uSatRow1;
uniform vec3 uSatRow2;
uniform float uCurveR[11];
uniform float uCurveG[11];
uniform float uCurveB[11];

float sampleLut(float table[11], float v) {
    float scaled = clamp(v, 0.0, 1.0) * 10.0;
    for (int i = 0; i < 10; i++) {
        float fi = float(i);
        if (scaled < fi + 1.0) {
            return mix(table[i], table[i + 1], scaled - fi);
        }
    }
    return table[10];
}

void main() {
    vec3 orig = texture2D(uTex, vUv).rgb;
    float origL = dot(orig, vec3(0.2126, 0.7152, 0.0722));
    vec2 origL2 = vec2(origL, origL * origL);
    vec4 orig4 = vec4(orig, 1.0);

    vec4 s0 = orig4; vec2 l0 = origL2;
    vec4 s1 = orig4; vec2 l1 = origL2;
    vec4 s2 = orig4; vec2 l2 = origL2;
    vec4 s3 = orig4; vec2 l3 = origL2;
    vec4 s4 = orig4; vec2 l4 = origL2;
    vec4 s5 = orig4; vec2 l5 = origL2;
    vec4 s6 = orig4; vec2 l6 = origL2;
    vec4 s7 = orig4; vec2 l7 = origL2;

    for (int dy = -${radius}; dy <= ${radius}; dy++) {
        for (int dx = -${radius}; dx <= ${radius}; dx++) {
            if (dx == 0 && dy == 0) continue;
            if (dx * dx + dy * dy > ${radiusSq}) continue;
            vec3 c = texture2D(uTex, clamp(vUv + vec2(float(dx), float(dy)) * uTexelSize, 0.0, 1.0)).rgb;
            float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
            vec4 c4 = vec4(c, 1.0);
            vec2 lv = vec2(l, l * l);
            float ax = abs(float(dx));
            float ay = abs(float(dy));
            if (ay <= ax * 0.41421356) {
                if (dx >= 0) { s0 += c4; l0 += lv; } else { s4 += c4; l4 += lv; }
            } else if (ax <= ay * 0.41421356) {
                if (dy >= 0) { s2 += c4; l2 += lv; } else { s6 += c4; l6 += lv; }
            } else if (dy >= 0) {
                if (dx >= 0) { s1 += c4; l1 += lv; } else { s3 += c4; l3 += lv; }
            } else {
                if (dx < 0) { s5 += c4; l5 += lv; } else { s7 += c4; l7 += lv; }
            }
        }
    }

    vec3 acc = vec3(0.0);
    float accW = 0.0;
    float invC; float mL; float varL; float d; float w;

    invC = 1.0 / s0.w; mL = l0.x * invC; varL = max(0.0, l0.y * invC - mL * mL); d = varL + 0.0001; w = 1.0 / (d * d * d); acc += s0.rgb * (invC * w); accW += w;
    invC = 1.0 / s1.w; mL = l1.x * invC; varL = max(0.0, l1.y * invC - mL * mL); d = varL + 0.0001; w = 1.0 / (d * d * d); acc += s1.rgb * (invC * w); accW += w;
    invC = 1.0 / s2.w; mL = l2.x * invC; varL = max(0.0, l2.y * invC - mL * mL); d = varL + 0.0001; w = 1.0 / (d * d * d); acc += s2.rgb * (invC * w); accW += w;
    invC = 1.0 / s3.w; mL = l3.x * invC; varL = max(0.0, l3.y * invC - mL * mL); d = varL + 0.0001; w = 1.0 / (d * d * d); acc += s3.rgb * (invC * w); accW += w;
    invC = 1.0 / s4.w; mL = l4.x * invC; varL = max(0.0, l4.y * invC - mL * mL); d = varL + 0.0001; w = 1.0 / (d * d * d); acc += s4.rgb * (invC * w); accW += w;
    invC = 1.0 / s5.w; mL = l5.x * invC; varL = max(0.0, l5.y * invC - mL * mL); d = varL + 0.0001; w = 1.0 / (d * d * d); acc += s5.rgb * (invC * w); accW += w;
    invC = 1.0 / s6.w; mL = l6.x * invC; varL = max(0.0, l6.y * invC - mL * mL); d = varL + 0.0001; w = 1.0 / (d * d * d); acc += s6.rgb * (invC * w); accW += w;
    invC = 1.0 / s7.w; mL = l7.x * invC; varL = max(0.0, l7.y * invC - mL * mL); d = varL + 0.0001; w = 1.0 / (d * d * d); acc += s7.rgb * (invC * w); accW += w;

    vec3 kColor = acc / accW;
    float diff = (abs(orig.r - kColor.r) + abs(orig.g - kColor.g) + abs(orig.b - kColor.b)) / 3.0;
    float detailMix = 0.10 + min(0.10, diff * 0.40);
    vec3 blended = mix(kColor, orig, detailMix);

    vec3 sat = clamp(vec3(
        dot(uSatRow0, blended),
        dot(uSatRow1, blended),
        dot(uSatRow2, blended)
    ), 0.0, 1.0);

    gl_FragColor = vec4(
        sampleLut(uCurveR, sat.r),
        sampleLut(uCurveG, sat.g),
        sampleLut(uCurveB, sat.b),
        1.0
    );
}
`;
}

function compileShader(
    gl: WebGLRenderingContext,
    type: number,
    src: string,
): WebGLShader | null {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        gl.deleteShader(shader);
        return null;
    }
    return shader;
}

/**
 * Single-pass offscreen WebGL1 baker for 8-sector circular soft-weight Kuwahara
 * (register-based octant accumulation with zero atan/inner-array loops).
 * Copies output to a plain 2D canvas and immediately releases the WebGL context.
 * Returns `null` when WebGL1 is unavailable or fails so callers fall back to CPU.
 */
export function renderPebbleGouacheWebGL(
    sourceCanvas: HTMLCanvasElement,
    variant: PebbleGouacheVariant,
    radius: PebbleGouacheRadius = DEFAULT_RADIUS,
): HTMLCanvasElement | null {
    if (typeof document === "undefined") return null;
    const width = sourceCanvas.width;
    const height = sourceCanvas.height;
    if (width <= 0 || height <= 0) return null;

    const glCanvas = document.createElement("canvas");
    glCanvas.width = width;
    glCanvas.height = height;
    const gl = glCanvas.getContext("webgl", {
        antialias: false,
        depth: false,
        stencil: false,
        alpha: false,
        preserveDrawingBuffer: true,
    });
    if (!gl) return null;

    let vs: WebGLShader | null = null;
    let fs: WebGLShader | null = null;
    let program: WebGLProgram | null = null;
    let buffer: WebGLBuffer | null = null;
    let texture: WebGLTexture | null = null;

    try {
        vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
        fs = compileShader(gl, gl.FRAGMENT_SHADER, buildFragmentShaderSource(radius));
        if (!vs || !fs) return null;

        program = gl.createProgram();
        if (!program) return null;
        gl.attachShader(program, vs);
        gl.attachShader(program, fs);
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;

        gl.useProgram(program);

        buffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(
            gl.ARRAY_BUFFER,
            new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
            gl.STATIC_DRAW,
        );
        const posLoc = gl.getAttribLocation(program, "aPos");
        gl.enableVertexAttribArray(posLoc);
        gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

        texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        // Flip Y on upload so DOM top-left maps cleanly to GL texture orientation.
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texImage2D(
            gl.TEXTURE_2D,
            0,
            gl.RGBA,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            sourceCanvas,
        );

        const matrix = PEBBLE_CLAY_MATRICES[variant];
        const curve = PEBBLE_CLAY_CURVES[variant];

        gl.uniform1i(gl.getUniformLocation(program, "uTex"), 0);
        gl.uniform2f(
            gl.getUniformLocation(program, "uTexelSize"),
            1 / width,
            1 / height,
        );
        gl.uniform3f(
            gl.getUniformLocation(program, "uSatRow0"),
            matrix[0],
            matrix[1],
            matrix[2],
        );
        gl.uniform3f(
            gl.getUniformLocation(program, "uSatRow1"),
            matrix[5],
            matrix[6],
            matrix[7],
        );
        gl.uniform3f(
            gl.getUniformLocation(program, "uSatRow2"),
            matrix[10],
            matrix[11],
            matrix[12],
        );
        gl.uniform1fv(
            gl.getUniformLocation(program, "uCurveR"),
            new Float32Array(curve.r),
        );
        gl.uniform1fv(
            gl.getUniformLocation(program, "uCurveG"),
            new Float32Array(curve.g),
        );
        gl.uniform1fv(
            gl.getUniformLocation(program, "uCurveB"),
            new Float32Array(curve.b),
        );

        gl.viewport(0, 0, width, height);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

        const outCanvas = document.createElement("canvas");
        outCanvas.width = width;
        outCanvas.height = height;
        const outCtx = outCanvas.getContext("2d");
        if (!outCtx) return null;
        outCtx.drawImage(glCanvas, 0, 0);
        return outCanvas;
    } catch {
        return null;
    } finally {
        if (texture) gl.deleteTexture(texture);
        if (buffer) gl.deleteBuffer(buffer);
        if (program) gl.deleteProgram(program);
        if (vs) gl.deleteShader(vs);
        if (fs) gl.deleteShader(fs);
        gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
}
