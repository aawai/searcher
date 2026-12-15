export const QUICK_CAPTURE_EVENT = "searcher:quick-capture";

/**
 * Dispatches a lightweight custom event when Shift+Enter quick capture
 * succeeds so the Dock "notes" icon can catch it in sync with the search
 * frame sweep and botanical ink resonance.
 */
export function emitQuickCaptureFeedback(): void {
    if (
        typeof globalThis.dispatchEvent !== "function" ||
        typeof CustomEvent !== "function"
    ) {
        return;
    }
    globalThis.dispatchEvent(new CustomEvent(QUICK_CAPTURE_EVENT));
}
