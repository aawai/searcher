import sharp from "sharp";
import type { DatabaseStore } from "../db/database.ts";
import {
    type AiBlobStore,
    computeSha256Hex,
} from "../internal/storage/binary-asset-store.ts";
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
    const sha256 = await computeSha256Hex(original);
    const mimeType = "image/png";
    const refs: string[] = [];
    for (let n = 0; n < count; n++)
        refs.push(await aiBlobs.write("file-" + n, original));
    await store.nativeTransaction((db) => {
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
        refs.forEach((storageRef, n) => {
            const imageId = "image-" + n;
            const assetId = "file-" + n;
            const taskId = "task-" + n;
            const data = {
                ...p,
                sourceId: n % 2 ? "image-" + (n - 1) : null,
            };
            storeImage(
                db,
                owner,
                data,
                {
                    type: "image-result",
                    imageId,
                    assetId,
                    position: 1,
                    modelPk: p.modelPk,
                    modelId: n % 2 ? "draw" : "render",
                    providerName: provider.name,
                    size: p.size,
                    bytes: original.length,
                    mimeType,
                    prompt: p.prompt,
                    sourceId: data.sourceId,
                    taskId,
                },
                {
                    id: assetId,
                    sha256,
                    size: original.length,
                    storageRef,
                    mimeType,
                },
                provider.id,
                1000 + n,
            );
        });
    });
    return original;
}
