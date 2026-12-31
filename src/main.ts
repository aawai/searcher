import { flushLogger, logger } from "@logger";
import { createApp } from "./app.ts";
import { openDatabase } from "./db/database.ts";
import { migrateDatabase } from "./db/migrate-runner.ts";
import { backfillDocumentMaterializedData } from "./db/m4-backfill.ts";
import { migrateInlineBlobsToDisk } from "./db/blob-migrator.ts";
import {
    expirePasteAssets,
    retryDocumentAssetCollection,
} from "./features/documents/assets.ts";
import { AuthService } from "./features/auth/service.ts";
import { AiService } from "./features/ai/service.ts";
import { referencePrices } from "./features/ai/reference-prices.ts";
import { deploymentRollout } from "./features/ai/rollout.ts";
import { stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
    type RunningHttpServer,
    startHttpServer,
} from "./internal/fs/runtime.ts";
import { WebAppIconService } from "./features/webapp-icons/service.ts";
import {
    backfillLegacySqliteDocumentAssets,
    sweepDocumentAssetFiles,
    DocumentAssetStore,
} from "./features/documents/asset-store.ts";
import {
    AiBlobStore,
    AvatarAssetStore,
} from "./internal/storage/binary-asset-store.ts";

export function isLoopbackOriginHost(hostname: string): boolean {
    return ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
}

export function isPrivateLanOriginHost(hostname: string): boolean {
    const normalized = hostname.trim().toLowerCase();
    if (!normalized) return false;

    const ipv4Parts = normalized.split(".");
    if (ipv4Parts.length === 4 && ipv4Parts.every((p) => /^\d+$/.test(p))) {
        const nums = ipv4Parts.map(Number);
        if (nums.some((n) => n < 0 || n > 255)) return false;
        const [a, b] = nums;
        if (a === 10) return true;
        if (a === 172 && b >= 16 && b <= 31) return true;
        if (a === 192 && b === 168) return true;
        if (a === 100 && b >= 64 && b <= 127) return true;
        if (a === 169 && b === 254) return true;
        return false;
    }

    if (normalized.startsWith("[") && normalized.endsWith("]")) {
        const ipv6 = normalized.slice(1, -1);
        return /^f[cd][0-9a-f]{0,2}:/.test(ipv6) ||
            /^fe[89ab][0-9a-f]?:/.test(ipv6);
    }

    return /\.(localhost|local|lan|internal)$/.test(normalized);
}

export function parseAppOrigin(
    rawValue: string | undefined,
    nodeEnv: string | undefined,
): string {
    const isProduction = nodeEnv === "production";
    const value = rawValue ??
        (isProduction ? undefined : "http://localhost:34567");
    if (!value) throw new Error("APP_ORIGIN is required in production");
    const origins = value.split(",").map((entry) => entry.trim());
    for (const entry of origins) {
        let origin: URL;
        try {
            origin = new URL(entry);
        } catch {
            throw new Error("APP_ORIGIN must contain exact HTTP(S) origins");
        }
        if (
            origin.origin !== entry ||
            !["http:", "https:"].includes(origin.protocol)
        ) {
            throw new Error("APP_ORIGIN must contain exact HTTP(S) origins");
        }
        if (
            origin.protocol === "http:" &&
            !isLoopbackOriginHost(origin.hostname)
        ) {
            if (isProduction) {
                throw new Error("APP_ORIGIN requires HTTPS outside loopback");
            }
            if (!isPrivateLanOriginHost(origin.hostname)) {
                throw new Error(
                    "APP_ORIGIN requires HTTPS outside loopback or private LAN in development",
                );
            }
        }
    }
    return origins.join(",");
}

function appOrigin(): string {
    return parseAppOrigin(process.env.APP_ORIGIN, process.env.NODE_ENV);
}

