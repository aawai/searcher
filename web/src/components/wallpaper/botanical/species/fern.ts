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
    FernCrozierOrnament,
    FernPinnaOrnament,
    FireflySeed,
    Point2D,
    TintRole,
} from "../types.ts";

function drawFernPinna(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    angle: number,
    o: FernPinnaOrnament,
    p: number,
    pal: BotanicalPalette,
    layerA: number,
    afterWash?: (ctx: CanvasRenderingContext2D) => void,
): void {
    const growP = easeOutCubic(clamp(p / 0.72, 0, 1));
    const detailP = easeOutCubic(clamp((p - 0.38) / 0.62, 0, 1));
    if (growP <= 0.02) return;

    const len = o.len * growP;
    const hw = o.width * (0.56 + 0.44 * growP);
    const spineY = (t: number) => o.curve * len * Math.pow(t, 1.55);
    const tipY = spineY(1.0);

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);

    // 写意墨蕨羽片：一笔流畅光滑披针弧叶，基部微润贴轴、向梢端优雅前弯收锋（零破浪锯齿）
    const tracePinna = () => {
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.bezierCurveTo(
            len * 0.16,
            -hw * 1.18 + spineY(0.16),
            len * 0.58,
            -hw * 0.72 + spineY(0.58),
            len,
            tipY,
        );
        ctx.bezierCurveTo(
            len * 0.58,
            hw * 0.56 + spineY(0.58),
            len * 0.14,
            hw * 1.04 + spineY(0.14),
            0,
            0,
        );
        ctx.closePath();
    };

    // 1. 宣纸渗化淡底晕
    if (!o.ghost) {
        ctx.save();
        ctx.translate(0.9, 0.6);
        tracePinna();
        ctx.fillStyle = pal.fill(o.tint, 0.34 * growP * layerA * o.inkWeight);
        ctx.fill();
        ctx.restore();
    }

    // 2. 饱润松烟翠撞水主晕染
    tracePinna();
    fillRadialWash(
        ctx,
        len * 0.16,
        spineY(0.16),
        Math.max(0.8, hw * 0.25),
        len * 0.44,
        spineY(0.44),
        Math.max(2, len * 0.98),
        [
            [0, pal.wash(o.tint, 1.28 * growP * layerA * o.inkWeight)],
            [0.54, pal.fill(o.tint, 1.06 * growP * layerA * o.inkWeight)],
            [1, pal.fill(o.tint, 0.32 * growP * layerA * o.inkWeight)],
        ],
    );

    // 3. 温润淡竹伴色微透（去除灰干瘪感）
    if (!o.ghost) {
        tracePinna();
        fillRadialWash(
            ctx,
            o.tint === "ink" ? len * 0.58 : len * 0.14,
            spineY(0.3),
            0.5,
            len * 0.36,
            spineY(0.36),
            Math.max(2, len * 0.62),
            [
                [
                    0,
                    pal.wash(
                        "sub",
                        (o.tint === "ink" ? 0.34 : 0.50) * growP * layerA,
                    ),
                ],
                [1, pal.fill("sub", 0)],
            ],
        );
    }

    // 4. 没骨错位副笔触（柔润宣纸质感）
    if (!o.ghost) {
        ctx.save();
        ctx.rotate(0.032 * Math.sin(o.phase * 1.9 + 0.4));
        ctx.scale(0.93, 0.91);
        tracePinna();
        ctx.fillStyle = pal.wash(
            o.tint,
            0.44 * growP * layerA * o.inkWeight,
        );
        ctx.fill();
        ctx.restore();
    }

    // 5. 轻柔水渍边与工笔细廓（克制不过硬）
    if (!o.ghost && growP > 0.4) {
        strokeWaterline(ctx, o.tint, pal, 1, 0.36 * growP * layerA, len);
        tracePinna();
        strokeGongbiOutline(ctx, o.tint, pal, growP * layerA, 0.52);
    }

    afterWash?.(ctx);

    // 6. 一笔极细淡墨中脉
    if (detailP > 0.04 && !o.ghost) {
        ctx.beginPath();
        ctx.moveTo(0.8, 0);
        ctx.quadraticCurveTo(
            len * 0.48,
            spineY(0.48),
            len * 0.86 * detailP,
            spineY(0.86) * detailP,
        );
        ctx.strokeStyle = pal.stroke("ink", 0.38 * detailP * layerA);
        ctx.lineWidth = Math.max(0.30, hw * 0.068);
        ctx.lineCap = "round";
        ctx.stroke();
    }

    ctx.restore();
}

