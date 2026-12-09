import {
    clamp,
    computeBranchWorldPoints,
    createBounds,
    easeOutCubic,
    expandBounds,
    lerp,
} from "./physics.ts";
import type { BotanicalDryBrushProfile } from "./textures.ts";
import type {
    BotanicalPalette,
    BotanicalRuntimeState,
    BranchData,
    ConcreteBotanicalSpecies,
    Point2D,
    RockStroke,
    TintRole,
} from "./types.ts";

export type GradientStop = readonly [number, string];

export function fillRadialWash(
    ctx: CanvasRenderingContext2D,
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number,
    stops: readonly GradientStop[],
): void {
    const grad = ctx.createRadialGradient(x0, y0, r0, x1, y1, r1);
    for (const [offset, color] of stops) {
        grad.addColorStop(offset, color);
    }
    ctx.fillStyle = grad;
    ctx.fill();
}

export function traceRibbon(
    ctx: CanvasRenderingContext2D,
    upper: readonly Point2D[],
    lower: readonly Point2D[],
    beginPath = true,
): void {
    if (beginPath) ctx.beginPath();
    ctx.moveTo(upper[0].x, upper[0].y);
    for (let i = 1; i < upper.length; i++) {
        ctx.lineTo(upper[i].x, upper[i].y);
    }
    for (let i = lower.length - 1; i >= 0; i--) {
        ctx.lineTo(lower[i].x, lower[i].y);
    }
    ctx.closePath();
}

export function drawLeafStem(
    ctx: CanvasRenderingContext2D,
    stem: number,
    pal: BotanicalPalette,
    alpha: number,
    width: number,
    curveY = 0,
): void {
    ctx.beginPath();
    ctx.moveTo(0, 0);
    if (curveY !== 0) ctx.quadraticCurveTo(stem * 0.5, curveY, stem, 0);
    else ctx.lineTo(stem, 0);
    ctx.strokeStyle = pal.inkGrade("zhong", Math.min(1, alpha * 0.85));
    ctx.lineWidth = width;
    ctx.lineCap = "round";
    ctx.stroke();
}

export function drawRockBase(
    ctx: CanvasRenderingContext2D,
    rock: RockStroke,
    rawProgress: number,
    scale: number,
    pal: BotanicalPalette,
): void {
    const rp = easeOutCubic(
        clamp((rawProgress - rock.t0) / (rock.t1 - rock.t0), 0, 1),
    );
    if (rp <= 0.02 || rock.points.length < 3) return;
    const pts = rock.points;

    const bounds = createBounds();
    for (const pt of pts) expandBounds(bounds, pt.x, pt.y);
    const { minX, maxX, minY, maxY } = bounds;

    const traceSmoothRock = () => {
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) {
            const prev = pts[i - 1];
            const curr = pts[i];
            ctx.quadraticCurveTo(
                prev.x,
                prev.y,
                (prev.x + curr.x) * 0.5,
                (prev.y + curr.y) * 0.5,
            );
        }
        ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y);
        ctx.closePath();
    };

    // 1. 浑厚没骨石体晕染（偏心径向渐变：有顶无脚，石根化入画布；复杂壁纸下大幅收敛防脏）
    ctx.save();
    if (pal.photoStyle !== "gongbi-line") {
        traceSmoothRock();
        const focalX = lerp(minX, maxX, 0.42);
        const focalY = lerp(minY, maxY, 0.22);
        const rockR = Math.max(8, (maxX - minX) * 0.85);
        fillRadialWash(
            ctx,
            focalX,
            focalY,
            Math.max(1, rockR * 0.08),
            focalX,
            lerp(minY, maxY, 0.48),
            rockR,
            [
                [0, pal.inkGrade("zhong", (pal.isDark ? 0.26 : 0.36) * rp)],
                [0.55, pal.wash("sub", (pal.isDark ? 0.16 : 0.24) * rp)],
                [1, pal.inkGrade("qing", 0)],
            ],
        );
    }

    // 2. 破墨内层石腹体量
    ctx.save();
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    ctx.translate(cx + 3.2 * scale, cy + 2.4 * scale);
    ctx.scale(0.84, 0.80);
    ctx.translate(-cx, -cy);
    traceSmoothRock();
    const innerGrad = ctx.createLinearGradient(
        cx,
        minY,
        cx,
        Math.max(minY + 4, maxY),
    );
    innerGrad.addColorStop(
        0,
        pal.inkGrade("nong", (pal.isDark ? 0.20 : 0.26) * rp),
    );
    innerGrad.addColorStop(1, pal.inkGrade("qing", 0));
    ctx.fillStyle = innerGrad;
    ctx.fill();
    ctx.restore();

    // 3. 圆融披麻/折带飞白弧皴（沿石脊平滑样条采样，两头鼠尾尖收，零几何硬折线）
    const ridgePtsRaw = pts.slice(1, Math.min(pts.length, 5));
    if (ridgePtsRaw.length >= 3) {
        const samples = 18;
        const spine: Point2D[] = [];
        for (let i = 0; i <= samples; i++) {
            const u = (i / samples) * rp;
            const segF = u * (ridgePtsRaw.length - 1);
            const idx = Math.min(ridgePtsRaw.length - 2, Math.floor(segF));
            const localT = segF - idx;
            const p0 = idx === 0 ? ridgePtsRaw[0] : {
                x: (ridgePtsRaw[idx - 1].x + ridgePtsRaw[idx].x) * 0.5,
                y: (ridgePtsRaw[idx - 1].y + ridgePtsRaw[idx].y) * 0.5,
            };
            const p1 = ridgePtsRaw[idx];
            const p2 = idx + 1 === ridgePtsRaw.length - 1
                ? ridgePtsRaw[idx + 1]
                : {
                    x: (ridgePtsRaw[idx].x + ridgePtsRaw[idx + 1].x) * 0.5,
                    y: (ridgePtsRaw[idx].y + ridgePtsRaw[idx + 1].y) * 0.5,
                };
            const omt = 1 - localT;
            spine.push({
                x: omt * omt * p0.x + 2 * omt * localT * p1.x +
                    localT * localT * p2.x,
                y: omt * omt * p0.y + 2 * omt * localT * p1.y +
                    localT * localT * p2.y,
            });
        }
        const upper: Point2D[] = [];
        const lower: Point2D[] = [];
        const slitUp: Point2D[] = [];
        const slitLo: Point2D[] = [];
        for (let i = 0; i < spine.length; i++) {
            const p = spine[i];
            const next = spine[Math.min(spine.length - 1, i + 1)];
            const prev = spine[Math.max(0, i - 1)];
            const tang = Math.atan2(next.y - prev.y, next.x - prev.x);
            const nx = -Math.sin(tang);
            const ny = Math.cos(tang);
            const env = Math.sin((i / (spine.length - 1)) * Math.PI);
            const hw = (0.28 + 2.15 * env) * scale;
            upper.push({ x: p.x + nx * hw * 0.45, y: p.y + ny * hw * 0.45 });
            lower.push({ x: p.x - nx * hw, y: p.y - ny * hw });
            if (i >= 4 && i <= 14) {
                const sEnv = Math.sin(((i - 4) / 10) * Math.PI);
                const sr = Math.max(0.18, 0.42 * sEnv * scale);
                slitUp.push({
                    x: p.x - nx * hw * 0.25 + nx * sr,
                    y: p.y - ny * hw * 0.25 + ny * sr,
                });
                slitLo.push({
                    x: p.x - nx * hw * 0.25 - nx * sr,
                    y: p.y - ny * hw * 0.25 - ny * sr,
                });
            }
        }
        traceRibbon(ctx, upper, lower, true);
        if (slitUp.length >= 3) {
            traceRibbon(ctx, slitUp, slitLo, false);
        }
        ctx.fillStyle = pal.inkGrade("nong", (pal.isDark ? 0.38 : 0.62) * rp);
        ctx.fill("evenodd");
    }

    // 内部柔和弯曲的新月形淡墨石理弧影
    if (pts.length >= 5) {
        const c0 = {
            x: lerp(pts[2].x, pts[1].x, 0.35),
            y: lerp(pts[2].y, pts[1].y, 0.35) + 6 * scale,
        };
        const c1 = {
            x: lerp(pts[2].x, pts[0].x, 0.58),
            y: lerp(pts[2].y, pts[0].y, 0.52),
        };
        ctx.beginPath();
        ctx.moveTo(c0.x, c0.y);
        ctx.quadraticCurveTo(
            lerp(c0.x, c1.x, 0.5) - 5 * scale,
            lerp(c0.y, c1.y, 0.5) - 3 * scale,
            c1.x,
            c1.y,
        );
        ctx.quadraticCurveTo(
            lerp(c0.x, c1.x, 0.5) + 1.5 * scale,
            lerp(c0.y, c1.y, 0.5) + 2.5 * scale,
            c0.x,
            c0.y,
        );
        ctx.closePath();
        ctx.fillStyle = pal.inkGrade("zhong", (pal.isDark ? 0.22 : 0.34) * rp);
        ctx.fill();
    }

    // 4. 攒三聚五点苔：焦墨苔点与矿物赭绿点缀相生
    for (let mi = 0; mi < rock.mossDots.length; mi++) {
        const m = rock.mossDots[mi];
        ctx.beginPath();
        ctx.ellipse(m.x, m.y, m.rx, m.ry, m.rot, 0, Math.PI * 2);
        ctx.fillStyle = mi % 3 === 1
            ? pal.wash("sub", (pal.isDark ? 0.42 : 0.58) * rp)
            : pal.inkGrade("jiao", (pal.isDark ? 0.56 : 0.82) * rp);
        ctx.fill();
    }
    ctx.restore();
}

