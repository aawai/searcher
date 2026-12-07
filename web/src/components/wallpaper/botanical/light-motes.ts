import {
    clamp,
    easeOutCubic,
    isCompactBotanicalViewport,
} from "./physics.ts";
import { fillRadialWash } from "./strokes.ts";
import type {
    BotanicalPalette,
    BotanicalPointerState,
    BotanicalRuntimeState,
    BotanicalScene,
    LightMote,
} from "./types.ts";

export interface LightShaftGeometry {
    readonly cx: number;
    readonly cy: number;
    readonly angle: number;
    readonly halfLen: number;
    readonly halfWidth: number;
    readonly ux: number;
    readonly uy: number;
    readonly nx: number;
    readonly ny: number;
}

export function evalLightShaftGeometry(
    width: number,
    height: number,
    scale: number,
    side: "left" | "right",
): LightShaftGeometry {
    const isNarrow = isCompactBotanicalViewport(width, height, false);
    const rx0 = isNarrow ? width * 0.86 : width * 0.88;
    const ry0 = isNarrow ? height * 0.10 : height * 0.08;
    const rx1 = isNarrow ? width * 0.64 : width * 0.74;
    const ry1 = isNarrow ? height * 0.78 : height * 0.84;

    const x0 = side === "left" ? width - rx0 : rx0;
    const x1 = side === "left" ? width - rx1 : rx1;
    const y0 = ry0;
    const y1 = ry1;

    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.max(1, Math.hypot(dx, dy));
    const ux = dx / len;
    const uy = dy / len;

    return {
        cx: (x0 + x1) * 0.5,
        cy: (y0 + y1) * 0.5,
        angle: Math.atan2(dy, dx),
        halfLen: len * 0.5,
        halfWidth: (isNarrow ? 145 : 210) * scale,
        ux,
        uy,
        nx: -uy,
        ny: ux,
    };
}

export function evalLightShaftWeight(
    x: number,
    y: number,
    width: number,
    height: number,
    scale: number,
    side: "left" | "right",
): number {
    const shaft = evalLightShaftGeometry(width, height, scale, side);
    const rx = x - shaft.cx;
    const ry = y - shaft.cy;
    const dAlong = rx * shaft.ux + ry * shaft.uy;
    const dPerp = Math.abs(rx * shaft.nx + ry * shaft.ny);

    const perpRatio = dPerp / Math.max(1, shaft.halfWidth);
    if (perpRatio >= 1) return 0;
    const cosPerp = Math.cos(perpRatio * Math.PI * 0.5);
    const wPerp = cosPerp * cosPerp;

    const alongNorm = (dAlong / Math.max(1, shaft.halfLen) + 1) * 0.5;
    if (alongNorm <= 0 || alongNorm >= 1) return 0;
    const wAlong = Math.sin(alongNorm * Math.PI);

    return wPerp * wAlong;
}

export function drawLightShaftVeil(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    scale: number,
    side: "left" | "right",
    pal: BotanicalPalette,
    rawProgress: number,
    simSec: number,
    reducedMotion: boolean,
    embedded: boolean,
): void {
    if (
        embedded || pal.overPhoto || pal.solidSurface || rawProgress <= 0.72
    ) {
        return;
    }
    const fade = easeOutCubic(clamp((rawProgress - 0.72) / 0.28, 0, 1));
    if (fade <= 0.01) return;

    const shaft = evalLightShaftGeometry(width, height, scale, side);
    const breath = reducedMotion
        ? 0.9
        : 0.84 + 0.16 * Math.sin(simSec * 0.22);
    const r = Math.max(120, shaft.halfLen * 1.08);

    ctx.save();
    if (pal.isDark) ctx.globalCompositeOperation = "screen";
    ctx.translate(shaft.cx, shaft.cy);
    ctx.rotate(shaft.angle);
    ctx.scale(1, 0.28);
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);

    if (pal.isDark) {
        const peak = 0.050 * fade * breath;
        fillRadialWash(ctx, 0, 0, 1, 0, 0, r, [
            [0, `rgba(216,230,250,${peak.toFixed(4)})`],
            [0.48, `rgba(216,230,250,${(peak * 0.44).toFixed(4)})`],
            [1, "rgba(216,230,250,0)"],
        ]);
    } else {
        const peak = 0.030 * fade * breath;
        fillRadialWash(ctx, 0, 0, 1, 0, 0, r, [
            [0, `rgba(242,210,152,${peak.toFixed(4)})`],
            [0.48, `rgba(242,210,152,${(peak * 0.42).toFixed(4)})`],
            [1, "rgba(242,210,152,0)"],
        ]);
    }
    ctx.restore();
}

