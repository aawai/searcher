/**
 * Default portal container for Top Layer popups (`document.body`).
 *
 * Without a container, `@ui-sdk/react` renders Top Layer popups in-place inside
 * their trigger's DOM subtree when the browser supports `[popover]`, which
 * exposes popup content to ancestor descendant selectors (for example
 * `.top-actions button` / `.top-actions a`) and inherited typography/layout
 * styles. Portaling to `document.body` preserves DOM isolation while keeping
 * native Top Layer stacking.
 */
export function defaultPortalContainer(): HTMLElement | undefined {
    return typeof document !== "undefined" ? document.body : undefined;
}
