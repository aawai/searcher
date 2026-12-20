import type { Rect } from "./window-geometry.ts";

export interface DesktopOcclusion {
    readonly mastheadOccluded: boolean;
    readonly heroOccluded: boolean;
}

/** Returns true when two axis-aligned rectangles have a positive-area overlap. */
export function rectsOverlap(a: Rect, b: Rect): boolean {
    if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) {
        return false;
    }
    return a.x < b.x + b.width &&
        a.x + a.width > b.x &&
        a.y < b.y + b.height &&
        a.y + a.height > b.y;
}

/**
 * Determines whether any visible, non-ending desktop window overlaps the home
 * masthead column/stamp or search frame so the occluded background region can
 * recede smoothly without hiding unoccluded side-by-side controls.
 */
export function computeDesktopOcclusion(
    windowRects: readonly Rect[],
    mastheadRect: Rect | null,
    heroRect: Rect | null,
): DesktopOcclusion {
    if (windowRects.length === 0) {
        return { mastheadOccluded: false, heroOccluded: false };
    }
    let mastheadOccluded = false;
    let heroOccluded = false;
    for (const win of windowRects) {
        if (!mastheadOccluded && mastheadRect) {
            mastheadOccluded = rectsOverlap(win, mastheadRect);
        }
        if (!heroOccluded && heroRect) {
            heroOccluded = rectsOverlap(win, heroRect);
        }
        if (mastheadOccluded && heroOccluded) break;
    }
    return { mastheadOccluded, heroOccluded };
}

/**
 * Applies occlusion dataset attributes only when values actually change,
 * avoiding redundant DOM writes during drag/resize frames.
 */
export function applyDesktopOcclusion(
    dataset: { mastheadOccluded?: string; heroOccluded?: string },
    occlusion: DesktopOcclusion,
): void {
    if (occlusion.mastheadOccluded) {
        if (dataset.mastheadOccluded !== "true") {
            dataset.mastheadOccluded = "true";
        }
    } else if (dataset.mastheadOccluded !== undefined) {
        delete dataset.mastheadOccluded;
    }

    if (occlusion.heroOccluded) {
        if (dataset.heroOccluded !== "true") {
            dataset.heroOccluded = "true";
        }
    } else if (dataset.heroOccluded !== undefined) {
        delete dataset.heroOccluded;
    }
}
