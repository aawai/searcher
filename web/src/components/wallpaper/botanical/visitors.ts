import type { BotanicalResonanceKind } from "../botanical-resonance.ts";
import { clamp, computeBranchWorldPoints, easeOutCubic } from "./physics.ts";
import { fillRadialWash } from "./strokes.ts";
import type {
    BotanicalOrnament,
    BotanicalPalette,
    BotanicalPointerState,
    BotanicalRewardAnchor,
    BotanicalRuntimeState,
    BotanicalScene,
    Drifter,
    FireflySeed,
} from "./types.ts";

export function spawnDrifter(
    scene: BotanicalScene,
    drifters: Drifter[],
    timeSec: number,
    windCalm: number,
    frameSeq: number,
    fromOrn: BotanicalOrnament | null = null,
    options?: {
        ambient?: boolean;
        width?: number;
        runtime?: BotanicalRuntimeState;
    },
): void {
    if (!scene.ornaments.length) return;
    const isAmbient = Boolean(options?.ambient);
    const width = options?.width ?? 0;
    const readOrnPoint = (orn: BotanicalOrnament) => {
        if (
            orn.branch.frameId === frameSeq &&
            orn.branch.worldCache &&
            orn.branch.worldCache.length === orn.branch.points.length
        ) {
            return orn.branch.worldCache[orn.idx];
        }
        return computeBranchWorldPoints(
            orn.branch,
            timeSec,
            false,
            windCalm,
            scene.scale,
            frameSeq,
            0,
            options?.runtime,
        )[orn.idx];
    };

    let cand = fromOrn;
    if (!cand) {
        const fgOrns = scene.ornaments.filter((o) => !o.ghost);
        let pool = fgOrns.length ? fgOrns : scene.ornaments;
        if (isAmbient && width >= 768) {
            const outerPool = pool.filter((o) => {
                const pt = o.branch.worldCache?.[o.idx] ??
                    o.branch.points[o.idx];
                return scene.side === "left"
                    ? pt.x <= width * 0.32
                    : pt.x >= width * 0.68;
            });
            if (outerPool.length > 0) {
                pool = outerPool;
            } else {
                let best = pool[0];
                let bestScore = -Infinity;
                for (const o of pool) {
                    const pt = o.branch.worldCache?.[o.idx] ??
                        o.branch.points[o.idx];
                    const score = scene.side === "left" ? -pt.x : pt.x;
                    if (score > bestScore) {
                        bestScore = score;
                        best = o;
                    }
                }
                pool = [best];
            }
        }
        cand = pool[Math.floor(Math.random() * pool.length)];
    }
    const wp = readOrnPoint(cand);
    const driftDir = scene.side === "left" ? 1 : -1;
    const subtleSpecies = scene.species === "eucalyptus" ||
        scene.species === "fern";
    drifters.push({
        species: scene.species,
        x: wp.x,
        y: wp.y,
        vx: driftDir *
            (isAmbient ? 7 + Math.random() * 6 : 14 + Math.random() * 14),
        vy: isAmbient ? 10 + Math.random() * 5 : 15 + Math.random() * 11,
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * (isAmbient ? 0.45 : 0.8),
        phase: Math.random() * Math.PI * 2,
        size: (isAmbient
            ? (subtleSpecies
                ? 6.4 + Math.random() * 2.8
                : 7.8 + Math.random() * 3.4)
            : 7 + Math.random() * 5) * scene.scale,
        tint: Math.random() < 0.55 ? "accent" : "sub",
        born: timeSec,
        life: isAmbient ? 10.5 + Math.random() * 3.0 : 6.5 + Math.random() * 3,
        ambient: isAmbient ? true : undefined,
        maxAlpha: isAmbient ? (subtleSpecies ? 0.54 : 0.58) : 0.8,
        focusFade: isAmbient ? 1 : undefined,
    });
}

export function drawDrifters(
    ctx: CanvasRenderingContext2D,
    scene: BotanicalScene,
    drifters: Drifter[],
    width: number,
    height: number,
    timeSec: number,
    dt: number,
    pal: BotanicalPalette,
    windForce = 0,
    searchFocused = false,
): boolean {
    const driftDir = scene.side === "left" ? 1 : -1;
    const fadeBand = Math.max(48, 76 * scene.scale);
    let ambientEnded = false;
    for (let i = drifters.length - 1; i >= 0; i--) {
        const d = drifters[i];
        const age = timeSec - d.born;
        const isAmbient = Boolean(d.ambient);
        if (age >= d.life || d.y > height + 40) {
            drifters.splice(i, 1);
            if (isAmbient) ambientEnded = true;
            continue;
        }
        if (d.species !== scene.species) continue;

        if (isAmbient && searchFocused) {
            d.focusFade = Math.max(0, (d.focusFade ?? 1) - dt * 1.25);
            if (d.focusFade <= 0.01) {
                drifters.splice(i, 1);
                ambientEnded = true;
                continue;
            }
        }

        if (d.species === "ginkgo" || d.species === "maple") {
            const pend = Math.sin(age * (isAmbient ? 1.75 : 2.25) + d.phase);
            const pendCos = Math.cos(age * (isAmbient ? 1.75 : 2.25) + d.phase);
            d.x += (d.vx * 0.68 + pend * (isAmbient ? 16 : 26) +
                windForce * driftDir * (isAmbient ? 18 : 26)) * dt;
            d.y += d.vy * (0.68 + 0.42 * Math.abs(pendCos)) * dt;
            d.rot += (d.vrot * 0.35 + pendCos * (isAmbient ? 0.82 : 1.15)) * dt;
        } else {
            d.x += (d.vx +
                Math.sin(timeSec * (isAmbient ? 1.15 : 1.45) + d.phase) *
                    (isAmbient ? 9 : 15) +
                windForce * driftDir * (isAmbient ? 18 : 28)) * dt;
            d.y += d.vy * dt;
            d.rot += d.vrot * dt;
        }

        let zoneFade = 1;
        if (isAmbient && width > 0) {
            if (width >= 768) {
                if (scene.side === "left") {
                    zoneFade = clamp((width * 0.38 - d.x) / fadeBand, 0, 1);
                } else {
                    zoneFade = clamp((d.x - width * 0.62) / fadeBand, 0, 1);
                }
            } else {
                const edgeBand = Math.max(16, 24 * scene.scale);
                zoneFade = clamp(
                    Math.min(d.x, width - d.x) / edgeBand,
                    0,
                    1,
                );
            }
            if (zoneFade <= 0.01) {
                drifters.splice(i, 1);
                ambientEnded = true;
                continue;
            }
        }

        const fadeIn = clamp(age / (isAmbient ? 1.0 : 0.6), 0, 1);
        const fadeOut = clamp((d.life - age) / (isAmbient ? 2.0 : 1.4), 0, 1);
        const alpha = fadeIn * fadeOut * zoneFade * (d.focusFade ?? 1) *
            (d.maxAlpha ?? 0.8);
        const flipY = 0.38 + 0.62 * Math.abs(Math.cos(timeSec * 1.9 + d.phase));

        ctx.save();
        ctx.translate(d.x, d.y);
        ctx.rotate(d.rot);
        ctx.scale(1, flipY);
        scene.module.traceDrifterPath(ctx, d.size);
        if (isAmbient) {
            fillRadialWash(ctx, 0, 0, 0.5, 0, 0, Math.max(2, d.size), [
                [0, pal.waterline(d.tint, alpha * 1.25)],
                [0.55, pal.wash(d.tint, alpha * 1.55)],
                [1, pal.fill(d.tint, 0)],
            ]);
            ctx.strokeStyle = pal.waterline("ink", alpha * 0.52);
            ctx.lineWidth = Math.max(0.45, 0.65 * scene.scale);
            ctx.stroke();
        } else {
            fillRadialWash(ctx, 0, 0, 0.5, 0, 0, Math.max(2, d.size), [
                [0, pal.wash(d.tint, alpha * 1.3)],
                [0.65, pal.fill(d.tint, alpha * 0.9)],
                [1, pal.fill(d.tint, 0)],
            ]);
        }
        ctx.restore();
    }
    return ambientEnded;
}

