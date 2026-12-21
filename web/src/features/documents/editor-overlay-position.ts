export interface OverlayPoint {
    top: number;
    left: number;
}

export interface OverlaySize {
    width: number;
    height: number;
}

export interface ViewportAnchorRect {
    top: number;
    bottom: number;
    left: number;
    right: number;
}

export interface LocalAnchorBox extends ViewportAnchorRect {
    hostWidth: number;
    hostHeight: number;
}

/**
 * Converts a viewport coordinate into coordinates local to `host` (if provided)
 * and clamps the overlay box within the host (or viewport) bounds.
 */
export function toLocalOverlayPosition(
    host: HTMLElement | null | undefined,
    viewportPoint: OverlayPoint,
    overlaySize: OverlaySize,
    padding = 8,
): OverlayPoint {
    if (host) {
        const rect = host.getBoundingClientRect();
        const maxLeft = Math.max(padding, rect.width - overlaySize.width - padding);
        const maxTop = Math.max(padding, rect.height - overlaySize.height - padding);
        return {
            top: Math.max(
                padding,
                Math.min(maxTop, viewportPoint.top - rect.top),
            ),
            left: Math.max(
                padding,
                Math.min(maxLeft, viewportPoint.left - rect.left),
            ),
        };
    }

    const viewportWidth = globalThis.innerWidth || 1200;
    const viewportHeight = globalThis.innerHeight || 800;
    const maxLeft = Math.max(padding, viewportWidth - overlaySize.width - padding);
    const maxTop = Math.max(padding, viewportHeight - overlaySize.height - padding);
    return {
        top: Math.max(padding, Math.min(maxTop, viewportPoint.top)),
        left: Math.max(padding, Math.min(maxLeft, viewportPoint.left)),
    };
}

/**
 * Converts a viewport anchor rect into `host`-local coordinates and returns
 * the available host dimensions for flip-above and horizontal clamping.
 */
export function toLocalAnchorBox(
    host: HTMLElement | null | undefined,
    rect: ViewportAnchorRect,
): LocalAnchorBox {
    if (host) {
        const hostRect = host.getBoundingClientRect();
        return {
            top: rect.top - hostRect.top,
            bottom: rect.bottom - hostRect.top,
            left: rect.left - hostRect.left,
            right: rect.right - hostRect.left,
            hostWidth: hostRect.width || (globalThis.innerWidth || 1200),
            hostHeight: hostRect.height || (globalThis.innerHeight || 800),
        };
    }
    return {
        ...rect,
        hostWidth: globalThis.innerWidth || 1200,
        hostHeight: globalThis.innerHeight || 800,
    };
}

export interface VerticalSpan {
    top: number;
    bottom: number;
}

/**
 * Resolves a viewport-relative top coordinate for the desktop block handle
 * constrained inside `clipRect` (the scroll viewport). Returns `null` when
 * the block is scrolled out or too close to the bottom edge to avoid overlapping
 * the status bar.
 */
export function resolveClippedBlockHandleTop(
    blockRect: VerticalSpan,
    clipRect: VerticalSpan,
    handleHeight = 24,
    padding = 2,
): number | null {
    const visTop = Math.max(blockRect.top, clipRect.top);
    const visBottom = Math.min(blockRect.bottom, clipRect.bottom);
    if (visBottom - visTop < 4) return null;
    if (blockRect.top > clipRect.bottom - 16) return null;
    const maxTop = clipRect.bottom - handleHeight;
    if (maxTop < clipRect.top) return null;
    const rawTop = Math.max(blockRect.top + padding, clipRect.top + padding);
    return Math.min(rawTop, maxTop);
}

export interface BlockMenuPositionParams {
    anchorTop: number;
    anchorLeft: number;
    menuWidth: number;
    menuHeight: number;
    hostWidth: number;
    hostHeight: number;
    bottomLimit?: number;
    handleHeight?: number;
    gap?: number;
    padding?: number;
}

export interface BlockMenuPosition {
    top: number;
    left: number;
    flippedAbove: boolean;
}

/**
 * Positions the block action menu relative to the handle in host-local coords.
 * Opens below by default, flips above when clipped near the bottom/status bar,
 * and clamps within host bounds for very short viewports.
 */
export function resolveBlockMenuPosition(
    params: BlockMenuPositionParams,
): BlockMenuPosition {
    const handleHeight = params.handleHeight ?? 24;
    const gap = params.gap ?? 4;
    const padding = params.padding ?? 8;
    const effectiveBottomLimit = Math.min(
        params.bottomLimit ?? (params.hostHeight - padding),
        params.hostHeight - padding,
    );
    const belowTop = params.anchorTop + handleHeight + gap;
    const aboveTop = params.anchorTop - params.menuHeight - gap;
    const maxTop = Math.max(
        padding,
        params.hostHeight - params.menuHeight - padding,
    );

    let top: number;
    let flippedAbove: boolean;
    if (belowTop + params.menuHeight <= effectiveBottomLimit) {
        top = belowTop;
        flippedAbove = false;
    } else if (aboveTop >= padding) {
        top = aboveTop;
        flippedAbove = true;
    } else {
        const spaceAbove = params.anchorTop - padding;
        const spaceBelow = effectiveBottomLimit -
            (params.anchorTop + handleHeight);
        if (spaceAbove >= spaceBelow) {
            top = Math.max(padding, Math.min(maxTop, aboveTop));
            flippedAbove = true;
        } else {
            top = Math.max(padding, Math.min(maxTop, belowTop));
            flippedAbove = false;
        }
    }

    const maxLeft = Math.max(
        padding,
        params.hostWidth - params.menuWidth - padding,
    );
    const left = Math.max(
        padding,
        Math.min(maxLeft, Math.max(12, params.anchorLeft)),
    );

    return { top, left, flippedAbove };
}
