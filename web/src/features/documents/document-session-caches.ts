// A session change must invalidate already-loaded document caches synchronously,
// without pulling the editor's attachment and lock APIs into the startup bundle.
const caches: { assets?: () => void; lock?: () => void } = {};

export function registerDocumentSessionCache(
    name: keyof typeof caches,
    clear: () => void,
) {
    caches[name] = clear;
}

export function clearDocumentSessionCaches() {
    caches.assets?.();
    caches.lock?.();
}
