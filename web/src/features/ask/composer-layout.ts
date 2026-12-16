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
 * Determines whether the Ask composer should expand from its compact single-row
 * dock form into the full multi-row card layout. Driven by content and intent
 * rather than bare focus, preventing layout shift on incidental clicks.
 */
export function shouldExpandComposer(signals: ComposerExpandSignals): boolean {
    if (signals.layoutMode === "full") return true;
    if (signals.stickyExpanded) return true;
    if (signals.isMultiline) return true;
    if (signals.text.includes("\n")) return true;
    if (signals.attachmentCount > 0) return true;
    if (signals.mentionedNoteCount > 0) return true;
    if (signals.activeToolCount > 0) return true;
    if (signals.isDraggingFiles) return true;
    if (signals.hasError) return true;
    return false;
}

/**
 * Hysteresis height check for detecting visual line wrap inside the composer
 * textarea without oscillating around the single-line width boundary.
 */
export function detectMultilineByHeight(params: {
    scrollHeight: number;
    singleLineHeight: number;
    wasMultiline: boolean;
}): boolean {
    const { scrollHeight, singleLineHeight, wasMultiline } = params;
    if (singleLineHeight <= 0) return false;
    const expandThreshold = singleLineHeight + 10;
    const collapseThreshold = singleLineHeight + 2;
    return wasMultiline
        ? scrollHeight > collapseThreshold
        : scrollHeight > expandThreshold;
}
