import sharp from "sharp";
import type { DatabaseStore } from "../db/database.ts";
import type { AiBlobStore } from "../internal/storage/binary-asset-store.ts";
import { withStagedAsset } from "../features/ai/asset-service.ts";
import type { ImageRequest } from "../shared/ai/image-studio.ts";
import { storeImage } from "../features/ai/image-store.ts";

// Each pair represents an original and its edit, with separate physical files.
export async function seedImageGallery(
    store: DatabaseStore,
    aiBlobs: AiBlobStore,
    owner: string,
    provider: { id: string; name: string },
    space: { id: string },
    count: number,
) {
    const original = new Uint8Array(
        await sharp({
            create: {
                width: 900,
                height: 600,
                channels: 3,
                background: "#3388bb",
            },
        })
            .png()
            .toBuffer(),
    );
    const mimeType = "image/png";
    const p: ImageRequest = {
        prompt: "album",
        modelPk: "example",
        sourceId: null,
        configurationId: "local",
        size: "1024x1024",
        conversationId: null,
        spaceId: space.id,
        historyEnabled: true,
        expectedRevision: 0,
        expectedBranchRevision: 0,
        expectedActiveLeafMessageId: null,
        count: 1,
        edit: false,
    };
    for (let n = 0; n < count; n++) {
        const data = {
            ...p,
            sourceId: n % 2 ? "image-" + (n - 1) : null,
        };
        await withStagedAsset(store, aiBlobs, original, mimeType, (asset) =>
            store.nativeTransaction((db) =>
                storeImage(
                    db,
                    owner,
                    data,
                    {
                        type: "image-result",
                        imageId: "image-" + n,
                        assetId: asset.id,
                        position: 1,
                        modelPk: p.modelPk,
                        modelId: n % 2 ? "draw" : "render",
                        providerName: provider.name,
                        size: p.size,
                        bytes: asset.size,
                        mimeType,
                        prompt: p.prompt,
                        sourceId: data.sourceId,
                        taskId: "task-" + n,
                    },
                    asset,
                    provider.id,
                    1000 + n,
                ),
            ),
        );
    }
    return original;
}