function drawFernCrozier(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    angle: number,
    o: FernCrozierOrnament,
    p: number,
    pal: BotanicalPalette,
    layerA: number,
): void {
    const growP = easeOutCubic(clamp(p / 0.80, 0, 1));
    if (growP <= 0.03) return;

    const r0 = o.size;
    const totalTheta = o.curlTurns * Math.PI * 2 * growP;
    const steps = 32;
    const dir = o.side;

    // 极简淡墨嫩芽小卷：纯水墨细笔收锋 + 极淡青晕，零荧光、零珠串
    const cx = 0;
    const cy = dir * r0;
    const spine: Point2D[] = [];
    for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const theta = u * totalTheta;
        const rad = r0 * Math.pow(0.24, u);
        const a = -dir * Math.PI * 0.5 + dir * theta;
        spine.push({
            x: cx + Math.cos(a) * rad,
            y: cy + Math.sin(a) * rad,
        });
    }
    if (spine.length < 3) return;

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);

    // 极淡卷心水墨微晕
    ctx.beginPath();
    ctx.arc(cx, cy, r0 * 0.82, 0, Math.PI * 2);
    fillRadialWash(
        ctx,
        cx,
        cy,
        0.5,
        cx,
        cy,
        Math.max(2, r0 * 0.92),
        [
            [0, pal.wash(o.tint, 0.36 * growP * layerA)],
            [0.65, pal.fill(o.tint, 0.20 * growP * layerA)],
            [1, pal.fill(o.tint, 0)],
        ],
    );

    // 连续平滑渐细纯墨缎带卷茎
    const upper: Point2D[] = [];
    const lower: Point2D[] = [];
    for (let i = 0; i < spine.length; i++) {
        const u = i / (spine.length - 1);
        const prev = spine[Math.max(0, i - 1)];
        const next = spine[Math.min(spine.length - 1, i + 1)];
        const tang = Math.atan2(next.y - prev.y, next.x - prev.x);
        const nx = -Math.sin(tang);
        const ny = Math.cos(tang);
        const hw = Math.max(0.26, lerp(1.15, 0.34, u) * (r0 / 10));
        upper.push({ x: spine[i].x + nx * hw, y: spine[i].y + ny * hw });
        lower.push({ x: spine[i].x - nx * hw, y: spine[i].y - ny * hw });
    }
    ctx.beginPath();
    ctx.moveTo(upper[0].x, upper[0].y);
    for (let i = 1; i < upper.length; i++) ctx.lineTo(upper[i].x, upper[i].y);
    for (let i = lower.length - 1; i >= 0; i--) {
        ctx.lineTo(lower[i].x, lower[i].y);
    }
    ctx.closePath();
    ctx.fillStyle = pal.inkGrade("nong", 0.72 * growP * layerA);
    ctx.fill();

    ctx.restore();
}

function pushPinna(
    ornaments: BotanicalOrnament[],
    opts: Omit<FernPinnaOrnament, "kind" | "push" | "vel">,
): void {
    ornaments.push({ kind: "fernPinna", ...opts, push: 0, vel: 0 });
}