export function triggerBotanicalResonance(
    runtime: BotanicalRuntimeState,
    kind: BotanicalResonanceKind,
    timeSec: number,
    scene: BotanicalScene | null,
    drifters: Drifter[],
    windCalm: number,
    frameSeq: number,
    options?: { isDark?: boolean },
): void {
    const canScareVisitor = Boolean(
        scene?.visitorAnchor && scene.visitorAnchor.kind !== "dew-or-firefly",
    );
    const canDropDew = Boolean(
        scene?.visitorAnchor &&
            !options?.isDark &&
            (scene.visitorAnchor.kind === "dew-or-firefly" ||
                (scene.visitorAnchor.kind === "damselfly" &&
                    scene.visitorAnchor.dew)),
    );
    const applyBreeze = (
        strength: number,
        dv: number,
        boostFireflies = true,
    ) => {
        runtime.breezeImpulseStartSec = timeSec;
        runtime.breezeImpulseStrength = strength;
        runtime.windVel = clamp(runtime.windVel + dv, -6.5, 6.5);
        if (boostFireflies) runtime.fireflyBoostStartSec = timeSec;
    };
    const scareVisitor = (speed: number, vy: number) => {
        if (
            !canScareVisitor || !scene?.visitorAnchor ||
            runtime.visitorMode !== "perched"
        ) {
            return;
        }
        const flyDir = scene.side === "left" ? 1 : -1;
        runtime.visitorMode = "departing";
        runtime.visitorStateStartSec = timeSec;
        if (runtime.visitorX === 0 && runtime.visitorY === 0) {
            const pt = scene.visitorAnchor.branch.points[
                scene.visitorAnchor.idx
            ];
            if (pt) {
                runtime.visitorX = pt.x;
                runtime.visitorY = pt.y;
            }
        }
        runtime.visitorVx = speed * flyDir;
        runtime.visitorVy = vy;
    };
    const dropDew = () => {
        if (!canDropDew || runtime.dewState !== "hanging") return;
        runtime.dewState = "falling";
        runtime.dewStateStartSec = timeSec;
        runtime.dewFallDist = 0;
    };

    const visitReward = () => {
        if (
            !canScareVisitor || !scene?.visitorAnchor || !scene.rewardAnchor ||
            runtime.visitorMode !== "perched"
        ) {
            return;
        }
        if (options?.isDark && scene.visitorAnchor.kind !== "sparrow") return;
        const va = scene.visitorAnchor;
        const fromPt = runtime.visitorX !== 0 || runtime.visitorY !== 0
            ? { x: runtime.visitorX, y: runtime.visitorY }
            : va.branch.points[va.idx];
        const rewardPt = scene.rewardAnchor.branch.points[
            scene.rewardAnchor.idx
        ];
        if (!fromPt || !rewardPt) return;
        runtime.visitorMode = "roaming";
        runtime.roamKind = "reward-visit";
        runtime.visitorStateStartSec = timeSec;
        runtime.roamFromX = fromPt.x;
        runtime.roamFromY = fromPt.y;
        runtime.roamWaypointX = rewardPt.x;
        runtime.roamWaypointY = rewardPt.y - 24 * scene.scale;
        runtime.roamTargetPerchIdx = runtime.visitorPerchIdx;
        runtime.roamDurSec = 2.2;
        runtime.roamDidMidAction = false;
        runtime.nextRoamSec = timeSec + 22;
    };

    switch (kind) {
        case "quick-capture":
            applyBreeze(1.15, 3.8);
            if (scene && drifters.length < 4) {
                spawnDrifter(
                    scene,
                    drifters,
                    timeSec,
                    windCalm,
                    frameSeq,
                    null,
                );
            }
            scareVisitor(74, -62);
            dropDew();
            break;
        case "task-completed":
            applyBreeze(0.72, 2.4);
            dropDew();
            break;
        case "tasks-cleared":
            applyBreeze(1.35, 4.4);
            runtime.awakened = true;
            runtime.awakenStartSec = timeSec;
            runtime.haloPulseStartSec = timeSec;
            visitReward();
            break;
        case "theme-ripple":
            applyBreeze(0.9, 3.0, false);
            break;
        case "search-submit":
            applyBreeze(0.8, 2.7);
            scareVisitor(70, -58);
            dropDew();
            break;
        case "ai-thinking":
            runtime.gustDurationSec = 0;
            runtime.breezeImpulseStrength = 0;
            runtime.windVel *= 0.25;
            runtime.nextRoamSec = Math.max(runtime.nextRoamSec, timeSec + 6.0);
            break;
        case "ai-complete":
            applyBreeze(0.42, 1.5);
            runtime.haloPulseStartSec = timeSec;
            visitReward();
            break;
    }
}

