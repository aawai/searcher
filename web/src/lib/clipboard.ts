/**
 * Copies plain text to the clipboard with a fallback for environments where
 * `navigator.clipboard.writeText` is unavailable or denied.
 * Returns `true` only when a copy path actually succeeds.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
    if (
        typeof navigator !== "undefined" &&
        typeof navigator.clipboard?.writeText === "function"
    ) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch {
            // Fall through to execCommand fallback below.
        }
    }

    if (
        typeof document === "undefined" ||
        !document.body ||
        typeof document.execCommand !== "function"
    ) {
        return false;
    }

    const active = document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.top = "-9999px";
    textarea.style.left = "-9999px";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);

    try {
        textarea.select();
        textarea.setSelectionRange(0, text.length);
        return document.execCommand("copy");
    } catch {
        return false;
    } finally {
        textarea.remove();
        if (active && active.isConnected) {
            active.focus({ preventScroll: true });
        }
    }
}
