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
): void {
    if (!scene.ornaments.length) return;
    let cand = fromOrn;
    if (!cand) {
        const fgOrns = scene.ornaments.filter((o) => !o.ghost);
        const pool = fgOrns.length ? fgOrns : scene.ornaments;
        cand = pool[Math.floor(Math.random() * pool.length)];
    }
    const wp = computeBranchWorldPoints(
        cand.branch,
        timeSec,
        false,
        windCalm,
        scene.scale,
        frameSeq,
    )[cand.idx];
    const driftDir = scene.side === "left" ? 1 : -1;
    drifters.push({
        species: scene.species,
        x: wp.x,
        y: wp.y,
        vx: driftDir * (14 + Math.random() * 14),
        vy: 15 + Math.random() * 11,
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 0.8,
        phase: Math.random() * Math.PI * 2,
        size: (7 + Math.random() * 5) * scene.scale,
        tint: Math.random() < 0.55 ? "accent" : "sub",
        born: timeSec,
        life: 6.5 + Math.random() * 3,
    });
}

export function drawDrifters(
    ctx: CanvasRenderingContext2D,
    scene: BotanicalScene,
    drifters: Drifter[],
    height: number,
    timeSec: number,
    dt: number,
    pal: BotanicalPalette,
    windForce = 0,
): void {
    const driftDir = scene.side === "left" ? 1 : -1;
    for (let i = drifters.length - 1; i >= 0; i--) {
        const d = drifters[i];
        const age = timeSec - d.born;
        if (age >= d.life || d.y > height + 40) {
            drifters.splice(i, 1);
            continue;
        }
        if (d.species !== scene.species) continue;
        if (d.species === "ginkgo" || d.species === "maple") {
            const pend = Math.sin(age * 2.25 + d.phase);
            const pendCos = Math.cos(age * 2.25 + d.phase);
            d.x += (d.vx * 0.68 + pend * 26 + windForce * driftDir * 26) * dt;
            d.y += d.vy * (0.68 + 0.42 * Math.abs(pendCos)) * dt;
            d.rot += (d.vrot * 0.35 + pendCos * 1.15) * dt;
        } else {
            d.x += (d.vx + Math.sin(timeSec * 1.45 + d.phase) * 15 +
                windForce * driftDir * 28) * dt;
            d.y += d.vy * dt;
            d.rot += d.vrot * dt;
        }

        const fadeIn = clamp(age / 0.6, 0, 1);
        const fadeOut = clamp((d.life - age) / 1.4, 0, 1);
        const alpha = fadeIn * fadeOut * 0.8;
        const flipY = 0.38 + 0.62 * Math.abs(Math.cos(timeSec * 1.9 + d.phase));

        ctx.save();
        ctx.translate(d.x, d.y);
        ctx.rotate(d.rot);
        ctx.scale(1, flipY);
        scene.module.traceDrifterPath(ctx, d.size);
        fillRadialWash(ctx, 0, 0, 0.5, 0, 0, Math.max(2, d.size), [
            [0, pal.wash(d.tint, alpha * 1.3)],
            [0.65, pal.fill(d.tint, alpha * 0.9)],
            [1, pal.fill(d.tint, 0)],
        ]);
        ctx.restore();
    }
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
        scene?.visitorAnchor?.kind === "dew-or-firefly" && !options?.isDark,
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
            break;
        case "ai-complete":
            applyBreeze(0.42, 1.5);
            runtime.haloPulseStartSec = timeSec;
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
): void {
    if (alpha <= 0.02) return;
    const s = scale;
    // Occasional gentle head glance instead of perpetual mechanical bobbing
    const glancePhase = timeSec % 9.5;
    const headTilt = reducedMotion || flapping || glancePhase > 1.4
        ? 0
        : Math.sin((glancePhase / 1.4) * Math.PI) * 0.14;
    const tailAngle = reducedMotion || flapping ? -0.36 : -0.39;

    ctx.save();
    ctx.translate(x, y);
    if (facingRight) ctx.scale(-1, 1);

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

export function drawLadybug(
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
): void {
    if (alpha <= 0.02) return;
    const s = scale;
    const antTwitch = reducedMotion ? 0 : Math.sin(timeSec * 4.5) * 0.14;

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);

    // Subtle open translucent wings when flying
    if (flying) {
        const wingFlap = Math.sin(timeSec * 42) * 0.25;
        for (const side of [-1, 1] as const) {
            ctx.save();
            ctx.rotate(side * (0.65 + wingFlap));
            ctx.beginPath();
            ctx.ellipse(3.5 * s, 0, 4.5 * s, 1.8 * s, 0, 0, Math.PI * 2);
            ctx.fillStyle = pal.luminous(0.45 * alpha);
            ctx.fill();
            ctx.restore();
        }
    }

    // Accent/vermilion shell
    ctx.beginPath();
    ctx.ellipse(0, 0, 4.2 * s, 3.3 * s, 0, 0, Math.PI * 2);
    fillRadialWash(ctx, -0.5 * s, -0.5 * s, 0.3, 0, 0, 4.6 * s, [
        [0, pal.wash("accent", 1.35 * alpha)],
        [1, pal.stroke("accent", 0.92 * alpha)],
    ]);
    ctx.strokeStyle = pal.stroke("ink", 0.72 * alpha);
    ctx.lineWidth = Math.max(0.55, 0.7 * s);
    ctx.stroke();

    // Pronotum (head cap) with white eye-spots & fine legs
    ctx.beginPath();
    ctx.arc(-3.5 * s, 0, 1.65 * s, 0, Math.PI * 2);
    ctx.fillStyle = pal.inkGrade("jiao", 0.92 * alpha);
    ctx.fill();
    ctx.fillStyle = pal.highlight(0.88 * alpha);
    ctx.beginPath();
    ctx.arc(-3.3 * s, -0.7 * s, Math.max(0.35, 0.48 * s), 0, Math.PI * 2);
    ctx.arc(-3.3 * s, 0.7 * s, Math.max(0.35, 0.48 * s), 0, Math.PI * 2);
    ctx.fill();

    // Fine gripping legs
    ctx.strokeStyle = pal.inkGrade("nong", 0.65 * alpha);
    ctx.lineWidth = Math.max(0.4, 0.5 * s);
    ctx.beginPath();
    for (const side of [-1, 1] as const) {
        ctx.moveTo(-1.2 * s, side * 2.8 * s);
        ctx.lineTo(-2.4 * s, side * 4.4 * s);
        ctx.moveTo(1.2 * s, side * 2.8 * s);
        ctx.lineTo(1.8 * s, side * 4.4 * s);
    }
    ctx.stroke();

    // Antennae & center suture
    ctx.strokeStyle = pal.stroke("ink", 0.8 * alpha);
    ctx.lineWidth = Math.max(0.45, 0.55 * s);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-4.8 * s, -0.5 * s);
    ctx.lineTo(-6.8 * s, (-1.6 + antTwitch) * s);
    ctx.moveTo(-4.8 * s, 0.5 * s);
    ctx.lineTo(-6.8 * s, (1.6 - antTwitch) * s);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(-2.2 * s, 0);
    ctx.lineTo(4.0 * s, 0);
    ctx.stroke();

    ctx.fillStyle = pal.stroke("ink", 0.9 * alpha);
    const spots: readonly [number, number, number][] = [
        [-0.4, -1.4, 0.65],
        [1.6, -1.1, 0.55],
        [0.4, 1.3, 0.65],
        [2.1, 0.9, 0.5],
    ];
    for (const [sx, sy, sr] of spots) {
        ctx.beginPath();
        ctx.arc(sx * s, sy * s, Math.max(0.45, sr * s), 0, Math.PI * 2);
        ctx.fill();
    }

    // Specular highlight dot
    ctx.beginPath();
    ctx.arc(-0.8 * s, -1.1 * s, Math.max(0.4, 0.65 * s), 0, Math.PI * 2);
    ctx.fillStyle = pal.luminous(0.85 * alpha);
    ctx.fill();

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
            "accent",
            staticDrop ? 0.65 : 0.68 * growScale,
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
        if (timeSec - runtime.dewStateStartSec > 26) {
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
            ctx.strokeStyle = pal.stroke("accent", 0.7);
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

    const tremble = Math.sin(timeSec * 3.2) * 0.35 * scale * growScale;
    const ds = scale * growScale;
    drawTeardrop(tipX + tremble, tipY + 2 * ds, ds, growScale, false);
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