export function drawSparrow(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    scale: number,
    alpha: number,
    pal: BotanicalPalette,
    flapping: boolean,
    timeSec: number,
    reducedMotion: boolean,
    facingRight = false,
    ambientClock = timeSec,
    resting = false,
): void {
    if (alpha <= 0.02) return;
    const s = scale;
    const clock = resting ? ambientClock * 0.6 : ambientClock;
    // Occasional gentle head glance & subtle tail/chest breath driven by monotonic ambient clock
    const glancePhase = clock % 5.5;
    const headTilt = reducedMotion || flapping || glancePhase > 1.5
        ? 0
        : Math.sin((glancePhase / 1.5) * Math.PI) * (resting ? 0.12 : 0.22);
    const tailBreath = reducedMotion || flapping
        ? 0
        : Math.sin(clock * 1.15) * (resting ? 0.035 : 0.065);
    const chestBreath = reducedMotion || flapping
        ? 1
        : 1 + 0.025 * Math.sin(clock * 1.4);
    const tailAngle = (reducedMotion || flapping ? -0.36 : -0.39) + tailBreath;

    ctx.save();
    ctx.translate(x, y);
    if (facingRight) ctx.scale(-1, 1);
    if (chestBreath !== 1) ctx.scale(1, chestBreath);

    if (!flapping) {
        ctx.strokeStyle = pal.inkGrade("jiao", 0.85 * alpha);
        ctx.lineWidth = Math.max(0.7, 0.9 * s);
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(-2 * s, -4 * s);
        ctx.lineTo(-3 * s, 0.5 * s);
        ctx.moveTo(2.5 * s, -4 * s);
        ctx.lineTo(2 * s, 0.5 * s);
        ctx.stroke();
    }

    // Stroke 1: Crisp upturned Xieyi tail brush
    ctx.save();
    ctx.translate(7 * s, -7 * s);
    ctx.rotate(tailAngle);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(7 * s, -2.5 * s, 14 * s, -3.2 * s);
    ctx.lineTo(12 * s, 1.4 * s);
    ctx.closePath();
    ctx.fillStyle = pal.inkGrade("nong", 0.86 * alpha);
    ctx.fill();
    ctx.restore();

    // Stroke 2: Boneless pale-ink belly wash
    ctx.beginPath();
    ctx.ellipse(0, -8 * s, 8.8 * s, 6.2 * s, -0.22, 0, Math.PI * 2);
    fillRadialWash(ctx, -2 * s, -9 * s, 0.5, 0, -8 * s, 11 * s, [
        [0, pal.wash("ink", 1.15 * alpha)],
        [0.7, pal.fill("ink", 0.9 * alpha)],
        [1, pal.fill("ink", 0.25 * alpha)],
    ]);

    // Warm ochre/accent throat dab
    ctx.beginPath();
    ctx.ellipse(-5 * s, -9.5 * s, 4.2 * s, 3.4 * s, -0.1, 0, Math.PI * 2);
    ctx.fillStyle = pal.wash("accent", 0.38 * alpha);
    ctx.fill();

    // Stroke 3: Head, beak & negative-space bright eye
    ctx.save();
    ctx.translate(-6.2 * s, -13.5 * s);
    ctx.rotate(headTilt);
    ctx.beginPath();
    ctx.arc(0, 0, 4.5 * s, 0, Math.PI * 2);
    ctx.fillStyle = pal.inkGrade("jiao", 0.88 * alpha);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(1.0 * s, 0.9 * s, 2.2 * s, 1.5 * s, 0.1, 0, Math.PI * 2);
    ctx.fillStyle = pal.highlight(0.75 * alpha);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-4.0 * s, -0.7 * s);
    ctx.lineTo(-8.0 * s, 0.4 * s);
    ctx.lineTo(-4.0 * s, 1.4 * s);
    ctx.closePath();
    ctx.fillStyle = pal.inkGrade("jiao", 0.92 * alpha);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(-1.6 * s, -0.7 * s, Math.max(0.9, 1.05 * s), 0, Math.PI * 2);
    ctx.fillStyle = pal.highlight(0.95 * alpha);
    ctx.fill();
    ctx.restore();

    // Stroke 4: Folded or flapping Xieyi wings
    if (flapping) {
        const flap = Math.sin(timeSec * 34) * 0.65;
        for (const side of [-1, 1] as const) {
            ctx.save();
            ctx.translate(-1 * s, -11 * s);
            ctx.rotate(-0.4 + flap * side);
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.quadraticCurveTo(6 * s, -14 * s, 14.5 * s, -8 * s);
            ctx.quadraticCurveTo(7 * s, -2 * s, 0, 0);
            ctx.fillStyle = pal.inkGrade("nong", 0.82 * alpha);
            ctx.fill();
            ctx.restore();
        }
    } else {
        ctx.beginPath();
        ctx.moveTo(-2 * s, -11.5 * s);
        ctx.quadraticCurveTo(5 * s, -12.8 * s, 10 * s, -6.5 * s);
        ctx.quadraticCurveTo(3 * s, -5.5 * s, -2 * s, -11.5 * s);
        ctx.fillStyle = pal.inkGrade("jiao", 0.86 * alpha);
        ctx.fill();
    }

    ctx.restore();
}

