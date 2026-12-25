import { test } from "vitest";
import { assertEquals, assertStrictEquals } from "@std/assert";
import { act, createElement, Fragment } from "react";
import {
    deriveWallpaperAccent,
    type WallpaperAccent,
} from "../../design-system/wallpaper-accent.ts";
import { withMounted } from "../../testing/react.ts";
import {
    useWallpaperAccent,
    WallpaperAccentCache,
    type WallpaperSample,
} from "./wallpaper-accent-source.ts";

function makeSample(r: number, g: number, b: number): WallpaperSample {
    const data = new Uint8ClampedArray(16 * 4);
    for (let i = 0; i < 16; i++) {
        data[i * 4] = r;
        data[i * 4 + 1] = g;
        data[i * 4 + 2] = b;
        data[i * 4 + 3] = 255;
    }
    return { pixels: { width: 4, height: 4, data } };
}

function makeAccent(r: number, g: number, b: number): WallpaperAccent {
    return deriveWallpaperAccent(makeSample(r, g, b).pixels);
}

test("WallpaperAccentCache: cache hit short-circuits sampling and persists once", async () => {
    let sampleCalls = 0;
    let writeCalls = 0;
    const persisted = new Map<string, WallpaperAccent>();
    const sample = makeSample(40, 120, 210);
    const cache = new WallpaperAccentCache({
        maxEntries: 4,
        sample: () => {
            sampleCalls += 1;
            return Promise.resolve(sample);
        },
        readPersisted: (source) => persisted.get(source) ?? null,
        writePersisted: (source, accent) => {
            writeCalls += 1;
            persisted.set(source, accent);
        },
    });

    const first = await cache.load("https://example.com/a.png");
    const second = await cache.load("https://example.com/a.png");

    assertEquals(sampleCalls, 1);
    assertEquals(writeCalls, 1);
    assertStrictEquals(first, second);

    // Persisted cache hit warms in-memory LRU without sampling.
    const coldCache = new WallpaperAccentCache({
        maxEntries: 4,
        sample: () => {
            throw new Error("should not sample on persisted cache hit");
        },
        readPersisted: (source) => persisted.get(source) ?? null,
        writePersisted: () => {
            throw new Error("should not rewrite persisted cache on hit");
        },
    });
    assertStrictEquals(coldCache.get("https://example.com/a.png"), first);
    assertStrictEquals(
        await coldCache.load("https://example.com/a.png"),
        first,
    );
});

test("WallpaperAccentCache: bounded LRU evicts least recently used entry", async () => {
    const sampled: string[] = [];
    const cache = new WallpaperAccentCache({
        maxEntries: 2,
        sample: (source) => {
            sampled.push(source);
            const seed = source.endsWith("a")
                ? [20, 80, 180]
                : source.endsWith("b")
                ? [180, 60, 40]
                : [40, 160, 80];
            return Promise.resolve(makeSample(seed[0], seed[1], seed[2]));
        },
        readPersisted: () => null,
        writePersisted: () => {},
    });

    const a = await cache.load("https://example.com/a");
    await cache.load("https://example.com/b");
    assertEquals(cache.size, 2);

    // Touch `a` so `b` becomes least recently used.
    assertStrictEquals(cache.get("https://example.com/a"), a);

    await cache.load("https://example.com/c");
    assertEquals(cache.size, 2);
    assertStrictEquals(cache.get("https://example.com/a"), a);
    assertEquals(cache.get("https://example.com/b"), null);
    assertEquals(sampled, [
        "https://example.com/a",
        "https://example.com/b",
        "https://example.com/c",
    ]);
});

test("WallpaperAccentCache: deduplicates concurrent in-flight loads and clears failed entries", async () => {
    let sampleCalls = 0;
    const deferred = Promise.withResolvers<WallpaperSample | null>();
    const cache = new WallpaperAccentCache({
        maxEntries: 4,
        sample: () => {
            sampleCalls += 1;
            return sampleCalls === 1
                ? deferred.promise
                : Promise.resolve(makeSample(90, 140, 60));
        },
        readPersisted: () => null,
        writePersisted: () => {},
    });

    const p1 = cache.load("https://example.com/shared.png");
    const p2 = cache.load("https://example.com/shared.png");
    assertStrictEquals(p1, p2);
    assertEquals(sampleCalls, 1);

    deferred.resolve(null);
    const [r1, r2] = await Promise.all([p1, p2]);
    assertEquals(r1, null);
    assertEquals(r2, null);

    // Failed/null result is not cached, so a subsequent attempt retries once.
    const retry = await cache.load("https://example.com/shared.png");
    assertEquals(sampleCalls, 2);
    assertEquals(retry !== null, true);
});