export function strokeGongbiOutline(
    ctx: CanvasRenderingContext2D,
    tint: TintRole,
    pal: BotanicalPalette,
    alpha: number,
    width = 0.72,
): void {
    if (pal.photoStyle !== "gongbi-line") return;
    ctx.save();
    ctx.strokeStyle = pal.isDark
        ? pal.goldDust(0.76 * alpha)
        : pal.stroke(tint === "ink" ? "ink" : tint, 0.72 * alpha);
    ctx.lineWidth = width;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke();
    ctx.restore();
}

export function strokeWaterline(
    ctx: CanvasRenderingContext2D,
    tint: TintRole,
    pal: BotanicalPalette,
    scale: number,
    alpha: number,
    span = 18,
): void {
    ctx.save();
    const gradSpan = Math.max(4, span * scale);
    const grad = ctx.createLinearGradient(
        0,
        0,
        gradSpan,
        gradSpan * 0.35,
    );
    grad.addColorStop(0, pal.waterline(tint, 0));
    grad.addColorStop(0.45, pal.waterline(tint, alpha * 0.45));
    grad.addColorStop(1, pal.waterline(tint, alpha));
    ctx.strokeStyle = grad;
    ctx.lineWidth = Math.max(0.36, 0.54 * scale);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke();
    ctx.restore();
}

export function evalBranchNominalHalfWidth(
    branch: BranchData,
    species: ConcreteBotanicalSpecies,
    u: number,
    wFactor = 1,
): number {
    const isPlum = species === "plum";
    const isFern = species === "fern";
    const isIronPlum = branch.brushStyle === "iron-plum";
    const isWoodyGnarl = branch.brushStyle === "woody-gnarl";
    const widthBoost = isPlum
        ? (branch.ghost
            ? 1.0
            : branch.midground
            ? 1.15
            : branch.parentRef && !branch.isContinuation
            ? 1.25
            : 1.48)
        : isFern
        ? (branch.ghost ? 0.92 : branch.midground ? 1.05 : 1.18)
        : (branch.ghost
            ? 1.45
            : branch.midground
            ? 1.15
            : branch.parentRef && !branch.isContinuation
            ? 1.25
            : 1.48);
    const cadenceAmp = isPlum
        ? (isIronPlum ? 0.30 : 0.24)
        : isFern
        ? 0.06
        : isIronPlum
        ? 0.18
        : isWoodyGnarl
        ? (species === "ginkgo" ? 0.23 : 0.20)
        : 0.12;
    const cadence = 1 +
        cadenceAmp * Math.sin(u * Math.PI * 4.5 + branch.phase * 2.1) *
            Math.sin(u * Math.PI);
    const tipTaper = branch.hasContinuation
        ? 1
        : isPlum
        ? (u > 0.78 ? lerp(1, 0.20, (u - 0.78) / 0.22) : 1)
        : (u > 0.84 ? lerp(1, 0.58, (u - 0.84) / 0.16) : 1);
    const flare = !isPlum && !isFern &&
            branch.parentRef !== null && !branch.isContinuation && u < 0.14
        ? 1 + 0.14 * Math.pow(1 - u / 0.14, 2)
        : 1;
    return Math.max(
        isPlum ? 0.25 : 0.24,
        lerp(branch.widthStart, branch.widthEnd, u) * widthBoost * cadence *
            tipTaper * (isPlum ? 1 : wFactor) * flare * 0.5,
    );
}

export function evalParentJunctionHalfWidth(
    branch: BranchData,
    species: ConcreteBotanicalSpecies,
): number | null {
    if (!branch.parentRef) return null;
    const parent = branch.parentRef.branch;
    const total = Math.max(1, parent.points.length - 1);
    const parentU = clamp(branch.parentRef.idx / total, 0, 1);
    const parentWFactor = parent.points[branch.parentRef.idx]?.wFactor ?? 1;
    const rawParentHw = evalBranchNominalHalfWidth(
        parent,
        species,
        parentU,
        parentWFactor,
    );
    if (
        species === "fern" || !parent.parentRef || parent.isContinuation
    ) {
        return rawParentHw;
    }
    const grandHw = evalParentJunctionHalfWidth(parent, species);
    if (grandHw === null) return rawParentHw;
    const parentStart = evalBranchNominalHalfWidth(
        parent,
        species,
        0,
        parent.points[0]?.wFactor ?? 1,
    );
    const parentScale = parentStart > grandHw * 0.82
        ? (grandHw * 0.82) / parentStart
        : 1;
    return Math.max(species === "plum" ? 0.25 : 0.24, rawParentHw * parentScale);
}

