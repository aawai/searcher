export interface BotanicalDryBrushProfile {
    readonly tracks: number;
    readonly samples: number;
    readonly data: Uint8Array;
}

export interface BotanicalTexturePack {
    readonly washMask: CanvasImageSource | null;
    readonly dryBrushMask: CanvasImageSource | null;
    readonly dryBrushProfile: BotanicalDryBrushProfile | null;
}

export const BOTANICAL_WASH_MASK_URL = "/textures/botanical-wash-mask.webp";
export const BOTANICAL_DRY_BRUSH_MASK_URL =
    "/textures/botanical-dry-brush-mask.webp";

const textureStore: {
    loaded: BotanicalTexturePack | null;
    pending: Promise<BotanicalTexturePack | null> | null;
} = {
    loaded: null,
    pending: null,
};

function loadDecodedImage(url: string): Promise<HTMLImageElement | null> {
    if (typeof Image === "undefined") return Promise.resolve(null);
    return new Promise((resolve) => {
        const img = new Image();
        img.decoding = "async";
        let settled = false;
        const finish = (result: HTMLImageElement | null) => {
            if (settled) return;
            settled = true;
            img.onload = null;
            img.onerror = null;
            resolve(result);
        };
        const onReady = () => {
            if (typeof img.decode === "function") {
                void img.decode().then(
                    () => finish(img.naturalWidth > 0 ? img : null),
                    () => finish(img.naturalWidth > 0 ? img : null),
                );
            } else {
                finish(img.naturalWidth > 0 ? img : null);
            }
        };
        img.onload = onReady;
        img.onerror = () => finish(null);
        img.src = url;
        if (img.complete) {
            if (img.naturalWidth > 0) onReady();
            else finish(null);
        }
    });
}

/**
 * Samples a horizontal dry-brush alpha mask into a compact 2D track table (tracks x samples).
 * Safe no-op returning null in headless/mock environments lacking Canvas 2D getImageData.
 */
export function extractDryBrushProfile(
    image: CanvasImageSource | null | undefined,
    tracks = 8,
    samples = 256,
): BotanicalDryBrushProfile | null {
    if (
        !image ||
        typeof document === "undefined" ||
        typeof document.createElement !== "function"
    ) {
        return null;
    }
    try {
        const sampleH = Math.max(tracks, 64);
        const canvas = document.createElement("canvas");
        canvas.width = samples;
        canvas.height = sampleH;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (
            !ctx ||
            typeof ctx.drawImage !== "function" ||
            typeof ctx.getImageData !== "function"
        ) {
            return null;
        }
        ctx.clearRect(0, 0, samples, sampleH);
        ctx.drawImage(image, 0, 0, samples, sampleH);
        const rgba = ctx.getImageData(0, 0, samples, sampleH).data;
        const data = new Uint8Array(tracks * samples);
        const bandH = sampleH / tracks;
        for (let t = 0; t < tracks; t++) {
            const yStart = Math.floor(t * bandH);
            const yEnd = Math.max(yStart + 1, Math.floor((t + 1) * bandH));
            const rows = yEnd - yStart;
            for (let x = 0; x < samples; x++) {
                let sum = 0;
                for (let y = yStart; y < yEnd; y++) {
                    sum += rgba[(y * samples + x) * 4 + 3];
                }
                data[t * samples + x] = Math.round(sum / rows);
            }
        }
        return { tracks, samples, data };
    } catch {
        return null;
    }
}

export function getLoadedBotanicalTextures(): BotanicalTexturePack | null {
    return textureStore.loaded;
}

export function loadBotanicalTextures(): Promise<BotanicalTexturePack | null> {
    if (textureStore.loaded) return Promise.resolve(textureStore.loaded);
    if (typeof Image === "undefined") return Promise.resolve(null);
    if (!textureStore.pending) {
        textureStore.pending = Promise.all([
            loadDecodedImage(BOTANICAL_WASH_MASK_URL),
            loadDecodedImage(BOTANICAL_DRY_BRUSH_MASK_URL),
        ]).then(([washMask, dryBrushMask]) => {
            if (!washMask && !dryBrushMask) {
                textureStore.pending = null;
                return null;
            }
            const pack: BotanicalTexturePack = {
                washMask,
                dryBrushMask,
                dryBrushProfile: extractDryBrushProfile(dryBrushMask),
            };
            textureStore.loaded = pack;
            return pack;
        }).catch(() => {
            textureStore.pending = null;
            return null;
        });
    }
    return textureStore.pending;
}
