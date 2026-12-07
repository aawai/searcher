import {
    clamp,
    evalBranchBendBasis,
    evalDewOrnamentTipLocal,
    resolveVisitorRoamDuration,
} from "./physics.ts";
import type {
    BotanicalOrnament,
    BotanicalRuntimeState,
    BotanicalScene,
    BranchData,
    Drifter,
    VisitorPerchSlot,
} from "./types.ts";
import { spawnDrifter } from "./visitors.ts";

export interface BotanicalTapParams {
    readonly x: number;
    readonly y: number;
    readonly timeSec: number;
    readonly scene: BotanicalScene | null;
    readonly runtime: BotanicalRuntimeState;
    readonly drifters: Drifter[];
    readonly windCalm: number;
    readonly frameSeq: number;
    readonly width: number;
    readonly isDark: boolean;
    readonly reducedMotion: boolean;
}

export type BotanicalTapKind =
    | "dew"
    | "visitor-roam"
    | "branch"
    | "breeze"
    | "none";

export interface BotanicalTapResult {
    readonly kind: BotanicalTapKind;
}

function readPoint(branch: BranchData, idx: number) {
    const safeIdx = clamp(idx, 0, Math.max(0, branch.points.length - 1));
    return branch.worldCache && branch.worldCache.length === branch.points.length
        ? branch.worldCache[safeIdx]
        : branch.points[safeIdx];
}

function applyTapImpulse(
    branch: BranchData,
    strength: number,
    ornament?: BotanicalOrnament,
): void {
    if (branch.ghost || branch.points.length < 4) return;
    const midIdx = Math.round((branch.points.length - 1) * 0.65);
    const sample = readPoint(branch, midIdx);
    const { by } = evalBranchBendBasis(sample.angle);
    const dir = Math.abs(by) > 0.15 ? Math.sign(by) : 1;
    branch.tipVel = clamp((branch.tipVel ?? 0) + strength * dir, -4.5, 4.5);
    if (ornament) {
        ornament.vel = clamp(ornament.vel + 0.32, -1.8, 1.8);
    }
}

function resolvePerchSlot(
    perches: readonly VisitorPerchSlot[] | undefined,
    fallbackBranch: BranchData,
    fallbackIdx: number,
    idx: number,
): { readonly slot: VisitorPerchSlot; readonly safeIdx: number } {
    if (perches && perches.length > 0) {
        const safeIdx = ((idx % perches.length) + perches.length) %
            perches.length;
        return { slot: perches[safeIdx], safeIdx };
    }
    return {
        slot: { branch: fallbackBranch, idx: fallbackIdx },
        safeIdx: 0,
    };
}

/**
 * Handles intentional touch taps on open canvas space with graceful,
 * non-startling micro-ecology responses:
 * 1. Near hanging dewdrop -> drop & ripple
 * 2. Near perched visitor -> gentle hop/roam to next perch (instead of fleeing)
 * 3. Near any visible branch (including mobile upper midground) -> elastic sway + single petal drift
 * 4. Open negative space -> soft passing breeze
 */