export function evalBranchJunctionScale(
    branch: BranchData,
    species: ConcreteBotanicalSpecies,
): number {
    if (
        species === "fern" ||
        branch.parentRef === null ||
        branch.isContinuation
    ) {
        return 1;
    }
    const parentHw = evalParentJunctionHalfWidth(branch, species);
    if (parentHw === null) return 1;
    const rawStartHw = evalBranchNominalHalfWidth(
        branch,
        species,
        0,
        branch.points[0]?.wFactor ?? 1,
    );
    return rawStartHw > parentHw * 0.82
        ? (parentHw * 0.82) / rawStartHw
        : 1;
}

export function evalBranchRenderedHalfWidth(
    branch: BranchData,
    species: ConcreteBotanicalSpecies,
    u: number,
    wFactor = 1,
): number {
    const raw = evalBranchNominalHalfWidth(branch, species, u, wFactor);
    const jScale = evalBranchJunctionScale(branch, species);
    return Math.max(species === "plum" ? 0.25 : 0.24, raw * jScale);
}

export function evalSafeBranchEmbed(
    s0Hw: number,
    parentHw: number | null,
    scale: number,
): number {
    if (parentHw === null) return 0;
    const maxSafeEmbed = Math.max(0, parentHw - s0Hw * 0.92);
    return Math.min(1.4 * scale, s0Hw * 0.32, maxSafeEmbed * 0.72);
}