export function drawDragonfly(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    scale: number,
    alpha: number,
    pal: BotanicalPalette,
    flapping: boolean,
    timeSec: number,
    reducedMotion: boolean,
    facingRight = false,
    ambientClock = timeSec,
): void {
    if (alpha <= 0.02) return;
    const s = scale;
    const shimmerPhase = ambientClock % 6.5;
    const shimmer = reducedMotion || flapping || shimmerPhase > 0.9
        ? 0
        : Math.sin((shimmerPhase / 0.9) * Math.PI) *
            Math.sin(shimmerPhase * 32) * 0.14;
    const tailBob = reducedMotion || flapping
        ? 0
        : Math.sin(ambientClock * 1.1) * 0.055;

    ctx.save();
    ctx.translate(x, y);
    if (facingRight) ctx.scale(-1, 1);

    // Slender segmented autumn dragonfly abdomen (ink + warm vermilion/accent tail wash)
    ctx.save();
    ctx.rotate(-0.18 + tailBob);
    ctx.beginPath();
    ctx.moveTo(2 * s, -4.5 * s);
    ctx.quadraticCurveTo(10 * s, -5.8 * s, 19.5 * s, -3.2 * s);
    ctx.quadraticCurveTo(10.5 * s, -3.0 * s, 2 * s, -2.8 * s);
    ctx.closePath();
    fillRadialWash(ctx, 13 * s, -4.4 * s, 0.5, 11 * s, -4.4 * s, 11 * s, [
        [0, pal.wash("accent", 1.25 * alpha)],
        [0.65, pal.inkGrade("nong", 0.82 * alpha)],
        [1, pal.inkGrade("jiao", 0.88 * alpha)],
    ]);
    // Subtle abdominal segment ticks
    ctx.strokeStyle = pal.inkGrade("jiao", 0.65 * alpha);
    ctx.lineWidth = Math.max(0.45, 0.55 * s);
    ctx.beginPath();
    for (const segX of [6.5, 10.5, 14.5]) {
        ctx.moveTo(segX * s, -5.0 * s);
        ctx.lineTo(segX * s, -3.4 * s);
    }
    ctx.stroke();
    ctx.restore();

    // Fine perching legs when resting
    if (!flapping) {
        ctx.strokeStyle = pal.inkGrade("jiao", 0.72 * alpha);
        ctx.lineWidth = Math.max(0.45, 0.55 * s);
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(-1.2 * s, -3.2 * s);
        ctx.lineTo(-2.8 * s, 0.4 * s);
        ctx.moveTo(1.2 * s, -3.0 * s);
        ctx.lineTo(0.4 * s, 0.5 * s);
        ctx.stroke();
    }

    // Thorax & twin compound eyes
    ctx.beginPath();
    ctx.ellipse(0, -4.8 * s, 3.2 * s, 2.0 * s, -0.15, 0, Math.PI * 2);
    ctx.fillStyle = pal.inkGrade("jiao", 0.90 * alpha);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(-3.6 * s, -5.6 * s, 1.85 * s, 0, Math.PI * 2);
    ctx.fillStyle = pal.inkGrade("jiao", 0.92 * alpha);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(-4.1 * s, -6.1 * s, Math.max(0.45, 0.62 * s), 0, Math.PI * 2);
    ctx.fillStyle = pal.highlight(0.90 * alpha);
    ctx.fill();

    // Four spread gossamer wings (fore & hind pairs)
    const beat = flapping ? Math.sin(timeSec * 38) * 0.42 : shimmer;
    const wingSpecs: ReadonlyArray<readonly [number, number, number, number]> =
        [
            [-0.42 + beat, 13.5, 2.3, 0.88],
            [-0.12 - beat * 0.85, 11.8, 2.5, 0.78],
            [-0.68 - beat * 0.9, 12.6, 2.1, 0.65],
            [-0.28 + beat * 0.75, 10.8, 2.2, 0.58],
        ];
    for (const [wAng, wLen, wW, wOp] of wingSpecs) {
        ctx.save();
        ctx.translate(-0.4 * s, -5.6 * s);
        ctx.rotate(wAng);
        ctx.beginPath();
        ctx.ellipse(wLen * 0.52 * s, 0, wLen * 0.52 * s, wW * s, 0, 0, Math.PI * 2);
        ctx.fillStyle = pal.isDark
            ? pal.luminous(0.20 * wOp * alpha)
            : pal.wash("sub", 0.52 * wOp * alpha);
        ctx.fill();
        ctx.strokeStyle = pal.waterline("ink", 0.58 * wOp * alpha);
        ctx.lineWidth = Math.max(0.4, 0.52 * s);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(wLen * 0.88 * s, 0);
        ctx.strokeStyle = pal.waterline("ink", 0.35 * wOp * alpha);
        ctx.lineWidth = Math.max(0.32, 0.4 * s);
        ctx.stroke();
        ctx.restore();
    }

    ctx.restore();
}

