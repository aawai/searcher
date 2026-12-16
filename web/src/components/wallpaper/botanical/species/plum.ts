import {
    branchIndex,
    branchTime,
    clamp,
    easeOutCubic,
    lerp,
    lerpPoint,
    sampleBranch,
} from "../physics.ts";
import {
    fillRadialWash,
    strokeGongbiOutline,
    strokeWaterline,
} from "../strokes.ts";
import type {
    BotanicalOrnament,
    BotanicalPalette,
    BotanicalRewardAnchor,
    BotanicalSceneGenContext,
    BotanicalSpeciesModule,
    BotanicalVisitorAnchor,
    BranchData,
    FireflySeed,
    PlumOrnament,
    TintRole,
} from "../types.ts";

function drawPlumBlossom(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    angle: number,
    o: PlumOrnament,
    p: number,
    pal: BotanicalPalette,
    layerA: number,
    afterWash?: (ctx: CanvasRenderingContext2D) => void,
): void {
    const washP = easeOutCubic(clamp(p / 0.65, 0, 1));
    const stP = easeOutCubic(clamp((p - 0.36) / 0.64, 0, 1));
    if (washP <= 0.01) return;

    const r = o.size;
    const pose = o.pose ?? (o.profile ? "side" : "frontal");
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(o.rotation + angle * 0.2);
    if (pose === "side") ctx.scale(1.0, 0.72);
    else if (pose === "upward") ctx.scale(0.86, 0.94);

    // 没骨撞粉倒卵微凹梅瓣（非椭圆）
    const petalCount = pose === "side" ? 4 : 5;
    for (let i = 0; i < petalCount; i++) {
        const baseA = pose === "side"
            ? -1.25 + (i / 3) * 2.5
            : (i / 5) * Math.PI * 2;
        const a = baseA + Math.sin(o.phase + i * 1.7) * 0.09;
        const pLen = r * (0.94 + (i % 3) * 0.06) * washP;
        const pW = pLen * (0.48 + (i % 2) * 0.05);

        ctx.save();
        ctx.rotate(a);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        // 基部狭楔，上缘圆润略带微凹
        ctx.bezierCurveTo(
            pLen * 0.28,
            -pW * 0.46,
            pLen * 0.72,
            -pW * 0.96,
            pLen * 0.96,
            -pW * 0.24,
        );
        ctx.quadraticCurveTo(pLen * 0.91, 0, pLen * 0.96, pW * 0.24);
        ctx.bezierCurveTo(
            pLen * 0.72,
            pW * 0.96,
            pLen * 0.28,
            pW * 0.46,
            0,
            0,
        );
        ctx.closePath();

        fillRadialWash(
            ctx,
            pLen * 0.16,
            0,
            Math.max(0.5, pLen * 0.04),
            pLen * 0.56,
            0,
            Math.max(2, pLen * 0.85),
            [
                [0, pal.luminous((pal.isDark ? 0.26 : 0.76) * washP * layerA)],
                [0.55, pal.wash(o.tint, 1.40 * washP * layerA)],
                [1, pal.waterline(o.tint, 0.86 * washP * layerA)],
            ],
        );

        if (!o.ghost && (i === 0 || i === 2)) {
            ctx.fillStyle = pal.wash(
                o.tint === "accent" ? "sub" : "accent",
                0.24 * washP * layerA,
            );
            ctx.fill();
        }
        if (!o.ghost && washP > 0.45 && i % 2 === 0) {
            strokeWaterline(ctx, o.tint, pal, 1, 0.54 * washP * layerA, pLen);
        }
        if (!o.ghost && washP > 0.35) {
            strokeGongbiOutline(ctx, o.tint, pal, washP * layerA, 0.66);
        }
        ctx.restore();
    }

    afterWash?.(ctx);

    if (stP > 0.04) {
        const drawCalyxLobes = (
            angles: readonly number[],
            dist: number,
            rx: number,
            ry: number,
            alpha: number,
        ) => {
            ctx.fillStyle = pal.inkGrade("jiao", alpha * stP * layerA);
            for (const ka of angles) {
                ctx.beginPath();
                ctx.ellipse(
                    Math.cos(ka) * dist,
                    Math.sin(ka) * dist,
                    rx,
                    ry,
                    ka,
                    0,
                    Math.PI * 2,
                );
                ctx.fill();
            }
        };

        if (pose === "back") {
            // 背嫣：五出星芒状浓墨梅萼居中托起花蒂
            drawCalyxLobes(
                [0, 1, 2, 3, 4].map((k) => (k / 5) * Math.PI * 2 + 0.3),
                r * 0.19,
                Math.max(1.2, r * 0.18 * stP),
                Math.max(0.75, r * 0.08 * stP),
                0.92,
            );
        } else {
            if (pose === "side" || pose === "upward") {
                // 侧/仰姿态：花托底部的 3 爪浓墨丁香梅萼
                drawCalyxLobes(
                    [-1, 0, 1].map((k) => Math.PI * 0.5 + k * 0.42),
                    r * 0.14,
                    Math.max(1.0, r * 0.13 * stP),
                    Math.max(0.6, r * 0.07 * stP),
                    0.90,
                );
            }

            // 浓墨花心点与 11–15 根纤细攒簇游丝花蕊
            ctx.beginPath();
            ctx.arc(0, 0, Math.max(1.1, r * 0.12 * stP), 0, Math.PI * 2);
            ctx.fillStyle = pal.inkGrade("jiao", 0.92 * stP * layerA);
            ctx.fill();

            const stamenCount = r >= 18 ? 15 : 11;
            const dotR = Math.max(0.6, (r >= 18 ? 1.15 : 0.92) * stP);
            const tipsX: number[] = new Array(stamenCount);
            const tipsY: number[] = new Array(stamenCount);

            ctx.beginPath();
            for (let i = 0; i < stamenCount; i++) {
                const a = (i / stamenCount) * Math.PI * 2 +
                    Math.sin(o.phase + i) * 0.12;
                const len = r * (0.32 + ((i * 7) % 5) * 0.075) * stP;
                const ex = Math.cos(a) * len;
                const ey = Math.sin(a) * len;
                tipsX[i] = ex;
                tipsY[i] = ey;
                ctx.moveTo(0, 0);
                ctx.quadraticCurveTo(
                    Math.cos(a + 0.16) * len * 0.56,
                    Math.sin(a + 0.16) * len * 0.56,
                    ex,
                    ey,
                );
            }
            ctx.strokeStyle = pal.inkGrade("nong", 0.84 * stP * layerA);
            ctx.lineWidth = Math.max(0.30, 0.38 * (r / 18));
            ctx.lineCap = "round";
            ctx.stroke();

            ctx.beginPath();
            for (let i = 0; i < stamenCount; i++) {
                ctx.moveTo(tipsX[i] + dotR, tipsY[i]);
                ctx.arc(tipsX[i], tipsY[i], dotR, 0, Math.PI * 2);
            }
            ctx.fillStyle = pal.goldDust(0.95 * stP * layerA);
            ctx.fill();
        }
    }
    ctx.restore();
}