function weylUnit(seq: number, salt: number): number {
    const v = ((seq * 0.61803398875 + salt * 0.38196601125) % 1 + 1) % 1;
    return v;
}

export interface StepLightMotesParams {
    runtime: BotanicalRuntimeState;
    scene: BotanicalScene;
    width: number;
    height: number;
    timeSec: number;
    dt: number;
    windCalm: number;
    gustForce: number;
    pointer: BotanicalPointerState;
    searchFocused: boolean;
    reducedMotion: boolean;
    embedded: boolean;
    pal: BotanicalPalette;
}

export function stepLightMotes(params: StepLightMotesParams): void {
    const {
        runtime,
        scene,
        width,
        height,
        timeSec,
        dt,
        gustForce,
        pointer,
        searchFocused,
        reducedMotion,
        embedded,
        pal,
    } = params;
    const motes = runtime.lightMotes;

    if (
        embedded || reducedMotion || pal.solidSurface ||
        pal.photoStyle === "gongbi-line"
    ) {
        motes.length = 0;
        return;
    }

    const scale = scene.scale;
    const side = scene.side;
    const isNarrow = isCompactBotanicalViewport(width, height, false);
    const maxMotes = isNarrow ? 3 : 4;
    const driftDir = side === "left" ? 1 : -1;

    const minX = isNarrow
        ? 24 * scale
        : side === "left"
        ? 28 * scale
        : width * 0.62;
    const maxX = isNarrow
        ? width - 24 * scale
        : side === "left"
        ? width * 0.38
        : width - 28 * scale;

    const pSpeed = pointer.x > -1000 ? Math.hypot(pointer.vx, pointer.vy) : 0;
    const wakeRadius = 96 * scale;
    const wakeDecay = Math.exp(-2.8 * dt);
    const maxWake = 42 * scale;

    for (let i = motes.length - 1; i >= 0; i--) {
        const m = motes[i];
        m.age += dt;
        if (searchFocused) {
            m.focusFade = Math.max(0, m.focusFade - dt / 0.8);
        } else {
            m.focusFade = Math.min(1, m.focusFade + dt / 0.6);
        }

        if (pSpeed > 18) {
            const dx = m.x - pointer.x;
            const dy = m.y - pointer.y;
            const dist = Math.hypot(dx, dy);
            if (dist > 0.5 && dist < wakeRadius) {
                const prox = (wakeRadius - dist) / wakeRadius;
                const pushMag = prox * prox * Math.min(pSpeed * 0.16, 26 * scale);
                const dirX = dx / dist;
                const dirY = dy / dist;
                const pUx = pointer.vx / pSpeed;
                const pUy = pointer.vy / pSpeed;
                m.wakeVx = clamp(
                    m.wakeVx + (pUx * 0.62 + dirX * 0.38) * pushMag,
                    -maxWake,
                    maxWake,
                );
                m.wakeVy = clamp(
                    m.wakeVy + (pUy * 0.62 + dirY * 0.38) * pushMag,
                    -maxWake,
                    maxWake,
                );
            }
        }

        m.wakeVx *= wakeDecay;
        m.wakeVy *= wakeDecay;

        const gustPush = gustForce * driftDir * 6.5 * scale * (0.5 + 0.5 * m.depth);
        m.x += (m.vx + gustPush + m.wakeVx) * dt;
        m.y += (m.vy + m.wakeVy) * dt;

        if (
            m.age >= m.life ||
            m.focusFade <= 0.005 ||
            m.x < minX - 12 * scale ||
            m.x > maxX + 12 * scale ||
            m.y < 16 * scale ||
            m.y > height - 16 * scale
        ) {
            motes.splice(i, 1);
        }
    }

    if (searchFocused || motes.length >= maxMotes) return;

    const isInitialSpawn = runtime.nextLightMoteSec < -100;
    if (!isInitialSpawn && timeSec < runtime.nextLightMoteSec) return;

    const shaft = evalLightShaftGeometry(width, height, scale, side);
    const spawnOne = (initialAge: number) => {
        const seq = ++runtime.lightMoteSeq;
        const r0 = weylUnit(seq, 1);
        const r1 = weylUnit(seq, 2);
        const r2 = weylUnit(seq, 3);
        const r3 = weylUnit(seq, 4);

        const isNear = seq % 2 === 1;
        const depth = isNear ? 0.68 + r0 * 0.32 : 0.38 + r0 * 0.24;

        const u = (r1 - 0.5) * 0.72;
        const v = (r2 - 0.5) * 0.84;
        let sx = shaft.cx + u * shaft.halfLen * shaft.ux +
            v * shaft.halfWidth * shaft.nx;
        let sy = shaft.cy + u * shaft.halfLen * shaft.uy +
            v * shaft.halfWidth * shaft.ny;

        if (scene.bounds) {
            const bCx = (scene.bounds.minX + scene.bounds.maxX) * 0.5;
            const bCy = (scene.bounds.minY + scene.bounds.maxY) * 0.5;
            sx = sx * 0.82 + bCx * 0.18;
            sy = sy * 0.82 + bCy * 0.18;
        }

        sx = clamp(sx, minX + 16 * scale, maxX - 16 * scale);
        sy = clamp(sy, height * 0.14, height * 0.84);

        const mote: LightMote = {
            x: sx,
            y: sy,
            vx: driftDir * (4.8 + depth * 4.0) * scale,
            vy: -(2.6 + depth * 2.4) * scale,
            wakeVx: 0,
            wakeVy: 0,
            depth,
            radius: 0.92 + r3 * 0.16,
            phase: r0 * Math.PI * 2,
            twinkleFreq: 0.72 + r2 * 0.58,
            age: initialAge,
            life: 11 + r3 * 5,
            focusFade: 1,
        };
        motes.push(mote);
        return r1;
    };

    if (isInitialSpawn) {
        spawnOne(2.2);
        const r1 = spawnOne(5.4);
        runtime.nextLightMoteSec = timeSec + 1.8 + r1 * 1.4;
    } else {
        const r1 = spawnOne(0);
        runtime.nextLightMoteSec = timeSec + 1.8 + r1 * 1.4;
    }
}