export function drawButterfly(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    angle: number,
    scale: number,
    alpha: number,
    pal: BotanicalPalette,
    flying: boolean,
    timeSec: number,
    reducedMotion: boolean,
    facingRight = false,
    ambientClock = timeSec,
    options?: { resting?: boolean; waveBoost?: boolean },
): void {
    if (alpha <= 0.02) return;
    const s = scale;
    const wingOpen = reducedMotion
        ? 0.75
        : flying
        ? 0.25 + 0.75 * Math.abs(Math.sin(timeSec * 22))
        : options?.resting
        ? 0.22 + 0.14 * (0.5 + 0.5 * Math.sin(ambientClock * 0.55))
        : options?.waveBoost
        ? 0.32 + 0.68 * (0.5 + 0.5 * Math.sin(ambientClock * 4.2))
        : 0.28 + 0.72 * (0.5 + 0.5 * Math.sin(ambientClock * 1.15));

    ctx.save();
    ctx.translate(x, y);
    if (facingRight) ctx.scale(-1, 1);
    ctx.rotate(flying ? -0.25 : clamp(angle * 0.15, -0.35, 0.35));

    const drawWingPair = (mirrorScale: number, depthAlpha: number) => {
        ctx.save();
        ctx.scale(1, mirrorScale);
        // Forewing (graceful teardrop-fan)
        ctx.beginPath();
        ctx.moveTo(0, -1.5 * s);
        ctx.bezierCurveTo(
            -5.5 * s,
            -12.5 * s,
            5.5 * s,
            -14.5 * s,
            8.2 * s,
            -5.8 * s,
        );
        ctx.quadraticCurveTo(4.2 * s, -1.2 * s, 0, -1.5 * s);
        ctx.closePath();
        fillRadialWash(ctx, 2 * s, -7 * s, 0.5, 2 * s, -7 * s, 10 * s, [
            [
                0,
                pal.isDark
                    ? pal.luminous(0.76 * depthAlpha * alpha)
                    : pal.highlight(0.92 * depthAlpha * alpha),
            ],
            [0.65, pal.wash("accent", 0.92 * depthAlpha * alpha)],
            [1, pal.goldDust(0.56 * depthAlpha * alpha)],
        ]);
        ctx.strokeStyle = pal.waterline("ink", 0.62 * depthAlpha * alpha);
        ctx.lineWidth = Math.max(0.45, 0.6 * s);
        ctx.stroke();

        // Delicate ink wing spot
        ctx.beginPath();
        ctx.arc(3.8 * s, -7.2 * s, Math.max(0.65, 1.0 * s), 0, Math.PI * 2);
        ctx.fillStyle = pal.inkGrade("nong", 0.62 * depthAlpha * alpha);
        ctx.fill();

        // Hindwing (smaller soft lobe)
        ctx.beginPath();
        ctx.moveTo(0.8 * s, -1.2 * s);
        ctx.bezierCurveTo(
            6.5 * s,
            -4.8 * s,
            9.2 * s,
            0.5 * s,
            4.8 * s,
            3.2 * s,
        );
        ctx.quadraticCurveTo(1.8 * s, 2.2 * s, 0.8 * s, -1.2 * s);
        ctx.closePath();
        fillRadialWash(ctx, 4.2 * s, -0.4 * s, 0.4, 4.2 * s, -0.4 * s, 6.2 * s, [
            [
                0,
                pal.isDark
                    ? pal.luminous(0.64 * depthAlpha * alpha)
                    : pal.highlight(0.85 * depthAlpha * alpha),
            ],
            [1, pal.wash("sub", 0.82 * depthAlpha * alpha)],
        ]);
        ctx.strokeStyle = pal.waterline("ink", 0.52 * depthAlpha * alpha);
        ctx.lineWidth = Math.max(0.4, 0.52 * s);
        ctx.stroke();
        ctx.restore();
    };

    // Back wing (slightly offset & foreshortened)
    ctx.save();
    ctx.translate(1.2 * s, -0.6 * s);
    ctx.rotate(0.18 * wingOpen);
    drawWingPair(0.45 + 0.55 * wingOpen, 0.72);
    ctx.restore();

    // Front wing
    ctx.save();
    ctx.rotate(-0.12 * (1 - wingOpen));
    drawWingPair(0.38 + 0.62 * wingOpen, 1.0);
    ctx.restore();

    // Slender ink body & curved antennae
    ctx.beginPath();
    ctx.ellipse(0.6 * s, -1.2 * s, 4.2 * s, 1.05 * s, 0.1, 0, Math.PI * 2);
    ctx.fillStyle = pal.inkGrade("jiao", 0.88 * alpha);
    ctx.fill();

    ctx.strokeStyle = pal.inkGrade("jiao", 0.78 * alpha);
    ctx.lineWidth = Math.max(0.4, 0.52 * s);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-3.2 * s, -1.6 * s);
    ctx.quadraticCurveTo(-5.8 * s, -5.2 * s, -7.2 * s, -5.6 * s);
    ctx.moveTo(-3.0 * s, -1.2 * s);
    ctx.quadraticCurveTo(-6.2 * s, -3.4 * s, -7.6 * s, -2.8 * s);
    ctx.stroke();

    ctx.restore();
}

export function drawDamselfly(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    scale: number,
    alpha: number,
    pal: BotanicalPalette,
    flapping: boolean,
    timeSec: number,
    reducedMotion: boolean,
    facingRight = false,
    ambientClock = timeSec,
): void {
    if (alpha <= 0.02) return;
    const s = scale;
    const flutterPhase = ambientClock % 6.0;
    const wingLift = reducedMotion
        ? 0
        : flapping
        ? 0.55 + Math.sin(timeSec * 36) * 0.35
        : flutterPhase < 1.1
        ? Math.sin((flutterPhase / 1.1) * Math.PI) * 0.24
        : 0;
    const tailDip = reducedMotion || flapping
        ? 0
        : Math.sin(ambientClock * 1.3) * 0.075;

    ctx.save();
    ctx.translate(x, y);
    if (facingRight) ctx.scale(-1, 1);

    // Ultra-slender celadon/ink needle abdomen
    ctx.save();
    ctx.rotate(0.14 + tailDip);
    ctx.beginPath();
    ctx.moveTo(1.5 * s, -3.5 * s);
    ctx.quadraticCurveTo(11 * s, -2.6 * s, 21 * s, -0.4 * s);
    ctx.strokeStyle = pal.waterline("accent", 0.92 * alpha);
    ctx.lineWidth = Math.max(1.0, 1.45 * s);
    ctx.lineCap = "round";
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(1.5 * s, -3.5 * s);
    ctx.quadraticCurveTo(11 * s, -2.6 * s, 21 * s, -0.4 * s);
    ctx.strokeStyle = pal.inkGrade("nong", 0.58 * alpha);
    ctx.lineWidth = Math.max(0.55, 0.72 * s);
    ctx.stroke();
    ctx.restore();

    // Fine gripping legs when perched
    if (!flapping) {
        ctx.strokeStyle = pal.inkGrade("jiao", 0.68 * alpha);
        ctx.lineWidth = Math.max(0.4, 0.5 * s);
        ctx.beginPath();
        ctx.moveTo(-1.0 * s, -2.6 * s);
        ctx.lineTo(-2.4 * s, 0.5 * s);
        ctx.moveTo(1.0 * s, -2.6 * s);
        ctx.lineTo(0.2 * s, 0.5 * s);
        ctx.stroke();
    }

    // Slender thorax & wide-set damselfly eyes
    ctx.beginPath();
    ctx.ellipse(0, -3.8 * s, 2.6 * s, 1.45 * s, -0.1, 0, Math.PI * 2);
    ctx.fillStyle = pal.waterline("accent", 0.92 * alpha);
    ctx.fill();
    ctx.strokeStyle = pal.inkGrade("jiao", 0.68 * alpha);
    ctx.lineWidth = Math.max(0.4, 0.5 * s);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(-2.8 * s, -4.6 * s, 1.35 * s, 0, Math.PI * 2);
    ctx.fillStyle = pal.inkGrade("jiao", 0.88 * alpha);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(-3.2 * s, -5.0 * s, Math.max(0.38, 0.52 * s), 0, Math.PI * 2);
    ctx.fillStyle = pal.highlight(0.90 * alpha);
    ctx.fill();

    // Folded-back translucent wings (distinct from spread-wing dragonfly)
    for (const [offset, wOp] of [[-0.22, 0.82], [-0.36, 0.58]] as const) {
        ctx.save();
        ctx.translate(0.4 * s, -4.4 * s);
        ctx.rotate(offset - wingLift);
        ctx.beginPath();
        ctx.ellipse(6.2 * s, 0, 6.2 * s, 1.55 * s, 0, 0, Math.PI * 2);
        ctx.fillStyle = pal.isDark
            ? pal.luminous(0.22 * wOp * alpha)
            : pal.wash("sub", 0.56 * wOp * alpha);
        ctx.fill();
        ctx.strokeStyle = pal.waterline("ink", 0.52 * wOp * alpha);
        ctx.lineWidth = Math.max(0.38, 0.48 * s);
        ctx.stroke();
        ctx.restore();
    }

    ctx.restore();
}

