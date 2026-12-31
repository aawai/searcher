import type { UserDto } from "@shared/contracts.ts";
import type { DatabaseStore } from "../../db/database.ts";
import type { users } from "../../db/schema.ts";
import {
    createTestStore,
    insertTestUser,
    jsonResponse,
} from "../../testing/helpers.ts";
import { AiService } from "./service.ts";
import type { AiProviderDto, CreateProviderInput } from "./types.ts";

export const TEST_KEY = "12345678901234567890123456789012";
export const PNG_1X1_BASE64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
export const PNG_1X1_DATA_URL = `data:image/png;base64,${PNG_1X1_BASE64}`;
export const PNG_1X1_BYTES = Uint8Array.fromBase64(PNG_1X1_BASE64);

export const TEST_USER: UserDto = {
    id: "user-1",
    username: "testuser",
    displayName: "Test User",
    role: "user",
};
export const SECOND_USER: UserDto = {
    id: "user-2",
    username: "testuser2",
    displayName: "Test User 2",
    role: "user",
};
export const ADMIN_USER: UserDto = {
    id: "admin-1",
    username: "adminuser",
    displayName: "Admin User",
    role: "admin",
};

const DEFAULT_USERS: Array<Partial<typeof users.$inferInsert>> = [
    TEST_USER,
    SECOND_USER,
    ADMIN_USER,
].map((u) => ({
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    role: u.role,
    createdAt: 1000,
    updatedAt: 1000,
}));

export async function createAiTestStore(
    seedUsers: Array<Partial<typeof users.$inferInsert>> = DEFAULT_USERS,
): Promise<DatabaseStore> {
    const store = await createTestStore();
    for (const user of seedUsers) await insertTestUser(store, user);
    return store;
}

export async function withAiTestStore<T>(
    fn: (store: DatabaseStore) => Promise<T>,
    seedUsers?: Array<Partial<typeof users.$inferInsert>>,
): Promise<T> {
    const store = await createAiTestStore(seedUsers);
    try {
        return await fn(store);
    } finally {
        await store.close();
    }
}

export function parseUrl(input: RequestInfo | URL): string {
    return typeof input === "string"
        ? input
        : input instanceof URL
        ? input.toString()
        : input.url;
}

export const SSE_DONE = "data: [DONE]\n\n";

export function sseChunk(
    delta: Record<string, unknown>,
    extra?: Record<string, unknown>,
): string {
    return `data: ${
        JSON.stringify({
            id: "chatcmpl-test",
            object: "chat.completion.chunk",
            created: 1700000000,
            choices: [{ index: 0, delta, finish_reason: null }],
            ...extra,
        })
    }\n\n`;
}

export const sseContent = (content: string) => sseChunk({ content });

export const sseUsage = (prompt: number, completion: number) =>
    `data: ${
        JSON.stringify({
            choices: [],
            usage: { prompt_tokens: prompt, completion_tokens: completion },
        })
    }\n\n`;

export function sseResponse(chunks: string[], signal?: AbortSignal): Response {
    const encoder = new TextEncoder();
    let index = 0;
    let onAbort: (() => void) | undefined;
    const abortErr = () => new DOMException("Aborted", "AbortError");
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            if (!signal) return;
            onAbort = () => {
                try {
                    controller.error(abortErr());
                } catch { /* closed */ }
            };
            if (signal.aborted) onAbort();
            else signal.addEventListener("abort", onAbort, { once: true });
        },
        pull(controller) {
            if (signal?.aborted) {
                try {
                    controller.error(abortErr());
                } catch { /* closed */ }
                return;
            }
            if (index < chunks.length) {
                controller.enqueue(encoder.encode(chunks[index++]));
            } else {
                controller.close();
            }
        },
        cancel() {
            if (onAbort && signal) signal.removeEventListener("abort", onAbort);
        },
    });
    return new Response(stream, {
        status: 200,
        headers: {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
        },
    });
}

export const openaiImageResponse = (count = 1, b64 = PNG_1X1_BASE64) =>
    Response.json({
        data: Array.from({ length: count }, () => ({ b64_json: b64 })),
    });

export const geminiImageResponse = (b64 = PNG_1X1_BASE64) =>
    Response.json({
        candidates: [{
            content: {
                parts: [{ inlineData: { mimeType: "image/png", data: b64 } }],
            },
        }],
    });

export type MockModelSpec = string | ({ id: string } & Record<string, unknown>);

export interface OpenAIMockOptions {
    models?: MockModelSpec[];
    chatChunks?: string[];
    chatText?: string;
    usage?: { prompt: number; completion: number };
    onChat?: (ctx: {
        url: string;
        body: Record<string, unknown>;
        signal?: AbortSignal;
        callIndex: number;
    }) => Response | Promise<Response>;
    onRequest?: (
        url: string,
        init?: RequestInit,
    ) => Response | Promise<Response> | null;
}