function populateFrondPinnae(
    gen: BotanicalSceneGenContext,
    frond: BranchData,
    opts: {
        readonly pairs: number;
        readonly uStart: number;
        readonly uEnd: number;
        readonly maxLen: number;
        readonly maxWidth: number;
        readonly ghost: boolean;
        readonly midground?: boolean;
        readonly role: "hero" | "companion" | "ghost";
        readonly organicMobile?: boolean;
    },
): void {
    const { rand, ornaments } = gen;
    const {
        pairs,
        uStart,
        uEnd,
        maxLen,
        maxWidth,
        ghost,
        midground,
        role,
        organicMobile,
    } = opts;

    for (let i = 0; i < pairs; i++) {
        const frac = pairs > 1 ? i / (pairs - 1) : 1;
        const u = organicMobile
            ? lerp(uStart, uEnd, Math.pow(frac, 0.88))
            : lerp(uStart, uEnd, frac);
        // 经典蕨类梭形羽状复叶包络：竖屏强化长披针纺锤起伏，打破拉链感
        const env = organicMobile
            ? Math.pow(
                Math.sin(Math.pow(frac, 0.72) * Math.PI * 0.94 + 0.10),
                1.15,
            )
            : Math.sin(Math.pow(frac, 0.76) * Math.PI * 0.90 + 0.16);
        const pinnaLen = maxLen *
            (organicMobile ? (0.20 + 0.80 * env) : (0.24 + 0.76 * env));
        const pinnaW = maxWidth * (0.44 + 0.56 * env);
        const spread = lerp(1.04, 0.50, frac);
        const lIdx = branchIndex(frond, u);
        const lt = branchTime(frond, u, 0.03);

        for (const side of [-1, 1] as const) {
            const staggerStep = organicMobile ? (i % 2 === 0 ? 2 : 1) : 1;
            const staggerIdx = side === 1
                ? Math.min(frond.points.length - 2, lIdx + staggerStep)
                : lIdx;
            // 整羽分层设色：主羽通体松烟清翠（仅最底两对背阴过渡 sub），伴羽通体静谧淡墨影羽
            const tint: TintRole = role === "ghost"
                ? "ink"
                : role === "hero"
                ? (i < 2 ? "sub" : "accent")
                : (i >= pairs - 3 ? "sub" : "ink");

            pushPinna(ornaments, {
                ghost,
                midground,
                branch: frond,
                idx: staggerIdx,
                side,
                angleOffset: side * spread +
                    rand(
                        organicMobile ? -0.09 : -0.04,
                        organicMobile ? 0.09 : 0.04,
                    ),
                len: pinnaLen *
                    rand(
                        organicMobile ? 0.86 : 0.95,
                        organicMobile ? 1.12 : 1.05,
                    ),
                width: pinnaW * rand(0.92, 1.08),
                curve: side *
                    (organicMobile
                        ? lerp(-0.11, -0.18, frac)
                        : lerp(-0.09, -0.13, frac)),
                whip: organicMobile ? side * lerp(0.04, 0.11, frac) : 0,
                inkWeight: ghost ? 0.72 : lerp(0.92, 1.04, env),
                feibai: false,
                tint,
                profile: organicMobile
                    ? (i + (side === 1 ? 1 : 0)) % 3 === 0
                    : false,
                t0: lt + (side === 1 ? 0.02 : 0),
                t1: lt + 0.30 + (side === 1 ? 0.02 : 0),
                phase: rand(0, 6.28),
            });
        }
    }

    // 梢端收笔尖叶
    const tipT = frond.t1 - 0.02;
    pushPinna(ornaments, {
        ghost,
        midground,
        branch: frond,
        idx: frond.points.length - 1,
        side: 1,
        angleOffset: rand(-0.06, 0.06),
        len: maxLen * 0.30,
        width: maxWidth * 0.44,
        curve: -0.04,
        whip: 0,
        inkWeight: ghost ? 0.70 : 0.96,
        feibai: false,
        tint: role === "hero" ? "accent" : role === "companion" ? "sub" : "ink",
        profile: false,
        t0: tipT,
        t1: tipT + 0.28,
        phase: rand(0, 6.28),
    });
}

