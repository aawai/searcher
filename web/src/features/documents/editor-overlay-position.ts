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

export interface BlockHandleHorizontalParams {
    pmRect: { left: number; right: number; width: number };
    hostLeft: number | null;
    inPageMode: boolean;
    cssWidth?: number;
    cssPaddingLeft?: number;
    cssPaddingRight?: number;
    handleOffset?: number;
    paperInset?: number;
}

export interface BlockHandleHorizontalLayout {
    handleLeft: number;
    contentLeft: number;
    contentRight: number;
    hoverMinX: number;
    hoverMaxX: number;
}

/**
 * Computes horizontal coordinates for the block handle, hover zone, and drop
 * indicator so page-mode handles stay inside the paper margin instead of
 * spilling out onto the desk outside `.ProseMirror`.
 */
export function resolveBlockHandleHorizontalBounds(
    params: BlockHandleHorizontalParams,
): BlockHandleHorizontalLayout {
    const handleOffset = params.handleOffset ?? 28;
    const paperInset = params.paperInset ?? 4;
    const { pmRect, hostLeft, inPageMode } = params;

    if (!inPageMode) {
        const rawViewportLeft = pmRect.left - handleOffset;
        return {
            handleLeft: hostLeft !== null
                ? Math.max(4, rawViewportLeft - hostLeft)
                : Math.max(8, rawViewportLeft),
            contentLeft: pmRect.left,
            contentRight: pmRect.right,
            hoverMinX: pmRect.left - 44,
            hoverMaxX: pmRect.right + 16,
        };
    }

    const scale = params.cssWidth && params.cssWidth > 0
        ? pmRect.width / params.cssWidth
        : 1;
    const contentLeft = pmRect.left + (params.cssPaddingLeft ?? 0) * scale;
    const contentRight = Math.max(
        contentLeft,
        pmRect.right - (params.cssPaddingRight ?? 0) * scale,
    );
    const rawViewportLeft = Math.max(
        pmRect.left + paperInset,
        contentLeft - handleOffset,
    );
    return {
        handleLeft: hostLeft !== null
            ? Math.max(4, rawViewportLeft - hostLeft)
            : Math.max(8, rawViewportLeft),
        contentLeft,
        contentRight,
        hoverMinX: Math.min(pmRect.left, rawViewportLeft) - 8,
        hoverMaxX: pmRect.right + 16,
    };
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

export interface FloatingBarPositionParams {
    anchorRect: ViewportAnchorRect;
    host: HTMLElement | null | undefined;
    clipRect?: ViewportAnchorRect | null;
    overlaySize: OverlaySize;
    gap?: number;
    padding?: number;
    horizontalAlign?: "left" | "center";
}

/**
 * Positions a floating editor bar in host-local coordinates while respecting
 * a vertical safe clip rect (e.g. the scroll viewport below the main toolbar
 * and above the status bar).
 *
 * Placement priority:
 * 1. Above the anchor when it fits below `clipRect.top + padding`.
 * 2. Below the anchor when it fits above `clipRect.bottom - padding`.
 * 3. Pinned to the top safe boundary when the anchor is taller than the viewport.
 */
export function resolveFloatingBarPosition(
    params: FloatingBarPositionParams,
): OverlayPoint {
    const gap = params.gap ?? 6;
    const padding = params.padding ?? 8;
    const { anchorRect, host, clipRect, overlaySize } = params;

    const hostRect = host
        ? host.getBoundingClientRect()
        : (() => {
            const width = globalThis.innerWidth || 1200;
            const height = globalThis.innerHeight || 800;
            return { top: 0, left: 0, width, height, right: width, bottom: height };
        })();

    const safeTop =
        (clipRect ? Math.max(hostRect.top, clipRect.top) : hostRect.top) +
        padding;
    const safeBottom =
        (clipRect ? Math.min(hostRect.bottom, clipRect.bottom) : hostRect.bottom) -
        padding;
    const maxTopViewport = Math.max(safeTop, safeBottom - overlaySize.height);

    const aboveTop = anchorRect.top - overlaySize.height - gap;
    const belowTop = anchorRect.bottom + gap;

    let viewportTop: number;
    if (aboveTop >= safeTop) {
        viewportTop = Math.min(maxTopViewport, aboveTop);
    } else if (belowTop + overlaySize.height <= safeBottom) {
        viewportTop = Math.max(safeTop, belowTop);
    } else {
        viewportTop = safeTop;
    }

    const effectiveWidth = Math.min(
        overlaySize.width,
        Math.max(0, hostRect.width - padding * 2),
    );
    const desiredLeft = params.horizontalAlign === "center"
        ? (anchorRect.left + anchorRect.right) / 2 -
            effectiveWidth / 2 -
            hostRect.left
        : anchorRect.left - hostRect.left;
    const maxLeft = Math.max(
        padding,
        hostRect.width - effectiveWidth - padding,
    );
    const localLeft = Math.max(padding, Math.min(maxLeft, desiredLeft));
    const localTop = viewportTop - hostRect.top;

    return { top: localTop, left: localLeft };
}

export interface SlashMenuPositionParams {
    anchorTop: number;
    anchorBottom: number;
    anchorLeft: number;
    menuWidth: number;
    menuHeight: number;
    maxMenuHeight?: number;
    hostWidth: number;
    hostHeight: number;
    gap?: number;
    padding?: number;
}

export interface SlashMenuPosition {
    top: number;
    left: number;
    maxHeight: number;
    flippedAbove: boolean;
}

/**
 * Positions the slash command menu in host-local coordinates using its real
 * (or estimated) height so filtered short menus stay tightly anchored to the
 * caret instead of floating far above it.
 */
export function resolveSlashMenuPosition(
    params: SlashMenuPositionParams,
): SlashMenuPosition {
    const maxMenuHeight = params.maxMenuHeight ?? 360;
    const gap = params.gap ?? 6;
    const padding = params.padding ?? 8;

    const spaceBelow = params.hostHeight - padding - params.anchorBottom;
    const spaceAbove = params.anchorTop - gap - padding;
    const totalUsable = Math.max(40, params.hostHeight - padding * 2);
    const desiredHeight = Math.min(
        maxMenuHeight,
        Math.max(40, params.menuHeight),
    );

    let top: number;
    let maxHeight: number;
    let flippedAbove: boolean;
    if (desiredHeight <= spaceBelow) {
        maxHeight = Math.min(maxMenuHeight, totalUsable, Math.max(120, spaceBelow));
        top = Math.max(padding, params.anchorBottom);
        flippedAbove = false;
    } else if (desiredHeight <= spaceAbove || spaceAbove > spaceBelow) {
        if (spaceAbove >= 40) {
            maxHeight = Math.min(maxMenuHeight, spaceAbove, totalUsable);
            const placedHeight = Math.min(desiredHeight, maxHeight);
            top = Math.max(padding, params.anchorTop - gap - placedHeight);
            flippedAbove = true;
        } else {
            maxHeight = Math.min(maxMenuHeight, totalUsable);
            const placedHeight = Math.min(desiredHeight, maxHeight);
            top = Math.max(
                padding,
                Math.min(
                    params.hostHeight - padding - placedHeight,
                    params.anchorTop - gap - placedHeight,
                ),
            );
            flippedAbove = true;
        }
    } else {
        if (spaceBelow >= 40) {
            maxHeight = Math.min(maxMenuHeight, spaceBelow, totalUsable);
            const placedHeight = Math.min(desiredHeight, maxHeight);
            top = Math.max(
                padding,
                Math.min(
                    params.hostHeight - padding - placedHeight,
                    params.anchorBottom,
                ),
            );
            flippedAbove = false;
        } else {
            maxHeight = Math.min(maxMenuHeight, totalUsable);
            const placedHeight = Math.min(desiredHeight, maxHeight);
            top = Math.max(
                padding,
                Math.min(
                    params.hostHeight - padding - placedHeight,
                    params.anchorBottom,
                ),
            );
            flippedAbove = false;
        }
    }

    const maxLeft = Math.max(
        padding,
        params.hostWidth - params.menuWidth - padding,
    );
    const left = Math.max(padding, Math.min(maxLeft, params.anchorLeft));

    return { top, left, maxHeight, flippedAbove };
}