export function drawMorningSilkThread(
    ctx: CanvasRenderingContext2D,
    ax: number,
    ay: number,
    bx: number,
    by: number,
    scale: number,
    pal: BotanicalPalette,
    ambientClock: number,
    windForce: number,
    alpha: number,
    reducedMotion: boolean,
    sparkBoost = 0,
): void {
    if (
        alpha <= 0.02 || pal.solidSurface || pal.photoStyle === "gongbi-line"
    ) {
        return;
    }
    const dist = Math.hypot(bx - ax, by - ay);
    if (dist < 18 * scale || dist > 420 * scale) return;

    const sag = Math.min(28 * scale, dist * 0.16);
    const swayX = reducedMotion
        ? 0
        : windForce * 5.5 * scale + Math.sin(ambientClock * 1.05) * 2.0 * scale;
    const swayY = reducedMotion
        ? 0
        : Math.cos(ambientClock * 0.82) * 1.4 * scale;
    const cx = (ax + bx) * 0.5 + swayX;
    const cy = (ay + by) * 0.5 + sag + swayY;
    const spark = clamp(sparkBoost, 0, 1);

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.quadraticCurveTo(cx, cy, bx, by);
    ctx.strokeStyle = pal.isDark
        ? pal.luminous((0.28 + spark * 0.34) * alpha)
        : pal.waterline("sub", (0.36 + spark * 0.32) * alpha);
    ctx.lineWidth = Math.max(0.45, (0.58 + spark * 0.22) * scale);
    ctx.lineCap = "round";
    ctx.stroke();

    // Two shimmering pinpoint micro-dewdrops along the catenary
    const beads: ReadonlyArray<readonly [number, number, number]> = [
        [0.36, 1.35, 0.4],
        [0.68, 0.95, 2.3],
    ];
    for (const [t, rBase, phase] of beads) {
        const u = 1 - t;
        const px = u * u * ax + 2 * u * t * cx + t * t * bx;
        const py = u * u * ay + 2 * u * t * cy + t * t * by;
        const glint = clamp(
            (reducedMotion
                ? 0.72
                : 0.45 +
                    0.55 * (0.5 + 0.5 * Math.sin(ambientClock * 1.7 + phase))) +
                spark * 0.45,
            0,
            1.2,
        );
        const r = Math.max(0.55, rBase * (1 + spark * 0.22) * scale);
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fillStyle = pal.isDark
            ? pal.luminous(clamp(0.75 * glint * alpha, 0, 1))
            : pal.waterline("sub", clamp(0.65 * glint * alpha, 0, 1));
        ctx.fill();
        ctx.beginPath();
        ctx.arc(
            px - r * 0.28,
            py - r * 0.28,
            Math.max(0.3, r * 0.42),
            0,
            Math.PI * 2,
        );
        ctx.fillStyle = pal.luminous(clamp(0.88 * glint * alpha, 0, 1));
        ctx.fill();
    }
    ctx.restore();
}

