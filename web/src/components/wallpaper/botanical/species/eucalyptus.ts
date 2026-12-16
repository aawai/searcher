import {
    branchIndex,
    branchTime,
    clamp,
    easeOutCubic,
    lerp,
    lerpPoint,
    sampleBranch,
    sampleWoodyBranch,
} from "../physics.ts";
import {
    drawLeafStem,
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
    EucalyptusOrnament,
    FireflySeed,
    TintRole,
} from "../types.ts";

function drawEucalyptusLeaf(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    angle: number,
    o: EucalyptusOrnament,
    p: number,
    pal: BotanicalPalette,
    layerA: number,
    afterWash?: (ctx: CanvasRenderingContext2D) => void,
): void {
    const stemP = easeOutCubic(clamp(p / 0.24, 0, 1));
    const washP = easeOutCubic(clamp((p - 0.14) / 0.58, 0, 1));
    const detailP = easeOutCubic(clamp((p - 0.46) / 0.54, 0, 1));
    if (stemP <= 0.01) return;

    const rx = o.rx;
    const ry = o.profile ? o.ry * 0.64 : o.ry;
    const stem = o.stemLen * stemP;
    const asym = Math.sin(o.phase * 1.7) * 0.06;

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);

    if (washP <= 0.01) {
        drawLeafStem(
            ctx,
            stem * 0.94,
            pal,
            0.56 * layerA,
            o.ghost ? 0.45 : 0.58,
            -stem * 0.08,
        );
        ctx.restore();
        return;
    }

    ctx.save();
    ctx.translate(o.stemLen, 0);

    // 宋画没骨银圆尤加利叶：正/侧姿皆为圆钝平滑心形卵叶（绝无尖头瓜子角）
    const len = rx * 2.0;
    const wTop = ry * (1.0 + asym);
    const wBot = ry * (1.0 - asym);
    const traceLeaf = () => {
        ctx.beginPath();
        ctx.moveTo(0, 0);
        if (o.profile) {
            // 3/4 俯仰圆钝扁圆盘：叶端垂直切线圆润过渡，零尖角
            ctx.bezierCurveTo(
                len * 0.04,
                -wTop * 0.92,
                len * 0.42,
                -wTop * 1.18,
                len * 0.78,
                -wTop * 0.88,
            );
            ctx.bezierCurveTo(
                len * 1.05,
                -wTop * 0.60,
                len * 1.05,
                wBot * 0.60,
                len * 0.78,
                wBot * 0.88,
            );
            ctx.bezierCurveTo(
                len * 0.42,
                wBot * 1.18,
                len * 0.04,
                wBot * 0.92,
                0,
                0,
            );
        } else {
            // 正面微心形银圆叶
            ctx.bezierCurveTo(
                -len * 0.06,
                -wTop * 0.90,
                len * 0.36,
                -wTop * 1.24,
                len * 0.78,
                -wTop * 0.86,
            );
            ctx.bezierCurveTo(
                len * 1.06,
                -wTop * 0.54,
                len * 1.06,
                wBot * 0.54,
                len * 0.78,
                wBot * 0.86,
            );
            ctx.bezierCurveTo(
                len * 0.36,
                wBot * 1.24,
                -len * 0.06,
                wBot * 0.90,
                0,
                0,
            );
        }
        ctx.closePath();
    };

    // 1. 宣纸淡底晕
    if (!o.ghost) {
        ctx.save();
        ctx.translate(1.0, 0.7);
        traceLeaf();
        ctx.fillStyle = pal.fill(o.tint, 0.36 * washP * layerA);
        ctx.fill();
        ctx.restore();
    }

    // 2. 撞水主晕染（叶基温润，外缘轻化如白霜）
    traceLeaf();
    fillRadialWash(
        ctx,
        len * 0.34,
        -ry * 0.08,
        Math.max(1, rx * 0.08),
        len * 0.48,
        0,
        Math.max(2, len * 0.72),
        [
            [0, pal.wash(o.tint, 1.22 * washP * layerA)],
            [0.58, pal.fill(o.tint, 1.04 * washP * layerA)],
            [1, pal.fill(o.tint, 0.34 * washP * layerA)],
        ],
    );

    // 3. 宣纸粉霜透光与克制伴色微晕（消除扁平鹅卵石硬感）
    if (!o.ghost) {
        traceLeaf();
        fillRadialWash(
            ctx,
            len * 0.68,
            -ry * 0.16,
            0.5,
            len * 0.56,
            0,
            Math.max(2, len * 0.60),
            [
                [0, pal.luminous((pal.isDark ? 0.10 : 0.22) * washP * layerA)],
                [0.6, pal.wash("sub", 0.34 * washP * layerA)],
                [1, pal.fill("sub", 0)],
            ],
        );
    }

    // 4. 极轻水渍边 + 工笔细廓 + 没骨错位副笔触
    if (!o.ghost && washP > 0.35) {
        strokeWaterline(ctx, o.tint, pal, 1, 0.32 * washP * layerA, len);
        traceLeaf();
        strokeGongbiOutline(ctx, o.tint, pal, washP * layerA, 0.62);
    }

    if (!o.ghost) {
        ctx.save();
        ctx.rotate(0.05 * Math.sin(o.phase * 2.1 + 0.5));
        ctx.scale(0.92, 0.94);
        traceLeaf();
        ctx.fillStyle = pal.wash(o.tint, 0.44 * washP * layerA);
        ctx.fill();
        ctx.restore();
    }

    afterWash?.(ctx);

    // 5. 极细淡墨中脉与两对隐约弧脉
    if (detailP > 0.02) {
        ctx.strokeStyle = pal.stroke("ink", 0.38 * detailP * layerA);
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(1.2, 0);
        ctx.quadraticCurveTo(
            len * 0.45,
            ry * asym * 0.5,
            len * 0.80 * detailP,
            0,
        );
        ctx.lineWidth = 0.44;
        ctx.stroke();

        if (!o.ghost && !o.profile && rx > 11) {
            ctx.lineWidth = 0.30;
            ctx.strokeStyle = pal.stroke("ink", 0.24 * detailP * layerA);
            for (const frac of [0.34, 0.58]) {
                const vx = len * frac * detailP;
                for (const dir of [-1, 1]) {
                    ctx.beginPath();
                    ctx.moveTo(vx, 0);
                    ctx.quadraticCurveTo(
                        vx + len * 0.14,
                        dir * ry * 0.32,
                        vx + len * 0.24,
                        dir * ry * 0.54,
                    );
                    ctx.stroke();
                }
            }
        }
    }

    ctx.restore();
    drawLeafStem(
        ctx,
        stem * 0.94,
        pal,
        0.56 * layerA,
        o.ghost ? 0.45 : 0.58,
        -stem * 0.08,
    );
    ctx.restore();
}