function drawPlumBud(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    angle: number,
    o: PlumOrnament,
    p: number,
    pal: BotanicalPalette,
    layerA: number,
    afterWash?: (ctx: CanvasRenderingContext2D) => void,
): void {
    const washP = easeOutCubic(clamp(p / 0.72, 0, 1));
    if (washP <= 0.02) return;
    const r = o.size;

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);

    ctx.beginPath();
    ctx.ellipse(r * 0.85, 0, r * 1.12, r * 0.82, 0, 0, Math.PI * 2);
    fillRadialWash(
        ctx,
        r * 0.6,
        0,
        Math.max(0.5, r * 0.12),
        r * 0.85,
        0,
        Math.max(2, r * 1.15),
        [
            [0, pal.wash(o.tint, 1.45 * washP * layerA)],
            [0.65, pal.fill(o.tint, 1.15 * washP * layerA)],
            [1, pal.fill(o.tint, 0)],
        ],
    );

    afterWash?.(ctx);

    // Crisp sumi-ink calyx cup
    ctx.beginPath();
    ctx.arc(r * 0.15, 0, r * 0.56, -0.92, 0.92);
    ctx.strokeStyle = pal.stroke("ink", 0.92 * washP * layerA);
    ctx.lineWidth = 1.25;
    ctx.lineCap = "round";
    ctx.stroke();
    ctx.restore();
}

function resolvePlumKind(
    base: "plumBlossom" | "plumBud",
    termIndex: number,
    earlyGate: boolean,
    lateGate: boolean,
): "plumBlossom" | "plumBud" {
    if (
        (termIndex >= 21 || termIndex === 0) && base === "plumBlossom" &&
        earlyGate
    ) {
        return "plumBud";
    }
    if (termIndex >= 1 && termIndex <= 3 && base === "plumBud" && lateGate) {
        return "plumBlossom";
    }
    return base;
}

function pushPlum(
    ornaments: BotanicalOrnament[],
    opts: Omit<PlumOrnament, "push" | "vel">,
): void {
    ornaments.push({ ...opts, push: 0, vel: 0 });
}

const PLUM_POSES = ["frontal", "side", "upward", "back"] as const;

