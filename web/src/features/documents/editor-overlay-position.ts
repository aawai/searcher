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