test("WallpaperAccentCache: clear() prevents stale in-flight write-back", async () => {
    const deferred = Promise.withResolvers<WallpaperSample | null>();
    let writes = 0;
    const cache = new WallpaperAccentCache({
        maxEntries: 4,
        sample: () => deferred.promise,
        readPersisted: () => null,
        writePersisted: () => {
            writes += 1;
        },
    });

    const pending = cache.load("https://example.com/stale.png");
    cache.clear();
    deferred.resolve(makeSample(10, 20, 30));
    await pending;

    assertEquals(cache.size, 0);
    assertEquals(writes, 0);
    assertEquals(cache.get("https://example.com/stale.png"), null);
});

test("useWallpaperAccent: short-circuits effect on cache hit and dedupes simultaneous callers", async () => {
    const origImage = globalThis.Image;
    const origStorage = globalThis.localStorage;
    const origCreateElement = globalThis.document?.createElement;

    const storageMap = new Map<string, string>();
    const fakeStorage = {
        getItem: (k: string) => storageMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
            storageMap.set(k, v);
        },
        removeItem: (k: string) => {
            storageMap.delete(k);
        },
        clear: () => storageMap.clear(),
        key: (i: number) => [...storageMap.keys()][i] ?? null,
        get length() {
            return storageMap.size;
        },
    } as Storage;

    let decodeCalls = 0;
    const decodeGate = Promise.withResolvers<void>();

    class FakeImage {
        crossOrigin = "";
        src = "";
        naturalWidth = 4;
        naturalHeight = 4;
        decode(): Promise<void> {
            decodeCalls += 1;
            return decodeGate.promise;
        }
    }

    try {
        Object.defineProperty(globalThis, "localStorage", {
            configurable: true,
            value: fakeStorage,
        });
        Object.defineProperty(globalThis, "Image", {
            configurable: true,
            value: FakeImage,
        });

        await withMounted(async ({ document, render }) => {
            const sample = makeSample(30, 100, 180);
            const createElementOrig = document.createElement.bind(document);
            Object.defineProperty(document, "createElement", {
                configurable: true,
                value: (tag: string) => {
                    if (tag === "canvas") {
                        return {
                            width: 4,
                            height: 4,
                            getContext: () => ({
                                drawImage: () => {},
                                getImageData: () => sample.pixels,
                            }),
                        };
                    }
                    return createElementOrig(tag);
                },
            });

            function Probe(
                { id, source }: { id: string; source: string },
            ) {
                const accent = useWallpaperAccent(source);
                return createElement(
                    "span",
                    { "data-probe": id },
                    accent?.darkTone.ambientPrimary ?? "none",
                );
            }

            const uncachedUrl =
                "https://example.com/wallpaper-dedup-test-1.png";
            await render(
                createElement(
                    Fragment,
                    null,
                    createElement(Probe, { id: "app", source: uncachedUrl }),
                    createElement(Probe, {
                        id: "settings",
                        source: uncachedUrl,
                    }),
                ),
            );

            // Simultaneous callers share one Image decode.
            assertEquals(decodeCalls, 1);

            await act(async () => {
                decodeGate.resolve();
                await Promise.resolve();
                await Promise.resolve();
                await Promise.resolve();
            });

            const expected = makeAccent(30, 100, 180).darkTone.ambientPrimary;
            assertEquals(
                document.querySelector('[data-probe="app"]')?.textContent,
                expected,
            );
            assertEquals(
                document.querySelector('[data-probe="settings"]')?.textContent,
                expected,
            );

            // Clear localStorage; in-memory LRU still short-circuits effect with 0 new decodes.
            storageMap.clear();
            await render(
                createElement(Probe, { id: "revisit", source: uncachedUrl }),
            );
            assertEquals(decodeCalls, 1);
            assertEquals(
                document.querySelector('[data-probe="revisit"]')?.textContent,
                expected,
            );
        });
    } finally {
        Object.defineProperty(globalThis, "Image", {
            configurable: true,
            value: origImage,
        });
        Object.defineProperty(globalThis, "localStorage", {
            configurable: true,
            value: origStorage,
        });
        if (origCreateElement && globalThis.document) {
            Object.defineProperty(globalThis.document, "createElement", {
                configurable: true,
                value: origCreateElement,
            });
        }
    }
});