export const plumSpecies: BotanicalSpeciesModule = {
    species: "plum",

    populateEchoOrnaments(
        gen: BotanicalSceneGenContext,
        echo: BranchData,
        echoScale: number,
    ): void {
        const { S, rand, ornaments } = gen;
        const echoPlums: ReadonlyArray<
            readonly [
                number,
                "plumBlossom" | "plumBud",
                number,
                number,
                TintRole,
            ]
        > = [
            [0.44, "plumBlossom", 16, 0.65, "sub"],
            [0.74, "plumBlossom", 13, -0.55, "accent"],
            [0.96, "plumBud", 4.8, 0.15, "accent"],
        ];
        for (const [u, kind, sz, angleOffset, tint] of echoPlums) {
            pushPlum(ornaments, {
                kind,
                ghost: echo.ghost,
                midground: echo.midground,
                branch: echo,
                idx: branchIndex(echo, u),
                angleOffset,
                size: sz * S * echoScale,
                rotation: rand(0, 6.28),
                tint,
                profile: false,
                t0: branchTime(echo, u, 0.06),
                t1: branchTime(echo, u, 0.34),
                phase: rand(0, 6.28),
            });
        }
    },

    generateMain(gen: BotanicalSceneGenContext): void {
        const {
            w,
            h,
            S,
            isNarrow,
            isPortraitNarrow,
            isWide,
            archetype,
            solar,
            rng,
            rand,
            portraitX,
            rootX,
            rootY,
            topShift,
            branches,
            ornaments,
        } = gen;
        const plumScale = isPortraitNarrow ? 0.96 : isNarrow ? 0.86 : 1;
        const isHanging = isWide && w >= h && archetype === 2;
        const hangOriginY = Math.max(150 * S, h * 0.20) + topShift;
        const g0 = isPortraitNarrow
            ? { x: w + 10 * S, y: h * rand(0.090, 0.100) }
            : isNarrow
            ? { x: rootX + 4 * S, y: rootY - 30 * S }
            : isHanging
            ? { x: w + 14 * S, y: Math.max(110 * S, hangOriginY - 54 * S) }
            : { x: rootX - 10 * S, y: rootY - 95 * S };
        const g3 = isPortraitNarrow
            ? { x: portraitX(rand(0.64, 0.70)), y: h * rand(0.155, 0.178) }
            : isNarrow
            ? { x: w - rand(120, 150) * S, y: rootY - rand(195, 225) * S }
            : isHanging
            ? { x: w - rand(210, 260) * S, y: g0.y + 270 * S }
            : { x: w - rand(195, 250) * S, y: h - rand(460, 525) * S };
        const ghost = sampleBranch(
            g0,
            isPortraitNarrow
                ? lerpPoint(g0, g3, 0.38, -6 * S, 8 * S)
                : lerpPoint(
                    g0,
                    g3,
                    0.35,
                    22 * S * plumScale,
                    -28 * S * plumScale,
                ),
            isPortraitNarrow
                ? lerpPoint(g0, g3, 0.72, 6 * S, -4 * S)
                : lerpPoint(
                    g0,
                    g3,
                    0.70,
                    -18 * S * plumScale,
                    16 * S * plumScale,
                ),
            g3,
            {
                steps: 26,
                widthStart: (isPortraitNarrow ? 1.9 : 1.55) * S * plumScale,
                widthEnd: 0.45 * S,
                t0: 0.10,
                t1: 0.54,
                flexSpan: 0.85,
                phase: 2.0,
                ghost: true,
                wobble: (isPortraitNarrow ? 0.9 : 1.5) * S * plumScale,
            },
            rng,
        );
        branches.push(ghost);
        (isPortraitNarrow ? [0.64, 0.94] : [0.60, 0.84, 0.98]).forEach(
            (u, i) => {
                const isBud = isPortraitNarrow ? i === 1 : i === 2;
                pushPlum(ornaments, {
                    kind: isBud ? "plumBud" : "plumBlossom",
                    ghost: true,
                    branch: ghost,
                    idx: branchIndex(ghost, u),
                    angleOffset: i % 2 === 0 ? -0.6 : 0.6,
                    size: (isBud ? 4.8 : rand(14, 18)) * S * plumScale,
                    rotation: rand(0, 6.28),
                    tint: "accent",
                    profile: false,
                    t0: branchTime(ghost, u, 0.08),
                    t1: branchTime(ghost, u, 0.36),
                    phase: rand(0, 6.28),
                });
            },
        );

        const p0 = isPortraitNarrow
            ? { x: w + 14 * S, y: h * rand(0.118, 0.136) }
            : isNarrow
            ? { x: rootX + 4 * S, y: rootY }
            : isHanging
            ? {
                x: rootX + 18 * S,
                y: hangOriginY,
            }
            : { x: rootX - rand(40, 72) * S, y: rootY - rand(6, 26) * S };
        const mid1 = isPortraitNarrow
            ? { x: portraitX(rand(0.75, 0.80)), y: h * rand(0.162, 0.182) }
            : isNarrow
            ? { x: w - rand(110, 132) * S, y: rootY - rand(72, 92) * S }
            : isHanging
            ? { x: w - rand(165, 200) * S, y: hangOriginY + 99 * S }
            : {
                x: w - rand(195, 232) * S,
                y: h -
                    rand(
                            archetype === 1 ? 195 : 165,
                            archetype === 1 ? 235 : 200,
                        ) * S,
            };
        const mid2 = isPortraitNarrow
            ? { x: portraitX(rand(0.50, 0.55)), y: h * rand(0.264, 0.288) }
            : isNarrow
            ? { x: w - rand(180, 208) * S, y: rootY - rand(148, 174) * S }
            : isHanging
            ? { x: w - rand(275, 315) * S, y: hangOriginY + 261 * S }
            : {
                x: w - rand(285, 332) * S,
                y: h -
                    rand(
                            archetype === 1 ? 355 : 320,
                            archetype === 1 ? 405 : 360,
                        ) * S,
            };
        const tip = isPortraitNarrow
            ? { x: portraitX(rand(0.22, 0.27)), y: h * rand(0.312, 0.336) }
            : isNarrow
            ? { x: w - rand(252, 286) * S, y: rootY - rand(182, 210) * S }
            : isHanging
            ? { x: w - rand(475, 535) * S, y: hangOriginY + 351 * S }
            : {
                x: w -
                    rand(
                            archetype === 1 ? 465 : 515,
                            archetype === 1 ? 525 : 575,
                        ) * S,
                y: h -
                    rand(
                            archetype === 1 ? 410 : 365,
                            archetype === 1 ? 455 : 405,
                        ) * S,
            };

        const seg1 = sampleBranch(
            p0,
            isPortraitNarrow
                ? lerpPoint(p0, mid1, 0.4, -6 * S, 10 * S)
                : lerpPoint(p0, mid1, 0.4, 14 * S, -18 * S),
            isPortraitNarrow
                ? lerpPoint(p0, mid1, 0.8, 6 * S, -6 * S)
                : lerpPoint(p0, mid1, 0.8, -8 * S, 10 * S),
            mid1,
            {
                steps: 20,
                widthStart: (isPortraitNarrow ? 7.4 : isNarrow ? 5.4 : 8.8) * S,
                widthEnd: (isPortraitNarrow ? 4.5 : isNarrow ? 3.2 : 5.0) * S,
                t0: 0.0,
                t1: 0.21,
                flexSpan: 0.18,
                phase: 0,
                brushStyle: "iron-plum",
                wobble: 1.0 * S,
                hasContinuation: true,
            },
            rng,
        );
        const seg2 = sampleBranch(
            mid1,
            isPortraitNarrow
                ? lerpPoint(mid1, mid2, 0.38, -8 * S, 12 * S)
                : lerpPoint(mid1, mid2, 0.35, 18 * S, -24 * S),
            isPortraitNarrow
                ? lerpPoint(mid1, mid2, 0.78, 8 * S, -8 * S)
                : lerpPoint(mid1, mid2, 0.78, -12 * S, 8 * S),
            mid2,
            {
                steps: 22,
                widthStart: (isPortraitNarrow ? 4.5 : isNarrow ? 3.2 : 5.0) * S,
                widthEnd: (isPortraitNarrow ? 2.2 : isNarrow ? 1.75 : 2.5) * S,
                t0: 0.20,
                t1: 0.40,
                flexSpan: 0.35,
                phase: 0.3,
                brushStyle: "iron-plum",
                wobble: 1.1 * S,
                parentRef: { branch: seg1, idx: seg1.points.length - 1 },
                isContinuation: true,
                hasContinuation: true,
            },
            rng,
        );
        const seg3 = sampleBranch(
            mid2,
            isPortraitNarrow
                ? lerpPoint(mid2, tip, 0.36, 6 * S, 10 * S)
                : lerpPoint(mid2, tip, 0.35, -12 * S, -24 * S),
            isPortraitNarrow
                ? lerpPoint(mid2, tip, 0.76, -8 * S, -4 * S)
                : lerpPoint(mid2, tip, 0.76, 18 * S, -8 * S),
            tip,
            {
                steps: 22,
                widthStart: (isPortraitNarrow ? 2.2 : isNarrow ? 1.75 : 2.5) * S,
                widthEnd: (isPortraitNarrow ? 0.65 : isNarrow ? 0.56 : 0.65) * S,
                t0: 0.39,
                t1: 0.56,
                flexSpan: 0.42,
                phase: 0.6,
                brushStyle: "iron-plum",
                wobble: 0.9 * S,
                parentRef: { branch: seg2, idx: seg2.points.length - 1 },
                isContinuation: true,
            },
            rng,
        );
        branches.push(seg1, seg2, seg3);

        (isPortraitNarrow
            ? [
                { parent: seg1, u: 0.88, ang: 2.55, len: 24 * S, hasBud: false },
                { parent: seg2, u: 0.86, ang: -2.42, len: 26 * S, hasBud: true },
            ]
            : [
                { parent: seg1, u: 0.94, ang: -0.75, len: 22 * S, hasBud: false },
                { parent: seg2, u: 0.96, ang: -0.92, len: 18 * S, hasBud: false },
                { parent: seg3, u: 0.36, ang: -2.95, len: 16 * S, hasBud: false },
            ]).forEach((sp, si) => {
                const pIdx = branchIndex(sp.parent, sp.u);
                const anc = sp.parent.points[pIdx];
                const tp3 = {
                    x: anc.x + Math.cos(sp.ang) * sp.len,
                    y: anc.y + Math.sin(sp.ang) * sp.len,
                };
                const ts = branchTime(sp.parent, sp.u);
                const parentWAtU = lerp(
                    sp.parent.widthStart,
                    sp.parent.widthEnd,
                    sp.u,
                );
                const spur = sampleBranch(
                    { x: anc.x, y: anc.y },
                    lerpPoint(
                        anc,
                        tp3,
                        0.4,
                        sp.hasBud ? 2.8 * S : 0,
                        sp.hasBud ? -3.5 * S : 0,
                    ),
                    lerpPoint(
                        anc,
                        tp3,
                        0.72,
                        sp.hasBud ? -1.8 * S : 0,
                        sp.hasBud ? 2.2 * S : 0,
                    ),
                    tp3,
                    {
                        steps: 10,
                        widthStart: Math.min(
                            (isPortraitNarrow ? 1.05 : 1.3) * S,
                            Math.max(0.55 * S, parentWAtU * 0.64),
                        ),
                        widthEnd: 0.28 * S,
                        t0: ts,
                        t1: ts + 0.12,
                        flexSpan: 0.1,
                        phase: 1.1 + si,
                        parentRef: { branch: sp.parent, idx: pIdx },
                    },
                    rng,
                );
                branches.push(spur);
                if (sp.hasBud) {
                    pushPlum(ornaments, {
                        kind: "plumBud",
                        ghost: false,
                        branch: spur,
                        idx: branchIndex(spur, 0.76),
                        angleOffset: -0.48,
                        size: 4.1 * S,
                        rotation: rand(0, 6.28),
                        tint: "accent",
                        profile: false,
                        t0: ts + 0.10,
                        t1: ts + 0.30,
                        phase: rand(0, 6.28),
                    });
                }
            });

        if (isPortraitNarrow) {
            const portraitTwigs = [
                {
                    parent: seg1,
                    u: 0.66,
                    end: { x: portraitX(rand(0.56, 0.62)), y: h * rand(0.142, 0.162) },
                    spots: [
                        [0.52, "plumBlossom", 19, "sub", true],
                        [0.94, "plumBud", 5.2, "accent", false],
                    ] as const,
                },
                {
                    parent: seg2,
                    u: 0.56,
                    end: { x: portraitX(rand(0.54, 0.60)), y: h * rand(0.325, 0.352) },
                    spots: [
                        [0.48, "plumBlossom", 18, "accent", false],
                        [0.82, "plumBud", 5.0, "sub", false],
                        [0.98, "plumBud", 4.2, "accent", false],
                    ] as const,
                },
            ];
            portraitTwigs.forEach((tw, ti) => {
                const pIdx = branchIndex(tw.parent, tw.u);
                const anc = tw.parent.points[pIdx];
                const tp0 = { x: anc.x, y: anc.y };
                const tp3 = tw.end;
                const ts = branchTime(tw.parent, tw.u);
                const parentWAtU = lerp(
                    tw.parent.widthStart,
                    tw.parent.widthEnd,
                    tw.u,
                );
                const twig = sampleBranch(
                    tp0,
                    lerpPoint(tp0, tp3, 0.38, (ti === 0 ? -8 : 8) * S, 6 * S),
                    lerpPoint(tp0, tp3, 0.74, (ti === 0 ? 6 : -6) * S, -4 * S),
                    tp3,
                    {
                        steps: 20,
                        widthStart: Math.min(
                            1.65 * S,
                            Math.max(0.65 * S, parentWAtU * 0.64),
                        ),
                        widthEnd: 0.50 * S,
                        t0: ts,
                        t1: ts + 0.24,
                        flexSpan: 0.52,
                        phase: 0.7 + ti * 0.8,
                        wobble: 0.8 * S,
                        parentRef: { branch: tw.parent, idx: pIdx },
                    },
                    rng,
                );
                branches.push(twig);
                tw.spots.forEach(([u, baseKind, sz, tint, profile], si) => {
                    const tS = branchTime(twig, u, 0.06);
                    const resolvedKind = resolvePlumKind(
                        baseKind,
                        solar.termIndex,
                        (ti + si) % 3 === 0,
                        si === 0,
                    );
                    pushPlum(ornaments, {
                        kind: resolvedKind,
                        ghost: false,
                        branch: twig,
                        idx: branchIndex(twig, u),
                        angleOffset: (si % 2 === 0 ? -1 : 1) * rand(0.42, 0.85),
                        size:
                            (resolvedKind === "plumBud"
                                ? 5.0
                                : Math.max(14, sz)) *
                            rand(0.95, 1.05) * S * plumScale,
                        rotation: rand(0, 6.28),
                        tint,
                        profile,
                        pose: PLUM_POSES[(ti + si) % PLUM_POSES.length],
                        t0: tS,
                        t1: tS + 0.34,
                        phase: rand(0, 6.28),
                    });
                });
            });
        } else {
            const twigs = isNarrow
                ? [
                    { parent: seg1, u: 0.78, ang: -1.92, len: 112 * S },
                    { parent: seg2, u: 0.52, ang: -1.36, len: 100 * S },
                    { parent: seg2, u: 0.92, ang: -2.28, len: 82 * S },
                    { parent: seg3, u: 0.58, ang: -1.58, len: 62 * S },
                ]
                : isHanging
                ? [
                    { parent: seg1, u: 0.72, ang: 2.28, len: 155 * S },
                    { parent: seg2, u: 0.52, ang: 1.86, len: 165 * S },
                    { parent: seg2, u: 0.88, ang: 2.68, len: 130 * S },
                    { parent: seg3, u: 0.52, ang: -2.52, len: 105 * S },
                ]
                : [
                    { parent: seg1, u: 0.78, ang: -1.68, len: 195 * S },
                    { parent: seg2, u: 0.52, ang: -1.26, len: 185 * S },
                    { parent: seg2, u: 0.92, ang: -2.62, len: 135 * S },
                    { parent: seg3, u: 0.52, ang: -2.74, len: 108 * S },
                ];
            twigs.forEach((tw, ti) => {
                const pIdx = branchIndex(tw.parent, tw.u);
                const anc = tw.parent.points[pIdx];
                const ang = tw.ang + rand(-0.12, 0.12);
                const tp0 = { x: anc.x, y: anc.y };
                const rawEndY = anc.y + Math.sin(ang) * tw.len;
                const clampLower = !isNarrow && !isHanging && ti >= 2;
                const tp3 = {
                    x: anc.x + Math.cos(ang) * tw.len,
                    y: clampLower ? Math.max(435 * S, rawEndY) : rawEndY,
                };
                const ySign = isHanging ? -1 : 1;
                const rawCp1Y = lerp(tp0.y, tp3.y, 0.38) -
                    ySign * rand(10, 20) * S * plumScale;
                const rawCp2Y = lerp(tp0.y, tp3.y, 0.74) -
                    ySign * rand(6, 14) * S * plumScale;
                const tp1 = {
                    x: lerp(tp0.x, tp3.x, 0.38) +
                        rand(-14, 14) * S * plumScale,
                    y: clampLower ? Math.max(435 * S, rawCp1Y) : rawCp1Y,
                };
                const tp2 = {
                    x: lerp(tp0.x, tp3.x, 0.74) +
                        rand(-10, 10) * S * plumScale,
                    y: clampLower ? Math.max(435 * S, rawCp2Y) : rawCp2Y,
                };
                const ts = branchTime(tw.parent, tw.u);
                const parentWAtU = lerp(
                    tw.parent.widthStart,
                    tw.parent.widthEnd,
                    tw.u,
                );
                const twig = sampleBranch(
                    tp0,
                    tp1,
                    tp2,
                    tp3,
                    {
                        steps: 20,
                        widthStart: Math.min(
                            1.4 * S,
                            Math.max(0.60 * S, parentWAtU * 0.66),
                        ),
                        widthEnd: 0.48 * S,
                        t0: ts,
                        t1: ts + 0.24,
                        flexSpan: 0.52,
                        phase: 0.7 + ti * 0.8,
                        wobble: 1.0 * S * plumScale,
                        parentRef: { branch: tw.parent, idx: pIdx },
                    },
                    rng,
                );
                branches.push(twig);

                const spots: ReadonlyArray<
                    readonly [
                        number,
                        "plumBlossom" | "plumBud",
                        number,
                        TintRole,
                        boolean,
                    ]
                > = ti % 2 === 0
                    ? [
                        [0.46, "plumBlossom", 22, "accent", false],
                        [0.74, "plumBlossom", 13.5, "sub", true],
                        [0.96, "plumBud", 5.0, "accent", false],
                    ]
                    : [
                        [0.38, "plumBud", 5.4, "accent", false],
                        [0.66, "plumBlossom", 16, "accent", false],
                        [0.86, "plumBud", 4.5, "sub", false],
                        [0.97, "plumBud", 3.8, "accent", false],
                    ];

                spots.forEach(([u, baseKind, sz, tint, profile], si) => {
                    const tS = branchTime(twig, u, 0.06);
                    const resolvedKind = resolvePlumKind(
                        baseKind,
                        solar.termIndex,
                        (ti + si) % 3 === 0,
                        si === 0,
                    );
                    pushPlum(ornaments, {
                        kind: resolvedKind,
                        ghost: false,
                        branch: twig,
                        idx: branchIndex(twig, u),
                        angleOffset: (si % 2 === 0 ? -1 : 1) * rand(0.42, 0.90),
                        size:
                            (resolvedKind === "plumBud"
                                ? 4.8
                                : Math.max(13, sz)) *
                            rand(0.94, 1.06) * S * plumScale,
                        rotation: rand(0, 6.28),
                        tint,
                        profile,
                        pose: PLUM_POSES[(ti + si) % PLUM_POSES.length],
                        t0: tS,
                        t1: tS + 0.34,
                        phase: rand(0, 6.28),
                    });
                });
            });
        }

        // 主景画眼繁簇（密不透风）：在 seg2 折转处排布大小错落、正侧仰背俱全的重叠梅花
        const mainPlums: ReadonlyArray<
            readonly [
                BranchData,
                number,
                "plumBlossom" | "plumBud",
                number,
                TintRole,
                boolean,
                PlumOrnament["pose"]?,
                boolean?,
            ]
        > = [
            [seg2, 0.46, "plumBlossom", 15, "sub", true, "side", true],
            [seg2, 0.62, "plumBlossom", 26, "accent", false, "frontal"],
            [seg2, 0.72, "plumBlossom", 20, "accent", false, "upward"],
            [seg2, 0.80, "plumBlossom", 13.5, "sub", true, "back", true],
            [seg3, 0.40, "plumBud", 5.2, "accent", false],
            [seg3, 0.80, "plumBlossom", 15, "sub", true, "side"],
            [seg3, 0.98, "plumBud", 4.4, "accent", false],
        ];
        mainPlums.forEach(
            ([branch, u, baseKind, sz, tint, profile, pose, midground], si) => {
                const tS = branchTime(branch, u, 0.06);
                const resolvedKind = resolvePlumKind(
                    baseKind,
                    solar.termIndex,
                    si % 3 === 0,
                    si === 4,
                );
                pushPlum(ornaments, {
                    kind: resolvedKind,
                    ghost: false,
                    midground,
                    branch,
                    idx: branchIndex(branch, u),
                    angleOffset: si % 2 === 0 ? -0.55 : 0.65,
                    size:
                        (resolvedKind === "plumBud" ? 4.8 : Math.max(13, sz)) *
                        S * plumScale,
                    rotation: rand(0, 6.28),
                    tint,
                    profile,
                    pose,
                    t0: tS,
                    t1: tS + 0.34,
                    phase: rand(0, 6.28),
                });
            },
        );

        // 桌面端「疏可跑马」探空铁梢：分别沿搜索框右侧高空与搜索框下方留白横逸，100% 避让搜索框
        if (!isNarrow) {
            const skyPlums = isHanging
                ? [
                    {
                        parent: seg2,
                        u: 0.72,
                        endX: w - 310 * S,
                        endY: hangOriginY + 468 * S,
                        tSpan: 0.22,
                        minRightSide: true,
                    },
                    {
                        parent: seg3,
                        u: 0.78,
                        endX: Math.max(w - 655 * S, tip.x - 130 * S),
                        endY: tip.y + 38 * S,
                        tSpan: 0.20,
                        minRightSide: false,
                    },
                ]
                : [
                    {
                        parent: seg2,
                        u: 0.78,
                        endX: w - 345 * S,
                        endY: Math.max(85, h - 605 * S),
                        tSpan: 0.22,
                        minRightSide: true,
                    },
                    {
                        parent: seg3,
                        u: 0.76,
                        endX: Math.max(w - 655 * S, tip.x - 145 * S),
                        endY: Math.max(438 * S, tip.y - 38 * S),
                        tSpan: 0.20,
                        minRightSide: false,
                    },
                ];
            skyPlums.forEach((sp, si) => {
                const pIdx = branchIndex(sp.parent, sp.u);
                const anc = sp.parent.points[pIdx];
                const endPt = { x: sp.endX, y: sp.endY };
                const ts = branchTime(sp.parent, sp.u);
                const cp1X = sp.minRightSide
                    ? Math.max(w - 365 * S, lerp(anc.x, endPt.x, 0.38) + 8 * S)
                    : lerp(anc.x, endPt.x, 0.38) - 18 * S;
                const cp2X = sp.minRightSide
                    ? Math.max(w - 365 * S, lerp(anc.x, endPt.x, 0.72) - 4 * S)
                    : lerp(anc.x, endPt.x, 0.72) + 10 * S;
                const cp1Y = sp.minRightSide
                    ? lerp(anc.y, endPt.y, 0.38) - 18 * S
                    : Math.max(434 * S, lerp(anc.y, endPt.y, 0.38) - 14 * S);
                const cp2Y = sp.minRightSide
                    ? lerp(anc.y, endPt.y, 0.72) - 8 * S
                    : Math.max(434 * S, lerp(anc.y, endPt.y, 0.72) - 6 * S);
                const skyTwig = sampleBranch(
                    { x: anc.x, y: anc.y },
                    { x: cp1X, y: cp1Y },
                    { x: cp2X, y: cp2Y },
                    endPt,
                    {
                        steps: 18,
                        widthStart: 1.15 * S,
                        widthEnd: 0.26 * S,
                        t0: ts,
                        t1: ts + sp.tSpan,
                        flexSpan: 0.62,
                        phase: 1.8 + si,
                        wobble: 0.8 * S,
                        parentRef: { branch: sp.parent, idx: pIdx },
                    },
                    rng,
                );
                branches.push(skyTwig);
                [0.88, 0.99].forEach((bu, bi) => {
                    pushPlum(ornaments, {
                        kind: "plumBud",
                        ghost: false,
                        branch: skyTwig,
                        idx: branchIndex(skyTwig, bu),
                        angleOffset: bi === 0 ? -0.45 : 0.12,
                        size: (4.6 - bi * 0.6) * S,
                        rotation: rand(0, 6.28),
                        tint: "accent",
                        profile: false,
                        t0: skyTwig.t1 - 0.02 + bi * 0.04,
                        t1: skyTwig.t1 + 0.26 + bi * 0.04,
                        phase: rand(0, 6.28),
                    });
                });
            });
        }
        if (solar.isSnowSeason) {
            for (const b of branches) {
                if (!b.ghost && b.widthStart >= 1.4 * S) {
                    b.snowCushions = true;
                }
            }
        }
    },

    buildAnchors(
        gen: BotanicalSceneGenContext,
        fgBranches: readonly BranchData[],
        fireflies: readonly FireflySeed[],
    ): {
        visitorAnchor: BotanicalVisitorAnchor | null;
        rewardAnchor: BotanicalRewardAnchor | null;
    } {
        const { branches, ornaments } = gen;
        const perchBranch = fgBranches[1] ?? fgBranches[0] ?? branches[0];
        const budIndices: number[] = [];
        for (let i = 0; i < ornaments.length && budIndices.length < 2; i++) {
            const orn = ornaments[i];
            if (!orn.ghost && !orn.midground && orn.kind === "plumBud") {
                budIndices.push(i);
            }
        }
        const primaryIdx = Math.max(2, branchIndex(perchBranch, 0.42));
        const tipBranch = fgBranches[2] ?? fgBranches[0] ?? branches[0];
        const openBlossom = ornaments.find(
            (o) => !o.ghost && !o.midground && o.kind === "plumBlossom",
        );
        const blossomAnchor = openBlossom
            ? { branch: openBlossom.branch, idx: openBlossom.idx }
            : {
                branch: tipBranch,
                idx: Math.max(1, branchIndex(tipBranch, 0.72)),
            };
        const perches: Array<{ readonly branch: BranchData; readonly idx: number }> =
            [{ branch: perchBranch, idx: primaryIdx }];
        const basePt = perchBranch.points[primaryIdx];
        const maxHopDist = 180 * gen.S;
        const canAddPerch = (branch: BranchData, idx: number) => {
            if (!basePt) return true;
            const pt = branch.points[idx];
            if (!pt) return false;
            return Math.hypot(pt.x - basePt.x, pt.y - basePt.y) <= maxHopDist;
        };
        if (
            (blossomAnchor.branch !== perchBranch ||
                blossomAnchor.idx !== primaryIdx) &&
            canAddPerch(blossomAnchor.branch, blossomAnchor.idx)
        ) {
            perches.push(blossomAnchor);
        }
        const tipIdx = Math.max(2, branchIndex(tipBranch, 0.72));
        if (
            tipBranch !== perchBranch && tipBranch !== blossomAnchor.branch &&
            canAddPerch(tipBranch, tipIdx)
        ) {
            perches.push({ branch: tipBranch, idx: tipIdx });
        }
        return {
            visitorAnchor: {
                kind: "sparrow",
                branch: perchBranch,
                idx: primaryIdx,
                blossomAnchor,
                perches,
                fireflies,
            },
            rewardAnchor: {
                kind: "plum",
                branch: tipBranch,
                idx: Math.max(1, tipBranch.points.length - 1),
                budIndices,
            },
        };
    },

    drawOrnament(ctx, o, wx, wy, angle, op, pal, layerA, afterWash): void {
        if (o.kind === "plumBlossom") {
            drawPlumBlossom(ctx, wx, wy, angle, o, op, pal, layerA, afterWash);
        } else if (o.kind === "plumBud") {
            drawPlumBud(ctx, wx, wy, angle, o, op, pal, layerA, afterWash);
        }
    },

    traceDrifterPath(ctx: CanvasRenderingContext2D, size: number): void {
        ctx.beginPath();
        ctx.ellipse(0, 0, size * 0.62, size * 0.48, 0, 0, Math.PI * 2);
    },

    drawReward(ctx, scene, reward, _tipPt, bloomP, pal, evalBranch): void {
        const s = scene.scale;
        for (const budIdx of reward.budIndices) {
            const bud = scene.ornaments[budIdx];
            if (!bud || bud.kind !== "plumBud") continue;
            const wp = evalBranch(bud.branch)[bud.idx];
            drawPlumBlossom(
                ctx,
                wp.x,
                wp.y,
                wp.angle + bud.angleOffset,
                {
                    ...bud,
                    kind: "plumBlossom",
                    size: Math.max(bud.size * 2.8, 14 * s) * bloomP,
                    tint: "accent",
                },
                bloomP,
                pal,
                1.0,
            );
        }
    },
};
