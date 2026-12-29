import type { AiChange } from "../../shared/ai/spaces.ts";
import { sseResponse } from "@internal/hono/middleware/response.ts";

import type { DatabaseStore } from "../../db/database.ts";
import { and, eq, gt, asc } from "drizzle-orm";
import { aiMemories } from "../../db/ai-space-schema.ts";

type Channel = {
    sequence: number;
    listeners: Set<(data: Uint8Array) => void>;
    expiry?: { refresh: () => void; dispose: () => void };
};

// One timer per connected account; expiry still gates every read without a subscriber.
function watchExpiry(store: DatabaseStore, userId: string) {
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function dispose() {
        generation++;
        clearTimeout(timer);
    }
    function refresh() {
        dispose();
        const ticket = generation;
        const now = Date.now();
        void store
            .read((db) =>
                db
                    .select({
                        id: aiMemories.id,
                        at: aiMemories.expiresAt,
                        revision: aiMemories.revision,
                    })
                    .from(aiMemories)
                    .where(
                        and(
                            eq(aiMemories.userId, userId),
                            eq(aiMemories.enabled, true),
                            gt(aiMemories.expiresAt, now),
                        ),
                    )
                    .orderBy(asc(aiMemories.expiresAt))
                    .limit(1)
                    .all(),
            )
            .then(
                ([row]) => {
                    if (generation !== ticket || !row?.at) return;
                    const at = row.at;
                    timer = setTimeout(
                        () => {
                            if (generation !== ticket) return;
                            if (at > Date.now()) {
                                refresh();
                                return;
                            }
                            publishAiChange(
                                userId,
                                "memory",
                                row.id,
                                row.revision,
                            );
                        },
                        Math.min(2147483647, Math.max(0, at - Date.now())),
                    );
                },
                () => {
                    if (generation === ticket)
                        timer = setTimeout(refresh, 20000);
                },
            );
    }
    refresh();
    return { refresh, dispose };
}
const channels = new Map<string, Channel>();
const encoder = new TextEncoder();
function frame(change: AiChange) {
    return encoder.encode(`data: ${JSON.stringify(change)}\n\n`);
}

export function publishAiChange(
    userId: string,
    kind: Exclude<AiChange["kind"], "reset">,
    id: string,
    revision?: number,
) {
    const channel = channels.get(userId);
    if (!channel) return;
    if (kind === "memory" || kind === "space") channel.expiry?.refresh();
    const data = frame({ sequence: ++channel.sequence, kind, id, revision });
    for (const notify of channel.listeners) notify(data);
}

export function aiEventStream(
    userId: string,
    signal: AbortSignal,
    store?: DatabaseStore,
) {
    let cleanup: () => void;
    const stream = new ReadableStream<Uint8Array>(
        {
            start(controller) {
                if (signal.aborted) {
                    controller.close();
                    return;
                }
                const channel: Channel = channels.get(userId) ?? {
                    sequence: 0,
                    listeners: new Set<(data: Uint8Array) => void>(),
                };
                channels.set(userId, channel);
                if (store && !channel.expiry)
                    channel.expiry = watchExpiry(store, userId);
                function close() {
                    cleanup();
                    controller.close();
                }
                function send(data: Uint8Array) {
                    if ((controller.desiredSize ?? 0) <= 0) {
                        close();
                        return;
                    }
                    controller.enqueue(data);
                }
                const heartbeat = setInterval(
                    () => send(encoder.encode(": keep-alive\n\n")),
                    20000,
                );
                cleanup = () => {
                    clearInterval(heartbeat);
                    signal.removeEventListener("abort", close);
                    channel.listeners.delete(send);
                    if (!channel.listeners.size) {
                        channel.expiry?.dispose();
                        channels.delete(userId);
                    }
                };
                channel.listeners.add(send);
                signal.addEventListener("abort", close, { once: true });
                send(
                    frame({
                        sequence: channel.sequence,
                        kind: "reset",
                        id: "",
                    }),
                );
            },
            cancel() {
                cleanup();
            },
        },
        { highWaterMark: 64 },
    );
    const response = sseResponse(stream);
    response.headers.set("Cache-Control", "private, no-store, no-transform");
    return response;
}
