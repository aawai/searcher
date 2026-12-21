import { assertEquals } from "@std/assert";
import { WebAppIconService } from "./service.ts";
import sharp from "sharp";

Deno.test("WebAppIconService saves icon with v3 presentation metadata and auto-upgrades legacy records", async () => {
    const tempDir = await Deno.makeTempDir({ prefix: "icon-test-" });
    try {
        const service = new WebAppIconService(tempDir);
        const pngBytes = await sharp({
            create: {
                width: 180,
                height: 180,
                channels: 4,
                background: "#dc1e28",
            },
        }).png().toBuffer();

        const record1 = await service.saveIcon("user-1", pngBytes);
        assertEquals(record1.contentType, "image/webp");
        assertEquals(record1.presentationVersion, 3);
        assertEquals(record1.presentation?.mode, "fullbleed");
        assertEquals(record1.url, `/api/webapp-icons/${record1.id}?v=3`);

        // Fetch it back
        const fetched = await service.getIcon(record1.id);
        assertEquals(fetched !== null, true);
        assertEquals(fetched?.record.contentType, "image/webp");
        assertEquals(fetched?.record.presentation?.mode, "fullbleed");

        // Deduplication: saving same bytes returns same SHA-256 asset
        const record2 = await service.saveIcon("user-2", pngBytes);
        assertEquals(record2.sha256, record1.sha256);

        // Legacy v1 PNG asset auto-upgrades to v3 160x160 WebP on read
        const legacyId = "legacy-v1-icon";
        await Deno.writeFile(`${tempDir}/${legacyId}.png`, pngBytes);

        // Legacy v2 white-framed rounded card auto-upgrades to v3 via getPresentations()
        const v2Id = "legacy-v2-card";
        const v2Rgba = new Uint8Array(160 * 160 * 4);
        for (let y = 0; y < 160; y++) {
            for (let x = 0; x < 160; x++) {
                const inside = x >= 32 && x < 128 && y >= 32 && y < 128;
                v2Rgba.set(
                    inside ? [16, 110, 220, 255] : [255, 255, 255, 255],
                    (y * 160 + x) * 4,
                );
            }
        }
        const v2Bytes = await sharp(v2Rgba, {
            raw: { width: 160, height: 160, channels: 4 },
        }).webp().toBuffer();
        await Deno.writeFile(`${tempDir}/${v2Id}.webp`, v2Bytes);

        const manifestRaw = JSON.parse(
            await Deno.readTextFile(`${tempDir}/manifest.json`),
        );
        manifestRaw.push(
            {
                id: legacyId,
                ownerUserId: "user-1",
                contentType: "image/png",
                size: pngBytes.length,
                sha256: "legacy-sha",
                relativePath: `${legacyId}.png`,
                createdAt: 1000,
                presentationVersion: 1,
            },
            {
                id: v2Id,
                ownerUserId: "user-1",
                contentType: "image/webp",
                size: v2Bytes.length,
                sha256: "legacy-v2-sha",
                relativePath: `${v2Id}.webp`,
                createdAt: 2000,
                presentationVersion: 2,
            },
        );
        await Deno.writeTextFile(
            `${tempDir}/manifest.json`,
            JSON.stringify(manifestRaw),
        );
        service.invalidateCache();

        const upgraded = await service.getIcon(legacyId);
        assertEquals(upgraded !== null, true);
        assertEquals(upgraded?.record.contentType, "image/webp");
        assertEquals(upgraded?.record.presentationVersion, 3);
        assertEquals(upgraded?.record.relativePath, `${legacyId}.webp`);
        assertEquals(upgraded?.record.presentation?.mode, "fullbleed");
        const meta = await sharp(upgraded!.bytes).metadata();
        assertEquals(meta.format, "webp");
        assertEquals(meta.width, 160);

        const presentations = await service.getPresentations([
            v2Id,
            record1.id,
        ]);
        assertEquals(presentations.get(v2Id)?.mode, "fullbleed");
        assertEquals(presentations.get(record1.id)?.mode, "fullbleed");

        // Dangling IDs are skipped via warm manifest cache without re-reading disk.
        const origReadTextFile = Deno.readTextFile;
        let manifestReads = 0;
        Deno.readTextFile =
            ((path: string | URL, opts?: Deno.ReadFileOptions) => {
                if (String(path).endsWith("manifest.json")) manifestReads++;
                return origReadTextFile(path, opts);
            }) as typeof Deno.readTextFile;
        try {
            const warm = await service.getPresentations([
                record1.id,
                "dangling-non-existent-id",
            ]);
            assertEquals(warm.get(record1.id)?.mode, "fullbleed");
            assertEquals(warm.has("dangling-non-existent-id"), false);
            assertEquals(manifestReads, 0);
        } finally {
            Deno.readTextFile = origReadTextFile;
        }
    } finally {
        await Deno.remove(tempDir, { recursive: true }).catch(() => {});
    }
});