export const fernSpecies: BotanicalSpeciesModule = {
    species: "fern",

    populateEchoOrnaments(
        gen: BotanicalSceneGenContext,
        echo: BranchData,
        echoScale: number,
    ): void {
        const { S } = gen;
        populateFrondPinnae(gen, echo, {
            pairs: 6,
            uStart: 0.26,
            uEnd: 0.92,
            maxLen: 36 * S * echoScale,
            maxWidth: 4.6 * S * echoScale,
            ghost: echo.ghost,
            midground: echo.midground,
            role: echo.ghost ? "ghost" : "companion",
        });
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
        } = gen;
        const scale = isPortraitNarrow ? 0.86 : isNarrow ? 0.80 : 1;

        // 远景淡墨虚羽（竖屏为临涧石壁上方悬垂虚羽；桌面/横屏为最右侧垫底）
        const g0 = isPortraitNarrow
            ? { x: w + 10 * S, y: h * rand(0.090, 0.100) }
            : isNarrow
            ? { x: rootX + 8 * S, y: rootY - 10 * S }
            : { x: rootX - 4 * S, y: rootY - 22 * S };
        const g3 = isPortraitNarrow
            ? { x: portraitX(rand(0.63, 0.69)), y: h * rand(0.160, 0.185) }
            : isNarrow
            ? { x: w - rand(105, 132) * S, y: rootY - rand(168, 192) * S }
            : { x: w - rand(115, 148) * S, y: h - rand(425, 465) * S };
        const ghost = sampleBranch(
            g0,
            isPortraitNarrow
                ? lerpPoint(g0, g3, 0.36, -10 * S, -10 * S)
                : {
                    x: g0.x - (isNarrow ? 6 : 10) * S,
                    y: g0.y - (isNarrow ? 105 : 215) * S,
                },
            isPortraitNarrow
                ? lerpPoint(g0, g3, 0.72, -5 * S, -5 * S)
                : {
                    x: g3.x + (isNarrow ? 28 : 44) * S,
                    y: g3.y - (isNarrow ? 8 : 14) * S,
                },
            g3,
            {
                steps: 40,
                widthStart: (isPortraitNarrow ? 1.5 : isNarrow ? 0.95 : 1.15) *
                    S,
                widthEnd: 0.34 * S,
                t0: 0.08,
                t1: 0.50,
                flexSpan: 1.05,
                phase: 2.1,
                ghost: true,
                wobble: 0.7 * S * scale,
            },
            rng,
        );
        branches.push(ghost);
        populateFrondPinnae(gen, ghost, {
            pairs: isNarrow ? 6 : 9,
            uStart: 0.28,
            uEnd: 0.94,
            maxLen: (isPortraitNarrow ? 32 : isNarrow ? 34 : 44) * S * scale,
            maxWidth: (isNarrow ? 4.4 : 5.2) * S * scale,
            ghost: true,
            role: "ghost",
            organicMobile: isPortraitNarrow,
        });

        // 伴羽：通体静谧淡墨影羽（竖屏从右侧下垂拱出，清晰落于主羽右下方开阔留白）
        const compH = (isNarrow ? 152 : 370) * S;
        const c0 = isPortraitNarrow
            ? { x: w + 10 * S, y: h * rand(0.175, 0.195) }
            : isNarrow
            ? { x: rootX + 6 * S, y: rootY + 10 * S }
            : { x: rootX - rand(16, 26) * S, y: rootY };
        const c3 = isPortraitNarrow
            ? { x: portraitX(rand(0.54, 0.60)), y: h * rand(0.345, 0.372) }
            : isNarrow
            ? { x: w - rand(132, 158) * S, y: rootY - compH }
            : { x: w - rand(170, 205) * S, y: h - compH };
        const companion = sampleBranch(
            c0,
            isPortraitNarrow
                ? lerpPoint(c0, c3, 0.38, -14 * S, -10 * S)
                : {
                    x: c0.x - (isNarrow ? 4 : 6) * S,
                    y: c0.y - compH * 0.52,
                },
            isPortraitNarrow
                ? lerpPoint(c0, c3, 0.72, -6 * S, -4 * S)
                : {
                    x: c3.x + (isNarrow ? 24 : 38) * S,
                    y: c3.y - (isNarrow ? 8 : 14) * S,
                },
            c3,
            {
                steps: 40,
                widthStart: (isNarrow ? 1.50 : 1.95) * S,
                widthEnd: 0.34 * S,
                t0: 0.08,
                t1: 0.52,
                flexSpan: 0.95,
                phase: 1.35,
                wobble: 0.65 * S * scale,
            },
            rng,
        );
        branches.push(companion);
        populateFrondPinnae(gen, companion, {
            pairs: isPortraitNarrow ? 9 : isNarrow ? 7 : 11,
            uStart: isPortraitNarrow ? 0.16 : 0.24,
            uEnd: 0.94,
            maxLen: (isPortraitNarrow ? 36 : isNarrow ? 40 : 52) * S * scale,
            maxWidth: (isNarrow ? 4.8 : 6.0) * S * scale,
            ghost: false,
            role: "companion",
            organicMobile: isPortraitNarrow,
        });

        // 竖屏伴羽基部补 1 枚极淡细嫩拳卷，点缀自然生机
        if (isPortraitNarrow) {
            const czIdx = branchIndex(companion, 0.20);
            const czT = branchTime(companion, 0.20, 0.06);
            gen.ornaments.push({
                kind: "fernCrozier",
                ghost: true,
                branch: companion,
                idx: czIdx,
                side: -1,
                size: 9.5 * S,
                curlTurns: 1.25,
                angleOffset: -0.58,
                tint: "sub",
                profile: false,
                t0: czT,
                t1: czT + 0.34,
                phase: rand(0, 6.28),
                push: 0,
                vel: 0,
            });
        }

        // 主羽：通体清润松烟翠羽（竖屏为临涧石壁垂拱翠羽，向左下方弹性抛物线探出）
        const heroH =
            (isNarrow
                ? 204
                : archetype === 1
                ? 480
                : archetype === 2
                ? 440
                : 460) * S;
        const h0 = isPortraitNarrow
            ? { x: w + 12 * S, y: h * rand(0.132, 0.150) }
            : isNarrow
            ? { x: rootX + 4 * S, y: rootY }
            : { x: rootX - rand(68, 84) * S, y: rootY };
        const h3 = isPortraitNarrow
            ? { x: portraitX(rand(0.24, 0.30)), y: h * rand(0.328, 0.356) }
            : isNarrow
            ? { x: w - rand(238, 268) * S, y: rootY - rand(180, 202) * S }
            : {
                x: w -
                    rand(
                            archetype === 1 ? 425 : 435,
                            archetype === 1 ? 455 : 465,
                        ) * S,
                y: h - heroH,
            };
        const hero = sampleBranch(
            h0,
            isPortraitNarrow
                ? {
                    x: lerp(h0.x, h3.x, 0.36),
                    y: h0.y - 6 * S,
                }
                : {
                    x: h0.x - (isNarrow ? 30 : 58) * S,
                    y: h0.y - heroH * 0.66,
                },
            isPortraitNarrow
                ? {
                    x: lerp(h0.x, h3.x, 0.72),
                    y: lerp(h0.y, h3.y, 0.72) - 8 * S,
                }
                : {
                    x: h3.x + (isNarrow ? 88 : 165) * S,
                    y: h3.y - (isNarrow ? 24 : 46) * S,
                },
            h3,
            {
                steps: 44,
                widthStart: (isNarrow ? 1.90 : 2.55) * S,
                widthEnd: 0.36 * S,
                t0: 0.0,
                t1: 0.46,
                flexSpan: 1.0,
                phase: 0,
                wobble: 0.75 * S * scale,
            },
            rng,
        );
        branches.push(hero);
        populateFrondPinnae(gen, hero, {
            pairs: isPortraitNarrow ? 12 : isNarrow ? 9 : 14,
            uStart: isPortraitNarrow ? 0.14 : 0.22,
            uEnd: 0.95,
            maxLen: (isPortraitNarrow ? 44 : isNarrow ? 50 : 68) * S * scale,
            maxWidth: (isNarrow ? 6.0 : 7.4) * S * scale,
            ghost: false,
            role: "hero",
            organicMobile: isPortraitNarrow,
        });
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
        const heroPinnae = ornaments.filter(
            (o): o is FernPinnaOrnament =>
                o.kind === "fernPinna" && !o.ghost && !o.midground &&
                o.side === -1,
        );
        const dewPinna = heroPinnae[Math.floor(heroPinnae.length * 0.52)] ??
            heroPinnae[0];
        const heroBranch = fgBranches[0] ?? branches[0];
        const perchBranch = fgBranches[1] ?? heroBranch;
        const primaryIdx = Math.max(2, branchIndex(perchBranch, 0.82));
        const dewBranch = dewPinna?.branch ?? heroBranch;
        const perches: Array<{ readonly branch: BranchData; readonly idx: number }> =
            [{ branch: perchBranch, idx: primaryIdx }];
        if (heroBranch !== perchBranch) {
            perches.push({
                branch: heroBranch,
                idx: Math.max(2, branchIndex(heroBranch, 0.76)),
            });
        }
        perches.push({
            branch: perchBranch,
            idx: Math.max(2, branchIndex(perchBranch, 0.56)),
        });
        return {
            visitorAnchor: {
                kind: "damselfly",
                branch: perchBranch,
                idx: primaryIdx,
                perches,
                dew: {
                    branch: dewBranch,
                    idx: dewPinna?.idx ??
                        Math.max(1, branchIndex(dewBranch, 0.58)),
                    tipOffsetX: 16 * S,
                    tipOffsetY: 10 * S,
                    ornament: dewPinna,
                },
                fireflies,
            },
            rewardAnchor: {
                kind: "fern",
                branch: heroBranch,
                idx: Math.max(1, heroBranch.points.length - 1),
                budIndices: [],
            },
        };
    },

    drawOrnament(ctx, o, wx, wy, angle, op, pal, layerA, afterWash): void {
        if (o.kind === "fernPinna") {
            drawFernPinna(ctx, wx, wy, angle, o, op, pal, layerA, afterWash);
        } else if (o.kind === "fernCrozier") {
            drawFernCrozier(ctx, wx, wy, angle, o, op, pal, layerA);
        }
    },

    traceDrifterPath(ctx: CanvasRenderingContext2D, size: number): void {
        ctx.beginPath();
        ctx.moveTo(-size * 0.9, 0);
        ctx.quadraticCurveTo(0, -size * 0.42, size * 0.9, 0);
        ctx.quadraticCurveTo(0, size * 0.42, -size * 0.9, 0);
        ctx.closePath();
    },

    drawReward(ctx, scene, reward, tipPt, bloomP, pal): void {
        const s = scene.scale;
        for (const side of [-1, 1] as const) {
            drawFernPinna(
                ctx,
                tipPt.x,
                tipPt.y,
                tipPt.angle + side * 0.48,
                {
                    kind: "fernPinna",
                    branch: reward.branch,
                    idx: reward.idx,
                    ghost: false,
                    t0: 0,
                    t1: 1,
                    phase: 1.1,
                    angleOffset: side * 0.48,
                    tint: "accent",
                    profile: false,
                    push: 0,
                    vel: 0,
                    side,
                    len: 28 * s * bloomP,
                    width: 4.2 * s * bloomP,
                    curve: side * 0.08,
                    inkWeight: 1.0,
                    whip: side * 0.04,
                    feibai: false,
                },
                bloomP,
                pal,
                1.0,
            );
        }
    },
};