export function drawLightMotes(
    ctx: CanvasRenderingContext2D,
    runtime: BotanicalRuntimeState,
    width: number,
    height: number,
    scale: number,
    side: "left" | "right",
    pal: BotanicalPalette,
    timeSec: number,
    windCalm: number,
    fade: number,
    reducedMotion: boolean,
): void {
    const motes = runtime.lightMotes;
    if (
        reducedMotion || !motes.length || fade <= 0.01 || pal.solidSurface ||
        pal.photoStyle === "gongbi-line"
    ) {
        return;
    }

    const boostAge = timeSec - runtime.fireflyBoostStartSec;
    const boost = pal.isDark && boostAge >= 0 && boostAge < 1.85
        ? 1 + Math.sin((boostAge / 1.85) * Math.PI) * 0.55
        : 1;
    const calmScale = 0.76 + 0.24 * clamp(windCalm, 0, 1);
    const basePeak = pal.isDark ? 0.74 * boost : 0.62;
    const maxAlpha = pal.isDark ? 0.92 : 0.66;

    for (const m of motes) {
        const shaftW = evalLightShaftWeight(m.x, m.y, width, height, scale, side);
        if (shaftW <= 0.04) continue;

        const shaftEnv = Math.pow(shaftW, 0.45);
        const lifeEnv = Math.pow(
            Math.sin(clamp(m.age / m.life, 0, 1) * Math.PI),
            0.75,
        );
        const twinkle = 0.70 +
            0.30 * Math.sin(runtime.ambientSimSec * m.twinkleFreq + m.phase);
        const depthAlpha = 0.74 + 0.26 * m.depth;
        const alpha = clamp(
            basePeak * fade * calmScale * lifeEnv * shaftEnv * twinkle *
                depthAlpha * m.focusFade,
            0,
            maxAlpha,
        );
        if (alpha <= 0.01) continue;

        const r = pal.isDark
            ? ((1 - m.depth) * 3.4 + 3.2) * scale * m.radius *
                (1 + (boost - 1) * 0.25)
            : ((1 - m.depth) * 1.8 + 2.6) * scale * m.radius;

        if (pal.isDark) {
            ctx.save();
            ctx.globalCompositeOperation = "screen";
            ctx.beginPath();
            ctx.arc(m.x, m.y, r, 0, Math.PI * 2);
            fillRadialWash(ctx, m.x, m.y, 0.2, m.x, m.y, Math.max(1.5, r), [
                [0, `rgba(248,251,255,${alpha.toFixed(4)})`],
                [0.35, `rgba(216,232,255,${(alpha * 0.64).toFixed(4)})`],
                [0.70, `rgba(196,218,248,${(alpha * 0.18).toFixed(4)})`],
                [1, "rgba(196,218,248,0)"],
            ]);
            ctx.restore();
        } else {
            ctx.beginPath();
            ctx.arc(m.x, m.y, r, 0, Math.PI * 2);
            fillRadialWash(ctx, m.x, m.y, 0.2, m.x, m.y, Math.max(1.5, r), [
                [0, `rgba(244,202,114,${alpha.toFixed(4)})`],
                [0.38, `rgba(226,174,82,${(alpha * 0.72).toFixed(4)})`],
                [0.72, `rgba(226,174,82,${(alpha * 0.20).toFixed(4)})`],
                [1, "rgba(226,174,82,0)"],
            ]);
        }
    }
}