function drawClassicPlumBranch(
    ctx: CanvasRenderingContext2D,
    branch: BranchData,
    rawProgress: number,
    timeSec: number,
    reducedMotion: boolean,
    windCalm: number,
    scale: number,
    frameSeq: number,
    pal: BotanicalPalette,
    breezeImpulse = 0,
    runtime?: BotanicalRuntimeState,
    suppressLegacyFeibai = false,
): void {
    const bp = easeOutCubic(
        clamp((rawProgress - branch.t0) / (branch.t1 - branch.t0), 0, 1),
    );
    if (bp <= 0.005) return;

    const pts = branch.points;
    const worldPts = computeBranchWorldPoints(
        branch,
        timeSec,
        reducedMotion,
        windCalm,
        scale,
        frameSeq,
        breezeImpulse,
        runtime,
    );
    const totalSegs = pts.length - 1;
    const maxFloat = bp * totalSegs;
    const maxIdx = Math.floor(maxFloat);
    const frac = maxFloat - maxIdx;
    const layerA = branch.ghost ? 0.15 : branch.midground ? 0.45 : 1.0;
    const parentHw = branch.parentRef !== null && !branch.isContinuation
        ? evalParentJunctionHalfWidth(branch, "plum")
        : null;
    const junctionScale = evalBranchJunctionScale(branch, "plum");

    const calcHalfWidth = (u: number): number =>
        Math.max(
            0.25,
            evalBranchNominalHalfWidth(branch, "plum", u) * junctionScale,
        );

    const spine: Array<
        { x: number; y: number; angle: number; hw: number; u: number }
    > = [];
    for (let i = 0; i <= maxIdx; i++) {
        const wp = worldPts[i];
        const u = i / totalSegs;
        spine.push({
            x: wp.x,
            y: wp.y,
            angle: wp.angle,
            hw: calcHalfWidth(u),
            u,
        });
    }
    if (maxIdx < totalSegs && frac > 0.01) {
        const pA = worldPts[maxIdx];
        const pB = worldPts[maxIdx + 1];
        const u = (maxIdx + frac) / totalSegs;
        spine.push({
            x: lerp(pA.x, pB.x, frac),
            y: lerp(pA.y, pB.y, frac),
            angle: lerp(pA.angle, pB.angle, frac),
            hw: calcHalfWidth(u),
            u,
        });
    }
    if (spine.length < 2) return;

    // 非续接侧枝起点安全内嵌母干，数学保证绝不捅穿母干背面
    if (branch.parentRef !== null && !branch.isContinuation) {
        const s0 = spine[0];
        const embed = evalSafeBranchEmbed(s0.hw, parentHw, scale);
        if (embed > 0) {
            s0.x -= Math.cos(s0.angle) * embed;
            s0.y -= Math.sin(s0.angle) * embed;
        }
    }

    // Layer A: Classic wet-ink bleed on Xuan paper
    if (
        !branch.ghost && !branch.midground &&
        pal.photoStyle !== "gongbi-line"
    ) {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(spine[0].x, spine[0].y);
        for (let i = 1; i < spine.length; i++) {
            ctx.lineTo(spine[i].x, spine[i].y);
        }
        ctx.strokeStyle = pal.wash("ink", 0.30);
        ctx.lineWidth = Math.max(
            1.2,
            (branch.widthStart + branch.widthEnd) * 0.68 + 2.1 * scale,
        );
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.stroke();
        ctx.restore();
    }

    const leftEdge: Point2D[] = [];
    const rightEdge: Point2D[] = [];
    for (const p of spine) {
        const nx = -Math.sin(p.angle);
        const ny = Math.cos(p.angle);
        leftEdge.push({ x: p.x + nx * p.hw, y: p.y + ny * p.hw });
        rightEdge.push({ x: p.x - nx * p.hw, y: p.y - ny * p.hw });
    }

    // Layer B: Expressive sumi-ink iron-plum body + evenodd dry-brush feibai slits
    ctx.beginPath();
    ctx.moveTo(leftEdge[0].x, leftEdge[0].y);
    for (let i = 1; i < leftEdge.length; i++) {
        ctx.lineTo(leftEdge[i].x, leftEdge[i].y);
    }
    const tip = spine[spine.length - 1];
    ctx.arc(
        tip.x,
        tip.y,
        tip.hw,
        tip.angle + Math.PI * 0.5,
        tip.angle - Math.PI * 0.5,
        true,
    );
    for (let i = rightEdge.length - 1; i >= 0; i--) {
        ctx.lineTo(rightEdge[i].x, rightEdge[i].y);
    }
    const start = spine[0];
    ctx.arc(
        start.x,
        start.y,
        start.hw,
        start.angle - Math.PI * 0.5,
        start.angle + Math.PI * 0.5,
        true,
    );
    ctx.closePath();

    const allowFeibai = !suppressLegacyFeibai &&
        !branch.ghost &&
        !branch.midground &&
        spine.length > 8 &&
        branch.widthStart > 1.65 * scale;
    if (allowFeibai) {
        const slits = branch.widthStart >= 4.2 * scale
            ? [
                { u0: 0.14, u1: 0.39, off: -0.26 },
                { u0: 0.42, u1: 0.72, off: 0.22 },
                { u0: 0.64, u1: 0.88, off: -0.14 },
            ]
            : [
                { u0: 0.18, u1: 0.44, off: -0.24 },
                { u0: 0.50, u1: 0.78, off: 0.20 },
            ];
        for (const sl of slits) {
            const seg = spine.filter((p) => p.u >= sl.u0 && p.u <= sl.u1);
            if (seg.length < 4) continue;
            const sUp: Point2D[] = [];
            const sLo: Point2D[] = [];
            for (let i = 0; i < seg.length; i++) {
                const p = seg[i];
                const env = Math.sin((i / (seg.length - 1)) * Math.PI);
                const nx = -Math.sin(p.angle);
                const ny = Math.cos(p.angle);
                const cx = p.x + nx * p.hw * sl.off;
                const cy = p.y + ny * p.hw * sl.off;
                const sr = Math.max(0.22, p.hw * 0.17 * env);
                sUp.push({ x: cx - nx * sr, y: cy - ny * sr });
                sLo.push({ x: cx + nx * sr, y: cy + ny * sr });
            }
            traceRibbon(ctx, sUp, sLo, false);
        }
    }

    const isWoodyHero = !branch.ghost && !branch.midground;
    ctx.fillStyle = isWoodyHero
        ? pal.inkGrade("nong", 0.86 * layerA)
        : pal.stroke("ink", layerA);
    ctx.fill(allowFeibai ? "evenodd" : "nonzero");

    // 老辣古木：轻染苍古赭石皮色 + 背光侧破墨焦墨重脊
    if (isWoodyHero && branch.widthStart >= 3.8 * scale && spine.length > 5) {
        ctx.fillStyle = pal.wash("sub", 0.22 * layerA);
        ctx.fill(allowFeibai ? "evenodd" : "nonzero");

        const spineL: Point2D[] = [];
        const spineR: Point2D[] = [];
        for (const p of spine) {
            const nx = -Math.sin(p.angle);
            const ny = Math.cos(p.angle);
            const cx = p.x - nx * p.hw * 0.30;
            const cy = p.y - ny * p.hw * 0.30;
            const rHw = Math.max(0.25, p.hw * 0.42);
            spineL.push({ x: cx + nx * rHw, y: cy + ny * rHw });
            spineR.push({ x: cx - nx * rHw, y: cy - ny * rHw });
        }
        traceRibbon(ctx, spineL, spineR, true);
        ctx.fillStyle = pal.inkGrade("jiao", 0.94 * layerA);
        ctx.fill();
    }

    // 木本粗枝腋角极轻暗墨折痕（续接段与细梢严禁画黑豆焊点）
    if (
        branch.parentRef !== null &&
        !branch.isContinuation &&
        !branch.ghost &&
        parentHw !== null &&
        parentHw >= 2.2 * scale &&
        spine.length > 2 &&
        spine[0].hw >= 1.1 * scale
    ) {
        const s0 = spine[0];
        ctx.save();
        ctx.beginPath();
        ctx.ellipse(
            s0.x + Math.cos(s0.angle) * s0.hw * 0.35,
            s0.y + Math.sin(s0.angle) * s0.hw * 0.35,
            Math.max(0.6, s0.hw * 0.48),
            Math.max(0.35, s0.hw * 0.34),
            s0.angle,
            0,
            Math.PI * 2,
        );
        ctx.fillStyle = pal.inkGrade("jiao", 0.32 * layerA);
        ctx.fill();
        ctx.restore();
    }

    // Horizontal moss dots (taidian) along main branch turns
    if (
        !branch.ghost &&
        !branch.midground &&
        branch.widthStart > 1.8 * scale &&
        spine.length > 6
    ) {
        const knotTargets = [0.24, 0.46, 0.68, 0.82];
        ctx.fillStyle = pal.inkGrade("jiao", 0.86);
        for (let k = 0; k < knotTargets.length; k++) {
            const targetU = knotTargets[k];
            if (bp < targetU + 0.05) continue;
            const idx = Math.min(
                spine.length - 1,
                Math.floor(targetU * totalSegs),
            );
            const kp = spine[idx];
            const side = (k + Math.round(branch.phase * 2)) % 2 === 0 ? 1 : -1;
            const nx = -Math.sin(kp.angle) * side;
            const ny = Math.cos(kp.angle) * side;
            ctx.beginPath();
            ctx.ellipse(
                kp.x + nx * kp.hw * 0.92,
                kp.y + ny * kp.hw * 0.92,
                Math.max(1.1, kp.hw * 0.68),
                Math.max(0.65, kp.hw * 0.36),
                kp.angle + 0.35 * side,
                0,
                Math.PI * 2,
            );
            ctx.fill();
        }
    }

    // Sculpted winter snow cushions on upper edge of plum branches
    if (branch.snowCushions && !branch.ghost && spine.length > 8) {
        ctx.save();
        for (let i = 3; i < spine.length - 5; i += 6) {
            const p0 = spine[i];
            const p1 = spine[i + 2];
            const p2 = spine[i + 3];
            const nx = -Math.sin(p1.angle);
            const ny = Math.cos(p1.angle);
            const sign = ny < 0 ? 1 : -1;
            const lift = p1.hw + 2.2 * scale;
            const ax = p0.x + nx * sign * p0.hw * 0.82;
            const ay = p0.y + ny * sign * p0.hw * 0.82;
            const bx = p2.x + nx * sign * p2.hw * 0.82;
            const by = p2.y + ny * sign * p2.hw * 0.82;
            const cx = p1.x + nx * sign * lift;
            const cy = p1.y + ny * sign * lift - 1.2 * scale;
            ctx.beginPath();
            ctx.moveTo(ax, ay);
            ctx.quadraticCurveTo(cx, cy, bx, by);
            ctx.quadraticCurveTo(p1.x, p1.y, ax, ay);
            ctx.closePath();
            ctx.fillStyle = pal.luminous(pal.isDark ? 0.52 : 0.90);
            ctx.fill();
            ctx.strokeStyle = pal.inkGrade("dan", pal.isDark ? 0.22 : 0.35);
            ctx.lineWidth = Math.max(0.45, 0.55 * scale);
            ctx.stroke();
        }
        ctx.restore();
    }

    if (
        !reducedMotion && !branch.ghost && !branch.midground && bp > 0.02 &&
        bp < 0.98
    ) {
        const tipFade = Math.sin(bp * Math.PI);
        ctx.beginPath();
        ctx.arc(tip.x, tip.y, 2.6, 0, Math.PI * 2);
        ctx.fillStyle = pal.stroke("accent", 0.85 * tipFade);
        ctx.fill();
    }
}