export function drawPlumCompanion(
    ctx: CanvasRenderingContext2D,
    bx: number,
    by: number,
    scale: number,
    alpha: number,
    pal: BotanicalPalette,
    ambientClock: number,
    windForce: number,
    isSnowSeason: boolean,
    reducedMotion: boolean,
    options?: { sparrowX?: number; sparrowY?: number; snowBurst?: number },
): void {
    if (alpha <= 0.02) return;
    const s = scale;

    if (isSnowSeason) {
        if (pal.solidSurface || pal.photoStyle === "gongbi-line") return;
        const snowPhase = reducedMotion ? 0.3 : ambientClock * 0.55;
        const burst = clamp(options?.snowBurst ?? 0, 0, 1);
        const count = burst > 0.05 ? 5 : 3;
        ctx.save();
        for (let i = 0; i < count; i++) {
            const p = (snowPhase + i * (1 / count)) % 1;
            const fade = Math.sin(p * Math.PI) * (i >= 3 ? burst : 1);
            const sx = bx + Math.sin(p * Math.PI * 2 + i * 1.9) * 14 * s +
                windForce * 12 * s * p;
            const sy = by + p * (38 + burst * 18) * s;
            const sr = Math.max(0.6, (1.1 + (i % 2) * 0.45) * s);
            ctx.beginPath();
            ctx.arc(sx, sy, sr, 0, Math.PI * 2);
            ctx.fillStyle = pal.isDark
                ? pal.luminous(0.58 * fade * alpha)
                : pal.inkGrade("zhong", 0.36 * fade * alpha);
            ctx.fill();
        }
        ctx.restore();
        return;
    }

    // Non-snow season: intermittent xieyi honeybee hovering gently near an open plum blossom
    const cycle = reducedMotion ? 2.0 : ambientClock % 11.0;
    if (cycle > 4.6) return;
    const env = reducedMotion
        ? 0.72
        : clamp(cycle / 0.7, 0, 1) * clamp((4.6 - cycle) / 0.8, 0, 1);
    const beeAlpha = env * alpha;
    if (beeAlpha <= 0.02) return;

    let yieldX = 0;
    let yieldY = 0;
    if (
        !reducedMotion &&
        options?.sparrowX !== undefined &&
        options?.sparrowY !== undefined &&
        (options.sparrowX !== 0 || options.sparrowY !== 0)
    ) {
        const dx = bx - options.sparrowX;
        const dy = by - options.sparrowY;
        const dist = Math.hypot(dx, dy);
        const yieldR = 95 * s;
        if (dist < yieldR) {
            const push = ((yieldR - dist) / yieldR) * 22 * s;
            if (dist > 1) {
                yieldX = (dx / dist) * push;
                yieldY = (dy / dist) * push;
            } else {
                yieldX = 16 * s;
                yieldY = -14 * s;
            }
        }
    }

    const hoverX = bx + yieldX +
        (reducedMotion ? 10 * s : Math.sin(cycle * 2.1) * 14 * s + 6 * s);
    const hoverY = by + yieldY +
        (reducedMotion ? -8 * s : Math.cos(cycle * 2.8) * 7 * s - 9 * s);
    const wingBuzz = reducedMotion ? 0.4 : Math.sin(ambientClock * 42) * 0.35;

    ctx.save();
    ctx.translate(hoverX, hoverY);

    // Translucent fluttering wings
    for (const side of [-1, 1] as const) {
        ctx.save();
        ctx.rotate(side * (0.45 + wingBuzz));
        ctx.beginPath();
        ctx.ellipse(0, -2.6 * s, 1.5 * s, 2.8 * s, 0, 0, Math.PI * 2);
        ctx.fillStyle = pal.isDark
            ? pal.luminous(0.38 * beeAlpha)
            : pal.wash("sub", 0.58 * beeAlpha);
        ctx.fill();
        ctx.strokeStyle = pal.waterline("ink", 0.45 * beeAlpha);
        ctx.lineWidth = Math.max(0.32, 0.4 * s);
        ctx.stroke();
        ctx.restore();
    }

    // Tiny ochre/ink bee body
    ctx.beginPath();
    ctx.ellipse(0, 0, 2.7 * s, 1.75 * s, -0.12, 0, Math.PI * 2);
    ctx.fillStyle = pal.goldDust(0.92 * beeAlpha);
    ctx.fill();
    ctx.strokeStyle = pal.inkGrade("jiao", 0.85 * beeAlpha);
    ctx.lineWidth = Math.max(0.45, 0.55 * s);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-0.4 * s, -1.6 * s);
    ctx.lineTo(-0.4 * s, 1.6 * s);
    ctx.moveTo(1.1 * s, -1.4 * s);
    ctx.lineTo(1.1 * s, 1.4 * s);
    ctx.stroke();

    ctx.restore();
}

export function drawDewdropAndRipple(
    ctx: CanvasRenderingContext2D,
    tipX: number,
    tipY: number,
    runtime: BotanicalRuntimeState,
    timeSec: number,
    _dt: number,
    scale: number,
    pal: BotanicalPalette,
    reducedMotion: boolean,
): void {
    const drawTeardrop = (
        x: number,
        y: number,
        ds: number,
        growScale: number,
        staticDrop: boolean,
    ) => {
        const [topY, c1x, c1y, c2x, c2y, botY] = staticDrop
            ? [-3.5, 2.5, -0.5, 2.6, 3.2, 3.6]
            : [-3.2, 2.4, -0.4, 2.5, 3.0, 3.4];
        ctx.save();
        ctx.translate(x, y);
        ctx.beginPath();
        ctx.moveTo(0, topY * ds);
        ctx.bezierCurveTo(c1x * ds, c1y * ds, c2x * ds, c2y * ds, 0, botY * ds);
        ctx.bezierCurveTo(
            -c2x * ds,
            c2y * ds,
            -c1x * ds,
            c1y * ds,
            0,
            topY * ds,
        );
        ctx.fillStyle = pal.luminous(
            staticDrop ? 0.85 : 0.86 * growScale,
        );
        ctx.fill();
        ctx.strokeStyle = pal.stroke(
            "sub",
            staticDrop ? 0.46 : 0.48 * growScale,
        );
        ctx.lineWidth = Math.max(
            staticDrop ? 0.55 : 0.5,
            (staticDrop ? 0.75 : 0.72) * ds,
        );
        ctx.stroke();
        if (!staticDrop) {
            ctx.beginPath();
            ctx.arc(
                -0.7 * ds,
                0.8 * ds,
                Math.max(0.35, 0.7 * ds),
                0,
                Math.PI * 2,
            );
            ctx.fillStyle = pal.luminous(0.95 * growScale);
            ctx.fill();
        }
        ctx.restore();
    };

    if (reducedMotion) {
        drawTeardrop(tipX, tipY + 2 * scale, scale, 1, true);
        return;
    }

    if (runtime.dewState === "hanging") {
        if (runtime.dewStateStartSec < -100) {
            runtime.dewStateStartSec = timeSec;
        }
        if (timeSec - runtime.dewStateStartSec > 13.5) {
            runtime.dewState = "falling";
            runtime.dewStateStartSec = timeSec;
            runtime.dewFallDist = 0;
        }
    }

    if (runtime.dewState === "falling") {
        const fallAge = timeSec - runtime.dewStateStartSec;
        runtime.dewFallDist = 0.5 * 360 * scale * fallAge * fallAge;
        const dropY = tipY + 2 * scale + runtime.dewFallDist;
        const maxFall = 95 * scale;
        if (runtime.dewFallDist >= maxFall) {
            runtime.dewState = "ripple";
            runtime.dewStateStartSec = timeSec;
            runtime.dewImpactX = tipX;
            runtime.dewImpactY = tipY + maxFall;
        } else {
            ctx.save();
            ctx.translate(tipX, dropY);
            ctx.beginPath();
            ctx.ellipse(0, 0, 1.8 * scale, 2.8 * scale, 0, 0, Math.PI * 2);
            ctx.fillStyle = pal.luminous(0.88);
            ctx.fill();
            ctx.strokeStyle = pal.stroke("sub", 0.5);
            ctx.lineWidth = Math.max(0.55, 0.75 * scale);
            ctx.stroke();
            ctx.restore();
            return;
        }
    }

    if (runtime.dewState === "ripple") {
        const rAge = timeSec - runtime.dewStateStartSec;
        const dur = 1.6;
        if (rAge >= dur) {
            runtime.dewState = "regrowing";
            runtime.dewStateStartSec = timeSec;
        } else {
            const p = rAge / dur;
            for (let k = 0; k < 2; k++) {
                const kp = clamp((p - k * 0.22) / (1 - k * 0.22), 0, 1);
                if (kp <= 0) continue;
                const rx = (4 + easeOutCubic(kp) * 26) * scale;
                const a = (1 - kp) * 0.58;
                ctx.beginPath();
                ctx.ellipse(
                    runtime.dewImpactX,
                    runtime.dewImpactY,
                    rx,
                    rx * 0.3,
                    0,
                    0,
                    Math.PI * 2,
                );
                ctx.strokeStyle = k === 0
                    ? pal.stroke("ink", a)
                    : pal.stroke("accent", a * 0.85);
                ctx.lineWidth = Math.max(0.5, (1.1 - kp * 0.6) * scale);
                ctx.stroke();
            }
            return;
        }
    }

    let growScale = 1;
    if (runtime.dewState === "regrowing") {
        const gAge = timeSec - runtime.dewStateStartSec;
        if (gAge >= 6.0) {
            runtime.dewState = "hanging";
            runtime.dewStateStartSec = timeSec;
        } else {
            growScale = easeOutCubic(clamp(gAge / 6.0, 0.05, 1));
        }
    }

    const hangAge = runtime.dewState === "hanging"
        ? Math.max(0, timeSec - runtime.dewStateStartSec)
        : 0;
    const preDropPulse = hangAge > 11.5
        ? Math.sin((hangAge - 11.5) * 4.5) * 0.65 * scale
        : 0;
    const tremble = Math.sin(runtime.ambientSimSec * 2.6) * 0.55 * scale *
        growScale;
    const ds = scale * growScale;
    drawTeardrop(
        tipX + tremble,
        tipY + 2 * ds + Math.max(0, preDropPulse),
        ds,
        growScale,
        false,
    );
}

