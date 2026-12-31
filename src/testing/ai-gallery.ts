import sharp from "sharp";
import type { DatabaseStore } from "../db/database.ts";
import type { AiBlobStore } from "../internal/storage/binary-asset-store.ts";
import { withStagedAsset } from "../features/ai/asset-service.ts";
import type { ImageRequest } from "../shared/ai/image-studio.ts";
import { finishImageTurn, stageImageTurn, storeImage } from "../features/ai/image-store.ts";

interface GalleryPhoto {
    bytes: Uint8Array<ArrayBuffer>;
    mimeType: "image/jpeg" | "image/png" | "image/webp";
    size: string;
}

async function solidPhoto(): Promise<GalleryPhoto> {
    const png = await sharp({
        create: {
            width: 900,
            height: 600,
            channels: 3,
            background: "#3388bb",
        },
    }).png().toBuffer();
    return {
        bytes: new Uint8Array(png.buffer, png.byteOffset, png.byteLength),
        mimeType: "image/png",
        size: "1024x1024",
    };
}

// Each pair represents an original and its edit, with separate physical files.
export async function seedImageGallery(
    store: DatabaseStore,
    aiBlobs: AiBlobStore,
    owner: string,
    provider: { id: string; name: string },
    space: { id: string },
    count: number,
    photos?: readonly GalleryPhoto[],
) {
    const samples = photos?.length ? photos : [await solidPhoto()];
    for (let n = 0; n < count; n++) {
        const { bytes, mimeType, size } = samples[n % samples.length];
        const data: ImageRequest = {
            prompt: "album",
            modelPk: "example",
            configurationId: "local",
            size,
            conversationId: null,
            spaceId: space.id,
            historyEnabled: true,
            expectedRevision: 0,
            expectedBranchRevision: 0,
            expectedActiveLeafMessageId: null,
            count: 1,
            edit: n % 2 === 1,
            sourceId: n % 2 ? "image-" + (n - 1) : null,
        };
        await withStagedAsset(store, aiBlobs, bytes, mimeType, (asset) =>
            store.nativeTransaction((db) => {
                const taskId = "task-" + n;
                const modelId = data.edit ? "draw" : "render";
                const input = { userId: owner, taskId, payload: data };
                stageImageTurn(db, input, data, [{
                    type: "image-pending", taskId, position: 1, size, prompt: data.prompt,
                }], modelId, provider.id, 1000 + n);
                storeImage(
                    db,
                    owner,
                    data,
                    {
                        type: "image-result",
                        imageId: "image-" + n,
                        assetId: asset.id,
                        position: 1,
                        modelPk: data.modelPk,
                        modelId,
                        providerName: provider.name,
                        size,
                        bytes: asset.size,
                        mimeType,
                        prompt: data.prompt,
                        sourceId: data.sourceId,
                        taskId,
                    },
                    asset,
                    1000 + n,
                );
                finishImageTurn(db, input, data, 1000 + n);
            }),
        );
    }
    return samples[0].bytes;
}