export function drawTaperedBranch(
    ctx: CanvasRenderingContext2D,
    branch: BranchData,
    species: ConcreteBotanicalSpecies,
    rawProgress: number,
    timeSec: number,
    reducedMotion: boolean,
    windCalm: number,
    scale: number,
    frameSeq: number,
    pal: BotanicalPalette,
    breezeImpulse = 0,
    runtime?: BotanicalRuntimeState,
    suppressLegacyFeibai = false,
): void {
    if (species === "plum") {
        drawClassicPlumBranch(
            ctx,
            branch,
            rawProgress,
            timeSec,
            reducedMotion,
            windCalm,
            scale,
            frameSeq,
            pal,
            breezeImpulse,
            runtime,
            suppressLegacyFeibai,
        );
        return;
    }
    const bp = easeOutCubic(
        clamp((rawProgress - branch.t0) / (branch.t1 - branch.t0), 0, 1),
    );
    if (bp <= 0.005) return;

    const pts = branch.points;
    const worldPts = computeBranchWorldPoints(
        branch,
        timeSec,
        reducedMotion,
        windCalm,
        scale,
        frameSeq,
        breezeImpulse,
        runtime,
    );
    const totalSegs = pts.length - 1;
    const maxFloat = bp * totalSegs;
    const maxIdx = Math.floor(maxFloat);
    const frac = maxFloat - maxIdx;
    const layerA = branch.ghost ? 0.15 : branch.midground ? 0.45 : 1.0;
    const isFern = species === "fern";
    const isIronPlum = branch.brushStyle === "iron-plum";
    const isWoodyGnarl = branch.brushStyle === "woody-gnarl";
    const parentHw = !isFern && branch.parentRef !== null &&
            !branch.isContinuation
        ? evalParentJunctionHalfWidth(branch, species)
        : null;
    const junctionScale = evalBranchJunctionScale(branch, species);

    const calcHalfWidth = (u: number, wFactor: number): number =>
        Math.max(
            0.24,
            evalBranchNominalHalfWidth(branch, species, u, wFactor) *
                junctionScale,
        );

    const spine: Array<{
        x: number;
        y: number;
        angle: number;
        hw: number;
        u: number;
        edgeL: number;
        edgeR: number;
    }> = [];
    for (let i = 0; i <= maxIdx; i++) {
        const wp = worldPts[i];
        const src = pts[i];
        const u = i / totalSegs;
        spine.push({
            x: wp.x,
            y: wp.y,
            angle: wp.angle,
            hw: calcHalfWidth(u, src.wFactor ?? 1),
            u,
            edgeL: src.edgeL ?? 0,
            edgeR: src.edgeR ?? 0,
        });
    }
    if (maxIdx < totalSegs && frac > 0.01) {
        const pA = worldPts[maxIdx];
        const pB = worldPts[maxIdx + 1];
        const sA = pts[maxIdx];
        const sB = pts[maxIdx + 1];
        const u = (maxIdx + frac) / totalSegs;
        const wf = lerp(sA.wFactor ?? 1, sB.wFactor ?? 1, frac);
        spine.push({
            x: lerp(pA.x, pB.x, frac),
            y: lerp(pA.y, pB.y, frac),
            angle: lerp(pA.angle, pB.angle, frac),
            hw: calcHalfWidth(u, wf),
            u,
            edgeL: lerp(sA.edgeL ?? 0, sB.edgeL ?? 0, frac),
            edgeR: lerp(sA.edgeR ?? 0, sB.edgeR ?? 0, frac),
        });
    }
    if (spine.length < 2) return;

    // 曲率联动提按笔压（转折处按笔微厚沉实、顺直段微提劲瘦）
    if (!isFern && !branch.ghost && !branch.midground && spine.length > 3) {
        for (let i = 1; i < spine.length - 1; i++) {
            let dA = Math.abs(spine[i + 1].angle - spine[i - 1].angle);
            if (dA > Math.PI) dA = Math.PI * 2 - dA;
            const turn = clamp(dA, 0, 0.45);
            const pressure = lerp(0.95, 1.14, clamp(turn / 0.30, 0, 1));
            spine[i].hw = Math.max(0.24, spine[i].hw * pressure);
        }
    }

    // 非续接侧枝起点安全内嵌母干树皮，数学保证绝不捅穿母干背面
    if (branch.parentRef !== null && !branch.isContinuation && !isFern) {
        const s0 = spine[0];
        const embed = evalSafeBranchEmbed(s0.hw, parentHw, scale);
        if (embed > 0) {
            s0.x -= Math.cos(s0.angle) * embed;
            s0.y -= Math.sin(s0.angle) * embed;
        }
    }

    // Layer 1: 随形渐细湿墨宣纸微渗（粗根浑厚、细梢锋利不发糊）
    if (
        !branch.ghost && !branch.midground &&
        pal.photoStyle !== "gongbi-line"
    ) {
        const bleedL: Point2D[] = [];
        const bleedR: Point2D[] = [];
        for (const p of spine) {
            const nx = -Math.sin(p.angle);
            const ny = Math.cos(p.angle);
            const bhw = p.hw * (isFern ? 1.14 : 1.24) +
                (isFern ? 0.25 : 0.42) * scale;
            bleedL.push({ x: p.x + nx * bhw, y: p.y + ny * bhw });
            bleedR.push({ x: p.x - nx * bhw, y: p.y - ny * bhw });
        }
        traceRibbon(ctx, bleedL, bleedR, true);
        ctx.fillStyle = pal.wash("ink", isFern ? 0.08 : 0.13);
        ctx.fill();
    }

    // Layer 2: 不对称宣纸涩边主干 + 根浓梢清墨阶渐变
    const roughAmp = isFern
        ? 0.04
        : isIronPlum
        ? 0.18
        : isWoodyGnarl
        ? 0.16
        : 0.12;
    const leftEdge: Point2D[] = [];
    const rightEdge: Point2D[] = [];
    for (const p of spine) {
        const nx = -Math.sin(p.angle);
        const ny = Math.cos(p.angle);
        const roughScale = Math.min(1, p.hw / Math.max(0.5, 1.4 * scale)) *
            roughAmp;
        const hwL = Math.max(0.18, p.hw * (1 + p.edgeL * roughScale));
        const hwR = Math.max(0.18, p.hw * (1 + p.edgeR * roughScale));
        leftEdge.push({ x: p.x + nx * hwL, y: p.y + ny * hwL });
        rightEdge.push({ x: p.x - nx * hwR, y: p.y - ny * hwR });
    }

    ctx.beginPath();
    ctx.moveTo(leftEdge[0].x, leftEdge[0].y);
    for (let i = 1; i < leftEdge.length; i++) {
        ctx.lineTo(leftEdge[i].x, leftEdge[i].y);
    }
    const tip = spine[spine.length - 1];
    ctx.arc(
        tip.x,
        tip.y,
        tip.hw,
        tip.angle + Math.PI * 0.5,
        tip.angle - Math.PI * 0.5,
        true,
    );
    for (let i = rightEdge.length - 1; i >= 0; i--) {
        ctx.lineTo(rightEdge[i].x, rightEdge[i].y);
    }
    const start = spine[0];
    ctx.arc(
        start.x,
        start.y,
        start.hw,
        start.angle - Math.PI * 0.5,
        start.angle + Math.PI * 0.5,
        true,
    );
    ctx.closePath();

    const isWoodyHero = !isFern &&
        !branch.ghost &&
        !branch.midground;
    // 银杏与丹枫粗主干（>=3.8*scale）借鉴寒梅干笔飞白透白，细枝与柔茎绝不挖白
    const allowGnarlFeibai = !suppressLegacyFeibai &&
        isWoodyHero &&
        isWoodyGnarl &&
        branch.widthStart >= 3.8 * scale &&
        spine.length > 10;
    if (allowGnarlFeibai) {
        const slits = species === "ginkgo"
            ? [
                { u0: 0.10, u1: 0.34, off: -0.24 },
                { u0: 0.38, u1: 0.64, off: 0.20 },
            ]
            : branch.hasContinuation
            ? [
                { u0: 0.14, u1: 0.46, off: -0.24 },
                { u0: 0.50, u1: 0.82, off: 0.18 },
            ]
            : [
                { u0: 0.12, u1: 0.38, off: -0.24 },
                { u0: 0.42, u1: 0.68, off: 0.20 },
            ];
        const slitRatio = species === "ginkgo" ? 0.145 : 0.125;
        for (const sl of slits) {
            const seg = spine.filter((p) => p.u >= sl.u0 && p.u <= sl.u1);
            if (seg.length < 4) continue;
            const sUp: Point2D[] = [];
            const sLo: Point2D[] = [];
            for (let i = 0; i < seg.length; i++) {
                const p = seg[i];
                const env = Math.sin((i / (seg.length - 1)) * Math.PI);
                const nx = -Math.sin(p.angle);
                const ny = Math.cos(p.angle);
                const cx = p.x + nx * p.hw * sl.off;
                const cy = p.y + ny * p.hw * sl.off;
                const sr = Math.max(
                    0.20,
                    p.hw * slitRatio * env * (1 + p.edgeL * 0.22),
                );
                sUp.push({ x: cx - nx * sr, y: cy - ny * sr });
                sLo.push({ x: cx + nx * sr, y: cy + ny * sr });
            }
            traceRibbon(ctx, sUp, sLo, false);
        }
    }

    if (branch.ghost) {
        ctx.fillStyle = pal.wash("ink", isFern ? 0.13 : 0.15);
    } else if (isFern) {
        ctx.fillStyle = pal.stroke(
            "sub",
            (branch.midground ? 0.55 : 0.82) * layerA,
        );
    } else if (
        isWoodyHero &&
        Math.hypot(tip.x - start.x, tip.y - start.y) >= 2
    ) {
        const inkGrad = ctx.createLinearGradient(
            start.x,
            start.y,
            tip.x,
            tip.y,
        );
        inkGrad.addColorStop(0, pal.inkGrade("nong", 0.90 * layerA));
        inkGrad.addColorStop(
            0.55,
            pal.inkGrade("zhong", (branch.hasContinuation ? 0.88 : 0.82) * layerA),
        );
        inkGrad.addColorStop(
            1,
            branch.hasContinuation
                ? pal.inkGrade("nong", 0.88 * layerA)
                : pal.inkGrade("zhong", 0.68 * layerA),
        );
        ctx.fillStyle = inkGrad;
    } else {
        ctx.fillStyle = isWoodyHero
            ? pal.inkGrade("nong", 0.86 * layerA)
            : pal.stroke("ink", layerA);
    }
    ctx.fill(allowGnarlFeibai ? "evenodd" : "nonzero");

    // 翠蕨叶轴中心松烟暗脉（青竹主轴叠中心细脉，柔润不似黑钢丝）
    if (isFern && !branch.ghost && spine.length > 3) {
        const coreL: Point2D[] = [];
        const coreR: Point2D[] = [];
        for (const p of spine) {
            const nx = -Math.sin(p.angle);
            const ny = Math.cos(p.angle);
            const chw = Math.max(0.16, p.hw * 0.42);
            coreL.push({ x: p.x + nx * chw, y: p.y + ny * chw });
            coreR.push({ x: p.x - nx * chw, y: p.y - ny * chw });
        }
        traceRibbon(ctx, coreL, coreR, true);
        ctx.fillStyle = pal.inkGrade("zhong", 0.40 * layerA);
        ctx.fill();
    }

    // Layer 3: 苍古树皮暖灰底韵 + 背光焦墨重脊 + 侧锋干擦纤维丝
    if (isWoodyHero && branch.widthStart >= 3.0 * scale && spine.length > 6) {
        ctx.fillStyle = pal.wash(
            "sub",
            (allowGnarlFeibai ? 0.20 : 0.18) * layerA,
        );
        ctx.fill(allowGnarlFeibai ? "evenodd" : "nonzero");

        // 背光下侧焦墨重脊（粗老银杏/丹枫强化焦墨骨力，续接段延伸至末端保持墨色无缝）
        const ridgeRatio = allowGnarlFeibai ? 0.38 : 0.34;
        const ridgeAlpha = allowGnarlFeibai
            ? (species === "ginkgo" ? 0.88 : 0.84)
            : 0.72;
        const spineL: Point2D[] = [];
        const spineR: Point2D[] = [];
        for (const p of spine) {
            if (!branch.hasContinuation && p.u > 0.88) break;
            const tipFade = branch.hasContinuation
                ? 1
                : (p.u > 0.68 ? lerp(1, 0, (p.u - 0.68) / 0.20) : 1);
            const nx = -Math.sin(p.angle);
            const ny = Math.cos(p.angle);
            const cx = p.x - nx * p.hw * (0.28 - p.edgeR * 0.06);
            const cy = p.y - ny * p.hw * (0.28 - p.edgeR * 0.06);
            const rHw = Math.max(0.18, p.hw * ridgeRatio * tipFade);
            spineL.push({ x: cx + nx * rHw, y: cy + ny * rHw });
            spineR.push({ x: cx - nx * rHw, y: cy - ny * rHw });
        }
        if (spineL.length >= 3) {
            traceRibbon(ctx, spineL, spineR, true);
            ctx.fillStyle = pal.inkGrade("jiao", ridgeAlpha * layerA);
            ctx.fill();
        }

        // 侧锋枯笔纤维叠擦（3 股错位暗墨细丝，替代白色挖洞，营造真实木纹枯润）
        const phaseShift = ((branch.phase * 0.13) % 0.08) - 0.04;
        const bristles = [
            { u0: 0.08, u1: 0.42 + phaseShift, off: 0.28, a: 0.46 },
            { u0: 0.30 + phaseShift, u1: 0.68, off: -0.08, a: 0.40 },
            { u0: 0.54, u1: 0.84 + phaseShift, off: 0.18, a: 0.36 },
        ];
        for (const br of bristles) {
            const seg = spine.filter((p) => p.u >= br.u0 && p.u <= br.u1);
            if (seg.length < 4) continue;
            const fUp: Point2D[] = [];
            const fLo: Point2D[] = [];
            for (let i = 0; i < seg.length; i++) {
                const p = seg[i];
                const env = Math.sin((i / (seg.length - 1)) * Math.PI);
                const nx = -Math.sin(p.angle);
                const ny = Math.cos(p.angle);
                const drift = br.off + p.edgeL * 0.10;
                const cx = p.x + nx * p.hw * drift;
                const cy = p.y + ny * p.hw * drift;
                const fw = Math.max(0.16, p.hw * 0.15 * env);
                fUp.push({ x: cx + nx * fw, y: cy + ny * fw });
                fLo.push({ x: cx - nx * fw, y: cy - ny * fw });
            }
            traceRibbon(ctx, fUp, fLo, true);
            ctx.fillStyle = pal.inkGrade("jiao", br.a * layerA);
            ctx.fill();
        }
    }

    // Layer 4a: 粗木本侧枝腋角极轻暗墨折痕（细梢与续接段严禁画黑豆焊点）
    if (
        branch.parentRef !== null &&
        !branch.isContinuation &&
        !branch.ghost &&
        !isFern &&
        parentHw !== null &&
        parentHw >= 2.0 * scale &&
        spine.length > 2 &&
        spine[0].hw >= 1.1 * scale
    ) {
        const s0 = spine[0];
        ctx.save();
        ctx.beginPath();
        ctx.ellipse(
            s0.x + Math.cos(s0.angle) * s0.hw * 0.35,
            s0.y + Math.sin(s0.angle) * s0.hw * 0.35,
            Math.max(0.55, s0.hw * 0.42),
            Math.max(0.32, s0.hw * 0.24),
            s0.angle,
            0,
            Math.PI * 2,
        );
        ctx.fillStyle = pal.inkGrade("jiao", 0.24 * layerA);
        ctx.fill();
        ctx.restore();
    }

    // Layer 4b: 攒三聚五不规则碎苔（仅粗老主干 1–2 处聚散，告别等距 4 颗铆钉）
    if (
        !isFern &&
        !branch.ghost &&
        !branch.midground &&
        branch.widthStart >= 3.6 * scale &&
        spine.length > 10
    ) {
        const groups = [
            { u: 0.26 + ((branch.phase * 0.05) % 0.05), side: 1 },
            { u: 0.56 - ((branch.phase * 0.04) % 0.05), side: -1 },
        ];
        ctx.fillStyle = pal.inkGrade("jiao", 0.74 * layerA);
        for (const grp of groups) {
            if (bp < grp.u + 0.06) continue;
            const baseIdx = Math.min(
                spine.length - 2,
                Math.max(1, Math.floor(grp.u * totalSegs)),
            );
            for (let m = 0; m < 2; m++) {
                const idx = Math.min(spine.length - 1, baseIdx + m * 2);
                const kp = spine[idx];
                const nx = -Math.sin(kp.angle) * grp.side;
                const ny = Math.cos(kp.angle) * grp.side;
                const rx = (m === 0 ? 1.15 : 0.72) * scale;
                const ry = (m === 0 ? 0.62 : 0.42) * scale;
                ctx.beginPath();
                ctx.ellipse(
                    kp.x + nx * (kp.hw * 0.62),
                    kp.y + ny * (kp.hw * 0.62),
                    rx,
                    ry,
                    kp.angle + (m === 0 ? 0.28 : -0.22) * grp.side,
                    0,
                    Math.PI * 2,
                );
                ctx.fill();
            }
        }
    }

    // 枝背无框自然薄雪（仅在平缓向上枝段非等距轻落，底边锚定上外缘绝不挖进树干内部）
    if (branch.snowCushions && !branch.ghost && spine.length > 8) {
        ctx.save();
        for (let i = 3, count = 0; i < spine.length - 5 && count < 3; i += 7 + (i % 3) * 2) {
            const p0 = spine[i];
            const p1 = spine[i + 2];
            const p2 = spine[i + 3];
            if (Math.abs(Math.sin(p1.angle)) >= 0.54) continue;
            count++;
            const nx = -Math.sin(p1.angle);
            const ny = Math.cos(p1.angle);
            const sign = ny < 0 ? 1 : -1;
            const baseX = p1.x + nx * sign * p1.hw * 0.84;
            const baseY = p1.y + ny * sign * p1.hw * 0.84;
            const lift = p1.hw + 1.9 * scale;
            const ax = p0.x + nx * sign * p0.hw * 0.86;
            const ay = p0.y + ny * sign * p0.hw * 0.86;
            const bx = p2.x + nx * sign * p2.hw * 0.86;
            const by = p2.y + ny * sign * p2.hw * 0.86;
            const cx = p1.x + nx * sign * lift;
            const cy = p1.y + ny * sign * lift - 0.8 * scale;
            if (!pal.isDark) {
                ctx.beginPath();
                ctx.moveTo(ax, ay);
                ctx.quadraticCurveTo(cx, cy + 0.6 * scale, bx, by);
                ctx.quadraticCurveTo(baseX, baseY + 0.4 * scale, ax, ay);
                ctx.closePath();
                ctx.fillStyle = pal.wash("sub", 0.18);
                ctx.fill();
            }
            ctx.beginPath();
            ctx.moveTo(ax, ay);
            ctx.quadraticCurveTo(cx, cy, bx, by);
            ctx.quadraticCurveTo(baseX, baseY, ax, ay);
            ctx.closePath();
            ctx.fillStyle = pal.luminous(pal.isDark ? 0.56 : 0.92);
            ctx.fill();
        }
        ctx.restore();
    }

    if (
        !reducedMotion && !branch.ghost && !branch.midground && bp > 0.02 &&
        bp < 0.98
    ) {
        const tipFade = Math.sin(bp * Math.PI);
        ctx.beginPath();
        ctx.arc(tip.x, tip.y, 2.6, 0, Math.PI * 2);
        ctx.fillStyle = pal.stroke("accent", 0.85 * tipFade);
        ctx.fill();
    }
}