export function drawFireflies(
    ctx: CanvasRenderingContext2D,
    seeds: readonly FireflySeed[],
    runtime: BotanicalRuntimeState,
    timeSec: number,
    scale: number,
    pal: BotanicalPalette,
    pointer: BotanicalPointerState,
    reducedMotion: boolean,
): void {
    const boostAge = timeSec - runtime.fireflyBoostStartSec;
    const boost = !reducedMotion && boostAge >= 0 && boostAge < 1.8
        ? 1 + Math.sin((boostAge / 1.8) * Math.PI) * 0.65
        : 1;

    const fTime = runtime.fireflySimSec;
    for (const f of seeds) {
        let fx = f.x +
            (reducedMotion
                ? 0
                : Math.sin(fTime * f.speed + f.phase) * 22 * scale);
        let fy = f.y +
            (reducedMotion
                ? 0
                : Math.cos(fTime * f.speed * 0.82 + f.phase * 1.3) * 16 *
                    scale);

        if (!reducedMotion && pointer.x > -1000) {
            const dx = fx - pointer.x;
            const dy = fy - pointer.y;
            const dist = Math.hypot(dx, dy);
            const repulseR = 110 * scale;
            if (dist > 1 && dist < repulseR) {
                const push = ((repulseR - dist) / repulseR) * 28 * scale;
                fx += (dx / dist) * push;
                fy += (dy / dist) * push;
            }
        }

        const breath = reducedMotion ? 0.75 : 0.42 +
            0.58 *
                (0.5 +
                    0.5 * Math.sin(fTime * f.speed * Math.PI * 2 + f.phase));
        const glowR = Math.max(4, 16 * scale * breath * boost);

        ctx.save();
        ctx.globalCompositeOperation = "screen";
        ctx.beginPath();
        ctx.arc(fx, fy, glowR, 0, Math.PI * 2);
        fillRadialWash(ctx, fx, fy, 0.5, fx, fy, glowR, [
            [0, pal.wash("accent", clamp(0.85 * breath * boost, 0, 1))],
            [0.4, pal.fill("accent", clamp(0.45 * breath * boost, 0, 1))],
            [1, pal.fill("accent", 0)],
        ]);
        ctx.restore();

        ctx.beginPath();
        ctx.arc(fx, fy, Math.max(0.8, 1.5 * scale), 0, Math.PI * 2);
        ctx.fillStyle = pal.luminous(clamp(0.96 * breath, 0.45, 1));
        ctx.fill();
    }
}

export function drawRewardBloom(
    ctx: CanvasRenderingContext2D,
    scene: BotanicalScene,
    reward: BotanicalRewardAnchor,
    runtime: BotanicalRuntimeState,
    timeSec: number,
    reducedMotion: boolean,
    windCalm: number,
    frameSeq: number,
    breezeImpulse: number,
    pal: BotanicalPalette,
): void {
    const bloomP = reducedMotion
        ? 1
        : easeOutCubic(clamp((timeSec - runtime.awakenStartSec) / 1.8, 0, 1));
    if (bloomP <= 0.02) return;

    const evalBranch = (branch: typeof reward.branch) =>
        computeBranchWorldPoints(
            branch,
            timeSec,
            reducedMotion,
            windCalm,
            scene.scale,
            frameSeq,
            breezeImpulse,
            runtime,
        );
    const tipPt = evalBranch(reward.branch)[reward.idx];
    const s = scene.scale;

    // Subtle expanding halo pulse when tasks are cleared
    const haloAge = timeSec - runtime.haloPulseStartSec;
    if (!reducedMotion && haloAge >= 0 && haloAge < 1.4) {
        const hp = haloAge / 1.4;
        ctx.beginPath();
        ctx.arc(
            tipPt.x,
            tipPt.y,
            (10 + easeOutCubic(hp) * 48) * s,
            0,
            Math.PI * 2,
        );
        ctx.strokeStyle = pal.stroke("accent", (1 - hp) * 0.42);
        ctx.lineWidth = Math.max(0.6, (1.4 - hp) * s);
        ctx.stroke();
    }

    scene.module.drawReward(ctx, scene, reward, tipPt, bloomP, pal, evalBranch);
}