export function createOpenAIMockFetch(
    opts: OpenAIMockOptions = {},
): typeof fetch {
    let chatCallIndex = 0;
    return async (input, init) => {
        const url = parseUrl(input);
        const custom = opts.onRequest ? await opts.onRequest(url, init) : null;
        if (custom) return custom;
        if (url.endsWith("/models") && opts.models) {
            return jsonResponse({
                object: "list",
                data: opts.models.map((m) =>
                    typeof m === "string" ? { id: m, object: "model", supports_text: true, supports_streaming: true } : m
                ),
            });
        }
        if (url.endsWith("/chat/completions")) {
            chatCallIndex++;
            const signal = init?.signal ??
                (input instanceof Request ? input.signal : undefined);
            if (opts.onChat) {
                const body = typeof init?.body === "string"
                    ? (JSON.parse(init.body) as Record<string, unknown>)
                    : {};
                return await opts.onChat({
                    url,
                    body,
                    signal,
                    callIndex: chatCallIndex,
                });
            }
            if (opts.chatChunks) return sseResponse(opts.chatChunks, signal);
            if (opts.chatText !== undefined) {
                const chunks = [sseContent(opts.chatText)];
                if (opts.usage) {
                    chunks.push(
                        sseUsage(opts.usage.prompt, opts.usage.completion),
                    );
                }
                chunks.push(SSE_DONE);
                return sseResponse(chunks, signal);
            }
        }
        return new Response("Not Found", { status: 404 });
    };
}

/** Controlled upstream tests only. Approval follows a real server challenge for this exact request. */
export async function confirmTestCharge(send: (headers: Record<string, string>) => Promise<Response> | Response) {
    const response = await send({});
    if (response.status !== 428) return response;
    const { data } = await response.json();
    if (data?.kind !== "ai-cost-confirmation" || !data.token || !data.requestKey)
        throw new Error("缺少本次调用的费用确认信息");
    return send({ "X-AI-Confirmation": data.token });
}

export async function createTestProvider(
    service: AiService,
    userId = TEST_USER.id,
    overrides: Partial<CreateProviderInput> & { isAdmin?: boolean; visibleToUsers?: boolean } = {},
): Promise<AiProviderDto> {
    const { isAdmin, visibleToUsers, ...input } = overrides;
    const scope = input.scope ?? "user";
    const provider = await service.createProvider(
        userId,
        {
            name: input.name ?? "Test Provider",
            baseUrl: input.baseUrl ?? "https://api.example.com/v1",
            apiKey: input.authMode === "none" ? input.apiKey : input.apiKey ?? "sk-test-key-12345",
            scope,
            discoveryMode: input.discoveryMode,
            protocol: input.protocol,
            authMode: input.authMode,
        },
        isAdmin ?? scope === "system",
    );
    if (scope === "system" && visibleToUsers !== false) {
        const models = await service.listModels(userId, provider.id, true);
        for (const model of models) {
            if (!model.visibleToUsers) {
                await service.updateModel(userId, model.id, { visibleToUsers: true }, true);
            }
        }
    }
    return provider;
}

export function withAiService<T>(
    opts: {
        mock?: OpenAIMockOptions;
        fetchFn?: typeof fetch;
        now?: () => number;
        userId?: string;
        seedUsers?: Array<Partial<typeof users.$inferInsert>>;
        withProvider?: boolean;
    },
    fn: (ctx: {
        store: DatabaseStore;
        service: AiService;
        providerId: string;
    }) => Promise<T>,
): Promise<T> {
    return withAiTestStore(async (store) => {
        const service = new AiService({
            store,
            encryptionKey: TEST_KEY,
            now: opts.now,
            fetchFn: opts.fetchFn ??
                (opts.mock ? createOpenAIMockFetch(opts.mock) : undefined),
        });
        const providerId = opts.withProvider === false
            ? ""
            : (await createTestProvider(service, opts.userId ?? TEST_USER.id))
                .id;
        return await fn({ store, service, providerId });
    }, opts.seedUsers);
}

export interface ChatStreamMeta {
    conversationId: string;
    messageId: string;
    userMessageId: string;
    assistantMessageId: string;
    providerId: string;
    modelId: string;
    temporaryLease?: { id: string; expiresAt: number };
}

export async function collectChatStream(
    stream: AsyncIterable<{ event: string; data: unknown }>,
) {
    const events: Array<{ event: string; data: unknown }> = [];
    let tokens = "";
    let meta: ChatStreamMeta | null = null;
    let done: Record<string, unknown> | null = null;
    let error: unknown = null;
    for await (const ev of stream) {
        events.push(ev);
        if (ev.event === "meta") meta = ev.data as ChatStreamMeta;
        else if (ev.event === "token") tokens += ev.data as string;
        else if (ev.event === "done") done = ev.data as Record<string, unknown>;
        else if (ev.event === "error") error = ev.data;
    }
    return { events, tokens, meta, done, error };
}

export function withDeadline<T>(
    promise: Promise<T>,
    label: string,
    ms = 1500,
): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(label)), ms);
    });
    return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}