function pushEucalyptusLeaf(
    ornaments: BotanicalOrnament[],
    opts: Omit<EucalyptusOrnament, "kind" | "push" | "vel">,
): void {
    ornaments.push({ kind: "eucalyptus", ...opts, push: 0, vel: 0 });
}

export const eucalyptusSpecies: BotanicalSpeciesModule = {
    species: "eucalyptus",

    populateEchoOrnaments(
        gen: BotanicalSceneGenContext,
        echo: BranchData,
        echoScale: number,
    ): void {
        const { S, rand, ornaments } = gen;
        const nodes: ReadonlyArray<
            readonly [number, number, number, TintRole, boolean]
        > = [
            [0.36, 0.72, 13.5, "ink", false],
            [0.36, -0.70, 12.0, "sub", true],
            [0.68, 0.68, 12.5, "sub", false],
            [0.68, -0.66, 11.5, "ink", true],
            [0.96, 0.18, 10.5, "ink", false],
        ];
        for (const [u, angleOffset, r, tint, profile] of nodes) {
            pushEucalyptusLeaf(ornaments, {
                ghost: echo.ghost,
                midground: echo.midground,
                branch: echo,
                idx: branchIndex(echo, u),
                angleOffset,
                rx: r * S * echoScale,
                ry: r * 0.88 * S * echoScale,
                stemLen: 4.5 * S * echoScale,
                tint,
                profile,
                t0: branchTime(echo, u, 0.04),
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
            archetype,
            rng,
            rand,
            portraitX,
            rootX,
            rootY,
            branches,
            ornaments,
        } = gen;
        const scale = isPortraitNarrow ? 0.94 : isNarrow ? 0.84 : 1;

        // 远景淡墨虚茎
        const g0 = isPortraitNarrow
            ? { x: w + 10 * S, y: h * rand(0.090, 0.100) }
            : isNarrow
            ? { x: rootX - 4 * S, y: rootY - 22 * S }
            : { x: rootX - 10 * S, y: rootY - 56 * S };
        const g3 = isPortraitNarrow
            ? { x: portraitX(rand(0.65, 0.71)), y: h * rand(0.152, 0.175) }
            : isNarrow
            ? { x: w - rand(112, 140) * S, y: rootY - rand(182, 210) * S }
            : { x: w - rand(148, 190) * S, y: h - rand(430, 480) * S };
        const ghost = sampleBranch(
            g0,
            isPortraitNarrow
                ? lerpPoint(g0, g3, 0.38, -5 * S, 8 * S)
                : {
                    x: g0.x - (isNarrow ? 18 : 34) * S,
                    y: g0.y - (isNarrow ? 94 : 175) * S,
                },
            isPortraitNarrow
                ? lerpPoint(g0, g3, 0.72, 5 * S, -4 * S)
                : {
                    x: g3.x + (isNarrow ? 30 : 48) * S,
                    y: g3.y + (isNarrow ? 54 : 95) * S,
                },
            g3,
            {
                steps: 26,
                widthStart: (isPortraitNarrow ? 1.7 : isNarrow ? 0.95 : 1.1) *
                    S,
                widthEnd: 0.38 * S,
                t0: 0.08,
                t1: 0.50,
                flexSpan: 1.0,
                phase: 1.9,
                ghost: true,
                wobble: (isPortraitNarrow ? 0.7 : 1.0) * S * scale,
            },
            rng,
        );
        branches.push(ghost);
        (isPortraitNarrow ? [0.56, 0.94] : [0.44, 0.72, 0.96]).forEach(
            (u, i) => {
                const r = (14.5 - i * 1.8) * S * scale;
                pushEucalyptusLeaf(ornaments, {
                    ghost: true,
                    branch: ghost,
                    idx: branchIndex(ghost, u),
                    angleOffset: i % 2 === 0 ? -0.66 : 0.62,
                    rx: r,
                    ry: r * 0.90,
                    stemLen: 4.5 * S * scale,
                    tint: i === 1 ? "sub" : "ink",
                    profile: i === 0,
                    t0: branchTime(ghost, u, 0.05),
                    t1: branchTime(ghost, u, 0.34),
                    phase: rand(0, 6.28),
                });
            },
        );

        // 主茎：优雅斜展的文人尤加利折枝
        const mainH =
            (isNarrow
                ? 214
                : archetype === 1
                ? 495
                : archetype === 2
                ? 455
                : 475) * S;
        const p0 = isPortraitNarrow
            ? { x: w + 12 * S, y: h * rand(0.106, 0.122) }
            : isNarrow
            ? { x: rootX + 4 * S, y: rootY }
            : { x: rootX - rand(62, 78) * S, y: rootY };
        const p3 = isPortraitNarrow
            ? { x: portraitX(rand(0.24, 0.29)), y: h * rand(0.326, 0.352) }
            : isNarrow
            ? { x: w - rand(208, 238) * S, y: rootY - rand(194, 216) * S }
            : {
                x: w -
                    rand(
                            archetype === 1 ? 355 : 368,
                            archetype === 1 ? 395 : 408,
                        ) * S,
                y: h - mainH,
            };
        const main = isPortraitNarrow
            ? sampleWoodyBranch(
                [
                    { x: w + 12 * S, y: h * rand(0.106, 0.122) },
                    { x: portraitX(rand(0.75, 0.79)), y: h * rand(0.190, 0.210) },
                    { x: portraitX(rand(0.51, 0.56)), y: h * rand(0.292, 0.314) },
                    { x: portraitX(rand(0.24, 0.29)), y: h * rand(0.320, 0.344) },
                ],
                {
                    steps: 38,
                    widthStart: 3.1 * S,
                    widthEnd: 0.72 * S,
                    t0: 0.0,
                    t1: 0.46,
                    flexSpan: 0.96,
                    phase: 0,
                    wobble: 0.55 * S,
                    segCurve: 0.09,
                    forkNodes: [0.30],
                },
                rng,
            )
            : sampleBranch(
                p0,
                {
                    x: p0.x - (isNarrow ? 18 : 32) * S,
                    y: p0.y - mainH * 0.44,
                },
                {
                    x: p3.x + (isNarrow ? 52 : 96) * S,
                    y: p3.y + (isNarrow ? 12 : 18) * S,
                },
                p3,
                {
                    steps: 38,
                    widthStart: (isNarrow ? 2.4 : 3.3) * S,
                    widthEnd: 0.46 * S,
                    t0: 0.0,
                    t1: 0.46,
                    flexSpan: 0.96,
                    phase: 0,
                    wobble: 1.0 * S * scale,
                },
                rng,
            );
        branches.push(main);

        // 伴茎：与主茎构成开阔扇形留白
        const compH = (isNarrow ? 156 : 385) * S;
        const c0 = isPortraitNarrow
            ? { x: w + 12 * S, y: h * rand(0.190, 0.210) }
            : isNarrow
            ? { x: rootX + 6 * S, y: rootY + 12 * S }
            : { x: rootX - rand(8, 18) * S, y: rootY };
        const c3 = isPortraitNarrow
            ? { x: portraitX(rand(0.57, 0.63)), y: h * rand(0.352, 0.378) }
            : isNarrow
            ? { x: w - rand(118, 144) * S, y: rootY - compH }
            : { x: w - rand(135, 170) * S, y: h - compH };
        const companion = isPortraitNarrow
            ? sampleWoodyBranch(
                [
                    c0,
                    { x: portraitX(rand(0.79, 0.84)), y: h * rand(0.285, 0.305) },
                    c3,
                ],
                {
                    steps: 30,
                    widthStart: 2.2 * S,
                    widthEnd: 0.62 * S,
                    t0: 0.06,
                    t1: 0.50,
                    flexSpan: 0.90,
                    phase: 1.15,
                    wobble: 0.50 * S,
                    segCurve: 0.085,
                },
                rng,
            )
            : sampleBranch(
                c0,
                {
                    x: c0.x - (isNarrow ? 6 : 10) * S,
                    y: c0.y - compH * 0.42,
                },
                {
                    x: c3.x + (isNarrow ? 16 : 28) * S,
                    y: c3.y + compH * 0.24,
                },
                c3,
                {
                    steps: 30,
                    widthStart: (isNarrow ? 1.85 : 2.45) * S,
                    widthEnd: 0.42 * S,
                    t0: 0.06,
                    t1: 0.50,
                    flexSpan: 0.90,
                    phase: 1.15,
                    wobble: 0.9 * S * scale,
                },
                rng,
            );
        branches.push(companion);

        // 主茎中段轻柔侧叉（桌面端向左略仰 18° 舒展；竖屏右上短叉打破双茎平行）
        let fork: BranchData | null = null;
        if (!isNarrow || isPortraitNarrow) {
            const fU = isPortraitNarrow ? 0.30 : 0.44;
            const fIdx = branchIndex(main, fU);
            const fAnc = main.points[fIdx];
            const fLen = 148 * S;
            const fp3 = isPortraitNarrow
                ? { x: portraitX(rand(0.59, 0.64)), y: h * rand(0.142, 0.162) }
                : {
                    x: fAnc.x - fLen * 0.94,
                    y: Math.max(h * 0.48, fAnc.y - fLen * 0.30),
                };
            const ft0 = branchTime(main, fU);
            const parentWAtU = lerp(main.widthStart, main.widthEnd, fU);
            fork = sampleBranch(
                { x: fAnc.x, y: fAnc.y },
                isPortraitNarrow
                    ? lerpPoint(fAnc, fp3, 0.40, 4 * S, -10 * S)
                    : lerpPoint(fAnc, fp3, 0.38, -8 * S, -14 * S),
                isPortraitNarrow
                    ? lerpPoint(fAnc, fp3, 0.74, 0, -5 * S)
                    : lerpPoint(fAnc, fp3, 0.74, 4 * S, -8 * S),
                fp3,
                {
                    steps: isPortraitNarrow ? 18 : 20,
                    widthStart: Math.min(
                        (isPortraitNarrow ? 1.45 : 1.55) * S,
                        Math.max(0.65 * S, parentWAtU * 0.66),
                    ),
                    widthEnd: (isPortraitNarrow ? 0.40 : 0.42) * S,
                    t0: ft0,
                    t1: ft0 + 0.24,
                    flexSpan: 0.65,
                    phase: 2.3,
                    wobble: (isPortraitNarrow ? 0.65 : 0.8) * S,
                    parentRef: { branch: main, idx: fIdx },
                },
                rng,
            );
            branches.push(fork);
        }

        // 疏朗对生叶排布：墨青相生，露出纤细墨茎
        const populateOppositePairs = (
            branch: BranchData,
            nodes: readonly number[],
            baseR: number,
            tipR: number,
            tints: readonly (readonly [TintRole, TintRole])[],
            addTipLeaf: boolean,
        ) => {
            nodes.forEach((u, ni) => {
                const frac = nodes.length > 1 ? ni / (nodes.length - 1) : 1;
                const r = lerp(baseR, tipR, frac) * S * scale;
                const [leftTint, rightTint] = tints[ni % tints.length];
                const lIdx = branchIndex(branch, u);
                const lt = branchTime(branch, u, 0.03);
                const spread = lerp(0.84, 0.62, frac);

                pushEucalyptusLeaf(ornaments, {
                    ghost: false,
                    branch,
                    idx: lIdx,
                    angleOffset: -spread +
                        rand(
                            isPortraitNarrow ? -0.14 : -0.07,
                            isPortraitNarrow ? 0.14 : 0.07,
                        ),
                    rx: r * rand(0.92, 1.08),
                    ry: r * 0.90 * rand(0.92, 1.08),
                    stemLen: lerp(5.5, 3.6, frac) * S * scale,
                    tint: leftTint,
                    profile: isPortraitNarrow ? ni % 2 === 1 : ni % 3 === 1,
                    t0: lt,
                    t1: lt + 0.34,
                    phase: rand(0, 6.28),
                });
                pushEucalyptusLeaf(ornaments, {
                    ghost: false,
                    branch,
                    idx: lIdx,
                    angleOffset: spread +
                        rand(
                            isPortraitNarrow ? -0.14 : -0.07,
                            isPortraitNarrow ? 0.14 : 0.07,
                        ),
                    rx: r * rand(0.90, 1.06),
                    ry: r * 0.88 * rand(0.90, 1.06),
                    stemLen: lerp(5.5, 3.6, frac) * S * scale,
                    tint: rightTint,
                    profile: isPortraitNarrow ? ni % 2 === 0 : ni % 3 === 2,
                    t0: lt + 0.04,
                    t1: lt + 0.38,
                    phase: rand(0, 6.28),
                });
            });

            if (addTipLeaf) {
                const lt = branch.t1 - 0.02;
                const r = tipR * 0.86 * S * scale;
                pushEucalyptusLeaf(ornaments, {
                    ghost: false,
                    branch,
                    idx: branch.points.length - 1,
                    angleOffset: rand(-0.14, 0.14),
                    rx: r,
                    ry: r * 0.88,
                    stemLen: 3.4 * S * scale,
                    tint: "accent",
                    profile: false,
                    t0: lt,
                    t1: lt + 0.32,
                    phase: rand(0, 6.28),
                });
            }
        };

        // 主茎与侧叉通体霜青与雾蓝相生（零脏灰鹅卵石斑点），伴茎淡墨灰青托底
        populateOppositePairs(
            main,
            isNarrow
                ? [0.32, 0.58, 0.83]
                : [0.28, 0.44, 0.58, 0.73, 0.86, 0.96],
            isNarrow ? 16.5 : 20.8,
            isNarrow ? 12.0 : 13.2,
            [
                ["sub", "accent"],
                ["accent", "sub"],
                ["accent", "accent"],
                ["sub", "accent"],
                ["accent", "sub"],
                ["accent", "accent"],
            ],
            true,
        );

        populateOppositePairs(
            companion,
            isNarrow ? [0.40, 0.74] : [0.36, 0.60, 0.82],
            isNarrow ? 15.0 : 18.2,
            isNarrow ? 11.2 : 12.6,
            [
                ["ink", "sub"],
                ["sub", "ink"],
                ["ink", "sub"],
            ],
            true,
        );

        if (fork) {
            populateOppositePairs(
                fork,
                [0.44, 0.78],
                isPortraitNarrow ? 14.5 : 16.5,
                isPortraitNarrow ? 11.2 : 12.8,
                [
                    ["sub", "accent"],
                    ["accent", "sub"],
                ],
                true,
            );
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
        const { S, branches, ornaments } = gen;
        const eucLeaves = ornaments.filter(
            (o): o is EucalyptusOrnament =>
                o.kind === "eucalyptus" && !o.ghost && !o.midground &&
                !o.profile,
        );
        const outwardLeaf = eucLeaves.find(
            (o) => o.branch === fgBranches[2] && o.angleOffset < 0,
        ) ?? eucLeaves.find((o) => o.angleOffset < -0.5) ?? eucLeaves[0];
        const mainBranch = fgBranches[0] ?? branches[0];
        const dewBranch = outwardLeaf?.branch ?? mainBranch;
        const threadPeer = fgBranches[2] ?? fgBranches[1];
        const silkThread = threadPeer && threadPeer !== mainBranch
            ? {
                branchA: mainBranch,
                idxA: Math.max(1, branchIndex(mainBranch, 0.52)),
                branchB: threadPeer,
                idxB: Math.max(1, branchIndex(threadPeer, 0.42)),
            }
            : undefined;
        return {
            visitorAnchor: {
                kind: "dew-or-firefly",
                branch: dewBranch,
                idx: outwardLeaf?.idx ??
                    Math.max(1, branchIndex(dewBranch, 0.56)),
                tipOffsetX: 12 * S,
                tipOffsetY: 16 * S,
                ornament: outwardLeaf,
                silkThread,
                fireflies,
            },
            rewardAnchor: {
                kind: "eucalyptus",
                branch: mainBranch,
                idx: Math.max(1, mainBranch.points.length - 1),
                budIndices: [],
            },
        };
    },

    drawOrnament(ctx, o, wx, wy, angle, op, pal, layerA, afterWash): void {
        if (o.kind !== "eucalyptus") return;
        drawEucalyptusLeaf(ctx, wx, wy, angle, o, op, pal, layerA, afterWash);
    },

    traceDrifterPath(ctx: CanvasRenderingContext2D, size: number): void {
        ctx.beginPath();
        ctx.ellipse(0, 0, size * 0.82, size * 0.72, 0, 0, Math.PI * 2);
    },

    drawReward(ctx, scene, reward, tipPt, bloomP, pal): void {
        const s = scene.scale;
        for (const angleOffset of [-0.58, 0.56]) {
            drawEucalyptusLeaf(
                ctx,
                tipPt.x,
                tipPt.y,
                tipPt.angle + angleOffset,
                {
                    kind: "eucalyptus",
                    branch: reward.branch,
                    idx: reward.idx,
                    ghost: false,
                    t0: 0,
                    t1: 1,
                    phase: 0.9,
                    angleOffset,
                    tint: "accent",
                    profile: false,
                    push: 0,
                    vel: 0,
                    rx: 12 * s * bloomP,
                    ry: 10.5 * s * bloomP,
                    stemLen: 4 * s,
                },
                bloomP,
                pal,
                1.0,
            );
        }
    },
};