function createFallbackDryBrushProfile(): BotanicalDryBrushProfile {
    const tracks = 8;
    const samples = 256;
    const data = new Uint8Array(tracks * samples);
    for (let t = 0; t < tracks; t++) {
        const freqA = 3 + (t % 4) * 1.7;
        const freqB = 9 + ((t * 3) % 5) * 2.3;
        const phase = t * 1.37;
        for (let i = 0; i < samples; i++) {
            const u = i / samples;
            const wave = 0.52 +
                0.34 * Math.sin(u * Math.PI * 2 * freqA + phase) +
                0.24 * Math.cos(u * Math.PI * 2 * freqB - phase * 1.4);
            const clamped = clamp(wave, 0, 1);
            data[t * samples + i] = Math.round(clamped * clamped * (3 - 2 * clamped) * 255);
        }
    }
    return { tracks, samples, data };
}

const DEFAULT_DRY_BRUSH_PROFILE: BotanicalDryBrushProfile =
    createFallbackDryBrushProfile();

/**
 * Applies spine-space (u, v) anchored dry-brush bark drag (source-atop) and
 * split-bristle transparent feibai (destination-out) onto an offscreen branch scratch buffer.
 * Never call directly on the main canvas.
 */
export function applyBranchDryBrushStrokes(
    ctx: CanvasRenderingContext2D,
    branch: BranchData,
    species: ConcreteBotanicalSpecies,
    rawProgress: number,
    timeSec: number,
    reducedMotion: boolean,
    windCalm: number,
    scale: number,
    frameSeq: number,
    pal: BotanicalPalette,
    breezeImpulse = 0,
    runtime?: BotanicalRuntimeState,
    profile?: BotanicalDryBrushProfile | null,
): void {
    if (
        branch.ghost ||
        branch.midground ||
        species === "fern" ||
        branch.widthStart < 3.6 * scale
    ) {
        return;
    }
    const bp = easeOutCubic(
        clamp((rawProgress - branch.t0) / (branch.t1 - branch.t0), 0, 1),
    );
    if (bp <= 0.12) return;

    const pts = branch.points;
    const worldPts = computeBranchWorldPoints(
        branch,
        timeSec,
        reducedMotion,
        windCalm,
        scale,
        frameSeq,
        breezeImpulse,
        runtime,
    );
    const totalSegs = pts.length - 1;
    const maxIdx = Math.floor(bp * totalSegs);
    if (maxIdx < 7) return;

    const isPlum = species === "plum";
    const isIronPlum = branch.brushStyle === "iron-plum";
    const isWoodyGnarl = branch.brushStyle === "woody-gnarl";
    const widthBoost = branch.parentRef && !branch.isContinuation ? 1.25 : 1.48;

    const spine: Array<{ x: number; y: number; angle: number; hw: number; u: number }> = [];
    for (let i = 0; i <= maxIdx; i++) {
        const wp = worldPts[i];
        const src = pts[i];
        const u = i / totalSegs;
        const cadenceAmp = isPlum
            ? (isIronPlum ? 0.30 : 0.24)
            : isIronPlum
            ? 0.18
            : isWoodyGnarl
            ? (species === "ginkgo" ? 0.23 : 0.20)
            : 0.12;
        const cadence = 1 +
            cadenceAmp * Math.sin(u * Math.PI * 4.5 + branch.phase * 2.1) *
                Math.sin(u * Math.PI);
        const tipTaper = branch.hasContinuation
            ? 1
            : isPlum
            ? (u > 0.78 ? lerp(1, 0.20, (u - 0.78) / 0.22) : 1)
            : (u > 0.84 ? lerp(1, 0.58, (u - 0.84) / 0.16) : 1);
        const hw = Math.max(
            0.25,
            lerp(branch.widthStart, branch.widthEnd, u) * widthBoost * cadence *
                tipTaper * (src.wFactor ?? 1) * 0.5,
        );
        spine.push({ x: wp.x, y: wp.y, angle: wp.angle, hw, u });
    }
    if (spine.length < 8) return;

    const brush = profile ?? DEFAULT_DRY_BRUSH_PROFILE;
    const phaseIdx = Math.abs(Math.round(branch.phase * 19));
    const uShift = branch.isContinuation
        ? Math.floor(((branch.phase * 37) % 1 + 1) % 1 * brush.samples)
        : Math.floor(((branch.phase * 17) % 1 + 1) % 1 * brush.samples);
    const photoAtten = pal.overPhoto ? 0.65 : 1.0;

    const sampleProfile = (track: number, u: number): number => {
        const t = ((track % brush.tracks) + brush.tracks) % brush.tracks;
        const sx = (Math.floor(u * brush.samples) + uShift) % brush.samples;
        return brush.data[t * brush.samples + sx] / 255;
    };

    const drawBristleRuns = (
        vBias: number,
        track: number,
        threshold: number,
        maxHalfWidthRatio: number,
        minHalfWidthPx: number,
        maxHalfWidthPx: number,
        fillStyle: string,
        compositeOp: GlobalCompositeOperation,
        alpha: number,
        respectTipTaper: boolean,
    ): void => {
        if (alpha <= 0.01) return;
        ctx.save();
        ctx.globalCompositeOperation = compositeOp;
        ctx.globalAlpha = alpha;
        ctx.fillStyle = fillStyle;

        let runStart = -1;
        const flushRun = (startIdx: number, endIdx: number) => {
            const len = endIdx - startIdx + 1;
            if (len < 3) return;
            const upper: Point2D[] = [];
            const lower: Point2D[] = [];
            for (let k = startIdx; k <= endIdx; k++) {
                const p = spine[k];
                const localT = (k - startIdx) / (len - 1);
                const segEnv = Math.sin(localT * Math.PI);
                const strength = sampleProfile(track, p.u);
                const nx = -Math.sin(p.angle);
                const ny = Math.cos(p.angle);
                const wobble = (strength - 0.5) * 0.14;
                const cx = p.x + nx * p.hw * (vBias + wobble);
                const cy = p.y + ny * p.hw * (vBias + wobble);
                const rawR = lerp(minHalfWidthPx, maxHalfWidthPx, strength) *
                    segEnv * scale;
                const r = Math.min(p.hw * maxHalfWidthRatio, Math.max(0.16, rawR));
                upper.push({ x: cx + nx * r, y: cy + ny * r });
                lower.push({ x: cx - nx * r, y: cy - ny * r });
            }
            traceRibbon(ctx, upper, lower, true);
            ctx.fill();
        };

        for (let i = 0; i < spine.length; i++) {
            const p = spine[i];
            const entryEnv = branch.isContinuation
                ? 1
                : clamp((p.u - 0.06) / 0.10, 0, 1);
            const tipEnv = !respectTipTaper || branch.hasContinuation
                ? 1
                : clamp((0.86 - p.u) / 0.14, 0, 1);
            const widthEnv = clamp((p.hw - 1.25 * scale) / (1.1 * scale), 0, 1);
            const val = sampleProfile(track, p.u) * entryEnv * tipEnv * widthEnv;
            if (val > threshold) {
                if (runStart < 0) runStart = i;
            } else if (runStart >= 0) {
                flushRun(runStart, i - 1);
                runStart = -1;
            }
        }
        if (runStart >= 0) {
            flushRun(runStart, spine.length - 1);
        }
        ctx.restore();
    };

    // Pass 1: Dark dry-ink bristle drag along shaded bark side (source-atop)
    const darkAlpha = (pal.isDark ? 0.30 : 0.36) * photoAtten;
    const darkStyle = pal.inkGrade("jiao", 1);
    const darkTracks = [
        { v: -0.44, t: phaseIdx + 0 },
        { v: -0.22, t: phaseIdx + 2 },
        { v: 0.04, t: phaseIdx + 4 },
        { v: 0.28, t: phaseIdx + 6 },
    ];
    for (const dt of darkTracks) {
        drawBristleRuns(
            dt.v,
            dt.t,
            0.46,
            0.22,
            0.18,
            0.48,
            darkStyle,
            "source-atop",
            darkAlpha,
            false,
        );
    }

    // Pass 2: Split-bristle transparent feibai (destination-out on offscreen scratch only)
    const feibaiAlpha = (pal.isDark ? 0.26 : isPlum ? 0.58 : 0.54) * photoAtten;
    const feibaiTracks = [
        { v: -0.42, t: phaseIdx + 1 },
        { v: -0.18, t: phaseIdx + 3 },
        { v: 0.08, t: phaseIdx + 5 },
        { v: 0.32, t: phaseIdx + 7 },
        { v: 0.48, t: phaseIdx + 2 },
    ];
    for (const ft of feibaiTracks) {
        drawBristleRuns(
            ft.v,
            ft.t,
            0.52,
            0.20,
            0.18,
            0.46,
            "rgba(0,0,0,1)",
            "destination-out",
            feibaiAlpha,
            true,
        );
    }
}