if (import.meta.main) {
    const origin = appOrigin();
    if (deploymentRollout().reason === "invalid")
        logger.warn("AI_ROLLOUT 配置为空或包含未知能力、无效阶段，已回退为只读");
    const port = Number(process.env.PORT ?? "34567");
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error("Invalid PORT");
    }
    if (process.env.NODE_ENV === "production") {
        await stat(new URL("../web/dist/index.html", import.meta.url));
    }
    const dbPath = process.env.DATABASE_PATH ?? "./data/searcher.sqlite";
    const store = openDatabase(dbPath);
    let server: RunningHttpServer | undefined;
    let ai: AiService | undefined;
    let pasteTimer: NodeJS.Timeout | undefined;
    let catalogTimer: NodeJS.Timeout | undefined;
    let cleanup: Promise<void> | undefined;
    try {
        const documentAssets = DocumentAssetStore.forDatabase(
            store.storagePath,
        );
        const avatarAssets = new AvatarAssetStore(
            dbPath === ":memory:"
                ? ":memory:"
                : join(dirname(dbPath), "avatars"),
        );
        const aiBlobs = new AiBlobStore(
            dbPath === ":memory:"
                ? ":memory:"
                : join(dirname(dbPath), "ai-blobs"),
        );
        const migratedAssets = await backfillLegacySqliteDocumentAssets(
            store,
            documentAssets,
        );
        if (migratedAssets > 0) {
            logger.info(
                { migratedAssets },
                "Backfilled legacy SQLite document assets to disk",
            );
        }
        await migrateDatabase(store);
        await sweepDocumentAssetFiles(store, documentAssets);
        await retryDocumentAssetCollection(store, documentAssets);
        const backfilledDocs = await backfillDocumentMaterializedData(store);
        if (backfilledDocs > 0) {
            logger.info(
                { backfilledDocs },
                "Backfilled materialized document metadata and relations",
            );
        }
        const blobMigration = await migrateInlineBlobsToDisk(store, {
            avatarStore: avatarAssets,
            aiBlobStore: aiBlobs,
        });
        if (
            blobMigration.migratedAvatars > 0 ||
            blobMigration.migratedAiBlobs > 0 ||
            blobMigration.checkpointed ||
            blobMigration.vacuumed
        ) {
            logger.info(
                blobMigration,
                "Migrated inline avatars and AI blobs to disk",
            );
        }
        const auth = new AuthService({ store, origin });
        await auth.getDummyHash();
        const icons = new WebAppIconService();
        ai = new AiService({ store, icons, aiBlobs });
        ai.startTemporaryCleanup();
        const app = createApp({
            store,
            auth,
            origin,
            ai,
            icons,
            documentAssets,
            avatarAssets,
            aiBlobs,
        });
        await referencePrices.load(dbPath);
        await ai.tasks.recover();
        server = await startHttpServer(app.fetch, { port });
        logger.info({ port }, "Searcher started");
        void referencePrices.refresh(dbPath);
        catalogTimer = setInterval(() => void referencePrices.refresh(dbPath), 3_600_000);
        catalogTimer.unref();
        pasteTimer = setInterval(() => {
            cleanup ??= expirePasteAssets(store, documentAssets)
                .catch(() => logger.warn("Document paste cleanup deferred"))
                .finally(() => {
                    cleanup = undefined;
                });
        }, 15 * 60_000);
        pasteTimer.unref();
    } catch (error) {
        await ai?.stopTemporaryCleanup();
        await store.close();
        throw error;
    }

    let stopping: Promise<void> | undefined;
    const shutdown = () => {
        stopping ??= (async () => {
            try {
                clearInterval(pasteTimer);
                clearInterval(catalogTimer);
                await cleanup;
                await server?.shutdown();
                await ai?.stopTemporaryCleanup();
                await store.close();
                await flushLogger();
                process.exit(0);
            } catch (error) {
                console.error("Searcher shutdown failed", error);
                process.exit(1);
            }
        })();
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
}
