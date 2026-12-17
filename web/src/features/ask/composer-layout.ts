export type ComposerLayoutMode = "full" | "adaptive";

export interface ComposerExpandSignals {
    layoutMode: ComposerLayoutMode;
    text: string;
    isMultiline: boolean;
    attachmentCount: number;
    mentionedNoteCount: number;
    activeToolCount: number;
    isDraggingFiles: boolean;
    hasError: boolean;
    stickyExpanded: boolean;
}

/**
 * Deterministic expand signals that are independent of textarea width
 * (attachments, @note mentions, active file drag, errors, explicit newlines).
 */
export function hasStructuralExpandSignal(
    signals: Pick<
        ComposerExpandSignals,
        | "text"
        | "attachmentCount"
        | "mentionedNoteCount"
        | "isDraggingFiles"
        | "hasError"
    >,
): boolean {
    if (signals.text.includes("\n")) return true;
    if (signals.attachmentCount > 0) return true;
    if (signals.mentionedNoteCount > 0) return true;
    if (signals.isDraggingFiles) return true;
    if (signals.hasError) return true;
    return false;
}

/**
 * Determines whether the Ask composer should expand from its compact single-row
 * dock form into the full multi-row card layout. Driven by content and intent
 * rather than bare focus, preventing layout shift on incidental clicks.
 */
export function shouldExpandComposer(signals: ComposerExpandSignals): boolean {
    if (signals.layoutMode === "full") return true;
    if (signals.stickyExpanded) return true;
    if (signals.isMultiline) return true;
    if (hasStructuralExpandSignal(signals)) return true;
    return false;
}

/**
 * Hysteresis height check for detecting visual line wrap inside the composer
 * textarea without oscillating around the single-line width boundary.
 * Accounts for expanded-mode `minHeight` so a 1-line input inside a taller
 * expanded textarea (e.g. `min-height: 48px`) is not misclassified as wrapped.
 */
export function detectMultilineByHeight(params: {
    scrollHeight: number;
    singleLineHeight: number;
    wasMultiline: boolean;
    minHeight?: number;
    lineHeight?: number;
}): boolean {
    const {
        scrollHeight,
        singleLineHeight,
        wasMultiline,
        minHeight,
        lineHeight,
    } = params;
    if (singleLineHeight <= 0) return false;
    const floorHeight = Math.max(singleLineHeight, minHeight ?? 0);
    const effectiveLineHeight = lineHeight && lineHeight > 0
        ? lineHeight
        : singleLineHeight;
    const twoLineHeight = singleLineHeight + effectiveLineHeight;
    const expandDelta = minHeight && minHeight > singleLineHeight
        ? Math.min(10, Math.max(4, (twoLineHeight - floorHeight) * 0.5))
        : 10;
    const expandThreshold = floorHeight + expandDelta;
    const collapseThreshold = floorHeight + 2;
    return wasMultiline
        ? scrollHeight > collapseThreshold
        : scrollHeight > expandThreshold;
}

/**
 * Resolves the next visual-wrap sticky state for the adaptive composer.
 * Non-text structural signals (attachments, mentions, drag, errors) never
 * latch sticky state, and empty text always clears it immediately.
 */
export function resolveNextWrapSticky(params: {
    layoutMode: ComposerLayoutMode;
    text: string;
    isMultiline: boolean;
    isFocused: boolean;
    fitsCompactSingleLine: boolean | null;
    wasSticky: boolean;
}): boolean {
    if (params.layoutMode !== "adaptive") return false;
    if (params.text.length === 0) return false;
    if (params.isMultiline) return true;
    if (params.text.includes("\n") && params.isFocused) return true;
    if (!params.wasSticky) return false;
    if (params.isFocused) return true;
    return params.fitsCompactSingleLine === false;
}
