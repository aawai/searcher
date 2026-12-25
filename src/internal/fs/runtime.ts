import { createReadStream } from "node:fs";
import { mkdtemp, open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { serve } from "@hono/node-server";

export function openFileWebStream(
    filePath: string,
): ReadableStream<Uint8Array> {
    const nodeStream = createReadStream(filePath, { autoClose: true });
    return Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
}

export function isNotFoundError(err: unknown): boolean {
    const code = (err as NodeJS.ErrnoException | null | undefined)?.code;
    return code === "ENOENT" || code === "ENOTDIR";
}

export async function makeTempFile(options?: {
    dir?: string;
    prefix?: string;
    suffix?: string;
}): Promise<string> {
    const baseDir = options?.dir ?? tmpdir();
    const prefix = options?.prefix ?? "tmp-";
    const suffix = options?.suffix ?? "";
    for (let attempt = 0; attempt < 16; attempt++) {
        const filePath = join(
            baseDir,
            `${prefix}${crypto.randomUUID()}${suffix}`,
        );
        try {
            const handle = await open(filePath, "wx");
            await handle.close();
            return filePath;
        } catch (err) {
            if ((err as NodeJS.ErrnoException)?.code === "EEXIST") continue;
            throw err;
        }
    }
    throw new Error("Failed to create unique temporary file");
}

export async function makeTempDir(options?: {
    dir?: string;
    prefix?: string;
}): Promise<string> {
    const baseDir = options?.dir ?? tmpdir();
    const prefix = options?.prefix ?? "tmp-";
    return await mkdtemp(join(baseDir, prefix));
}

export interface RunningHttpServer {
    readonly port: number;
    readonly shutdown: () => Promise<void>;
}

export async function startHttpServer(
    fetch: (request: Request) => Response | Promise<Response>,
    options: { port: number; hostname?: string },
): Promise<RunningHttpServer> {
    let resolveListening: (() => void) | undefined;
    let rejectListening: ((err: unknown) => void) | undefined;
    const listening = new Promise<void>((resolve, reject) => {
        resolveListening = resolve;
        rejectListening = reject;
    });

    const server = serve(
        {
            fetch,
            port: options.port,
            hostname: options.hostname,
        },
        () => {
            resolveListening?.();
        },
    );

    const onError = (err: unknown) => {
        rejectListening?.(err);
    };
    server.once("error", onError);
    try {
        await listening;
    } finally {
        server.off("error", onError);
    }

    const addr = server.address() as AddressInfo | null;
    if (!addr || typeof addr === "string") {
        server.close();
        throw new Error("HTTP server did not expose a TCP port");
    }

    const shutdown = async () => {
        await new Promise<void>((resolve, reject) => {
            server.close((err) => {
                if (err) reject(err);
                else resolve();
            });
            if (
                "closeAllConnections" in server &&
                typeof server.closeAllConnections === "function"
            ) {
                server.closeAllConnections();
            }
        });
    };

    return { port: addr.port, shutdown };
}