export function triggerBotanicalTap(
    params: BotanicalTapParams,
): BotanicalTapResult {
    const {
        x,
        y,
        timeSec,
        scene,
        runtime,
        drifters,
        windCalm,
        frameSeq,
        width,
        isDark,
        reducedMotion,
    } = params;
    if (reducedMotion || !scene) return { kind: "none" };

    const scale = scene.scale;
    const va = scene.visitorAnchor;

    // 1. Hanging dewdrop hit (light mode)
    const dew = !isDark && va
        ? (va.kind === "dew-or-firefly"
            ? va
            : va.kind === "damselfly"
            ? va.dew
            : undefined)
        : undefined;
    if (dew && runtime.dewState === "hanging") {
        const basePt = readPoint(dew.branch, dew.idx);
        let tipX = basePt.x + dew.tipOffsetX;
        let tipY = basePt.y + dew.tipOffsetY;
        if (dew.ornament) {
            const ornPt = readPoint(dew.ornament.branch, dew.ornament.idx);
            const local = evalDewOrnamentTipLocal(dew.ornament);
            const ang = ornPt.angle + dew.ornament.angleOffset;
            tipX = ornPt.x + local.x * Math.cos(ang) - local.y * Math.sin(ang);
            tipY = ornPt.y + local.x * Math.sin(ang) + local.y * Math.cos(ang);
        }
        if (Math.hypot(tipX - x, tipY - y) < 72 * scale) {
            runtime.dewState = "falling";
            runtime.dewStateStartSec = timeSec;
            runtime.dewFallDist = 0;
            applyTapImpulse(dew.branch, 0.55);
            return { kind: "dew" };
        }
    }

    // 2. Perched flying visitor hit -> graceful roam to another perch
    if (
        va &&
        va.kind !== "dew-or-firefly" &&
        runtime.visitorMode === "perched"
    ) {
        const perches = va.perches;
        const { slot: curSlot, safeIdx: curIdx } = resolvePerchSlot(
            perches,
            va.branch,
            va.idx,
            runtime.visitorPerchIdx,
        );
        const curBase = readPoint(curSlot.branch, curSlot.idx);
        let vx = runtime.visitorX !== 0 || runtime.visitorY !== 0
            ? runtime.visitorX
            : curBase.x;
        let vy = runtime.visitorX !== 0 || runtime.visitorY !== 0
            ? runtime.visitorY
            : curBase.y;
        if (
            va.kind === "butterfly" && runtime.visitorX === 0 &&
            runtime.visitorY === 0
        ) {
            const ang = curBase.angle +
                (curSlot.angleOffset ?? va.angleOffset);
            const sz = curSlot.leafSize ?? va.leafSize;
            vx = curBase.x + Math.cos(ang) * sz * 0.62;
            vy = curBase.y + Math.sin(ang) * sz * 0.62;
        }
        if (Math.hypot(vx - x, vy - y) < 72 * scale) {
            const count = perches?.length ?? 1;
            const nextIdx = count > 1 ? (curIdx + 1) % count : curIdx;
            const { slot: nextSlot } = resolvePerchSlot(
                perches,
                va.branch,
                va.idx,
                nextIdx,
            );
            const nextBase = readPoint(nextSlot.branch, nextSlot.idx);
            let nx = nextBase.x;
            let ny = nextBase.y;
            if (va.kind === "butterfly") {
                const nAng = nextBase.angle +
                    (nextSlot.angleOffset ?? va.angleOffset);
                const nSz = nextSlot.leafSize ?? va.leafSize;
                nx = nextBase.x + Math.cos(nAng) * nSz * 0.62;
                ny = nextBase.y + Math.sin(nAng) * nSz * 0.62;
            }
            runtime.visitorMode = "roaming";
            runtime.roamKind = "hop";
            runtime.visitorStateStartSec = timeSec;
            runtime.roamFromX = vx;
            runtime.roamFromY = vy;
            runtime.roamWaypointX = (vx + nx) * 0.5;
            runtime.roamWaypointY = Math.min(vy, ny) - 28 * scale;
            runtime.roamTargetPerchIdx = nextIdx;
            runtime.roamDurSec = resolveVisitorRoamDuration(
                va.kind,
                Math.hypot(nx - vx, ny - vy),
                scale,
            );
            runtime.roamDidMidAction = false;
            applyTapImpulse(curSlot.branch, 0.72, curSlot.ornament);
            return { kind: "visitor-roam" };
        }
    }

    // 3. Near any visible branch (foreground or mobile upper midground)
    const branchRadius = 96 * scale;
    let nearestBranch: BranchData | null = null;
    let nearestBranchDist = Infinity;
    for (const b of scene.branches) {
        if (b.ghost || b.points.length < 4) continue;
        const step = Math.max(1, Math.floor(b.points.length / 8));
        for (let i = 0; i < b.points.length; i += step) {
            const pt = readPoint(b, i);
            const dist = Math.hypot(pt.x - x, pt.y - y);
            if (dist < nearestBranchDist) {
                nearestBranchDist = dist;
                nearestBranch = b;
            }
        }
    }
    if (nearestBranch && nearestBranchDist < branchRadius) {
        const weight = clamp(1 - nearestBranchDist / branchRadius, 0.25, 1);
        applyTapImpulse(nearestBranch, 1.45 * weight);
        let nearestOrn: BotanicalOrnament | null = null;
        let nearestOrnDist = Infinity;
        for (const o of scene.ornaments) {
            if (o.ghost) continue;
            const pt = readPoint(o.branch, o.idx);
            const dist = Math.hypot(pt.x - x, pt.y - y);
            if (dist < branchRadius) {
                o.vel = clamp(
                    o.vel + (1 - dist / branchRadius) * 0.42,
                    -1.8,
                    1.8,
                );
            }
            if (dist < nearestOrnDist) {
                nearestOrnDist = dist;
                nearestOrn = o;
            }
        }
        if (drifters.length < 2) {
            spawnDrifter(
                scene,
                drifters,
                timeSec,
                windCalm,
                frameSeq,
                nearestOrn,
                { width, runtime },
            );
        }
        return { kind: "branch" };
    }

    // 4. Open negative space -> soft passing breeze
    runtime.breezeImpulseStartSec = timeSec;
    runtime.breezeImpulseStrength = 0.56;
    runtime.windVel = clamp(runtime.windVel + 1.8, -6.5, 6.5);
    if (isDark) {
        runtime.fireflyBoostStartSec = timeSec;
    }
    return { kind: "breeze" };
}
