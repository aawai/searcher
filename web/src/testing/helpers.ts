import { Window } from "happy-dom";
import type { DocumentDto } from "@shared/documents.ts";
import { setupUiSdkDom, type UiSdkDomEnv } from "../components/ui/test-dom.ts";

export { setupUiSdkDom, type UiSdkDomEnv };

export function flush(ms = 0): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function flushMicrotasks(turns = 4): Promise<void> {
    for (let i = 0; i < turns; i++) {
        await Promise.resolve();
    }
}

export async function withDom<T>(
    fn: (env: UiSdkDomEnv) => Promise<T> | T,
    options?: { url?: string },
): Promise<T> {
    const env = setupUiSdkDom(options);
    try {
        return await fn(env);
    } finally {
        env.restore();
    }
}

export interface HappyDomRootEnv {
    win: Window;
    document: Document;
    root: HTMLElement;
    cleanup: () => Promise<void>;
}

export function createHappyDomRoot(
    options: string | { url?: string; raf?: boolean } =
        "https://localhost:3000",
): HappyDomRootEnv {
    const url = typeof options === "string"
        ? options
        : (options.url ?? "https://localhost:3000");
    const includeRaf = typeof options !== "string" && Boolean(options.raf);
    const win = new Window({ url });
    const entries: Array<[string, unknown]> = [
        ["window", win],
        ["document", win.document],
        ["navigator", win.navigator],
        ...(includeRaf
            ? [
                [
                    "requestAnimationFrame",
                    win.requestAnimationFrame.bind(win),
                ] as [string, unknown],
                [
                    "cancelAnimationFrame",
                    win.cancelAnimationFrame.bind(win),
                ] as [string, unknown],
            ]
            : []),
    ];
    const originals = new Map<string, PropertyDescriptor | undefined>();
    const globalRecord = globalThis as unknown as Record<string, unknown>;

    for (const [key, value] of entries) {
        originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, {
            value,
            configurable: true,
            writable: true,
        });
    }

    const root = win.document.createElement("div");
    win.document.body.appendChild(root);

    return {
        win,
        document: win.document as unknown as Document,
        root: root as unknown as HTMLElement,
        cleanup: async () => {
            try {
                await win.close();
            } finally {
                for (const [key, desc] of originals) {
                    if (desc) {
                        Object.defineProperty(globalThis, key, desc);
                    } else {
                        delete globalRecord[key];
                    }
                }
            }
        },
    };
}

export async function withHappyDomRoot<T>(
    fn: (env: HappyDomRootEnv) => Promise<T> | T,
    options: string | { url?: string; raf?: boolean } =
        "https://localhost:3000",
): Promise<T> {
    const env = createHappyDomRoot(options);
    try {
        return await fn(env);
    } finally {
        await env.cleanup();
    }
}

export function keyDown(
    target: EventTarget,
    key: string,
    init: KeyboardEventInit = {},
): KeyboardEvent {
    const event = new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...init,
    });
    target.dispatchEvent(event);
    return event;
}

export function jsonResponse(data: unknown, status = 200): Response {
    return new Response(JSON.stringify(data), {
        status,
        headers: { "content-type": "application/json" },
    });
}

export function okEnvelopeResponse<T>(data: T, status = 200): Response {
    return jsonResponse({ status: true, data }, status);
}

export function errorEnvelopeResponse(
    error: string,
    status = 400,
    code?: string,
): Response {
    return jsonResponse(
        code ? { status: false, error, code } : { status: false, error },
        status,
    );
}

export function sseResponse(
    events: ReadonlyArray<{ event: string; data: unknown }>,
): Response {
    const body = events
        .map((e) => `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`)
        .join("");
    return new Response(body, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
    });
}

export function requestPath(input: RequestInfo | URL): string {
    return typeof input === "string" ? input : "url" in input ? input.url : input.href;
}

export async function withMockFetch<T>(
    handler: typeof globalThis.fetch,
    fn: () => Promise<T> | T,
): Promise<T> {
    const original = globalThis.fetch;
    globalThis.fetch = handler;
    try {
        return await fn();
    } finally {
        globalThis.fetch = original;
    }
}

export interface FakeTimers {
    install(): void;
    tick(ms: number): Promise<void>;
    restore(): void;
    pendingCount(): number;
}

export function createFakeTimers(): FakeTimers {
    const originalSetTimeout = globalThis.setTimeout;
    const originalClearTimeout = globalThis.clearTimeout;
    let now = 0;
    let nextId = 1;
    const timers = new Map<number, { due: number; fn: () => void }>();

    return {
        install(): void {
            globalThis.setTimeout = ((
                fn: (...args: unknown[]) => void,
                delay = 0,
            ) => {
                const id = nextId++;
                timers.set(id, { due: now + delay, fn: () => fn() });
                return id as unknown as ReturnType<typeof setTimeout>;
            }) as typeof globalThis.setTimeout;

            globalThis.clearTimeout = ((
                id?: number | ReturnType<typeof setTimeout>,
            ) => {
                if (typeof id === "number") {
                    timers.delete(id);
                }
            }) as typeof globalThis.clearTimeout;
        },
        async tick(ms: number): Promise<void> {
            now += ms;
            const toRun: (() => void)[] = [];
            for (const [id, timer] of timers.entries()) {
                if (timer.due <= now) {
                    toRun.push(timer.fn);
                    timers.delete(id);
                }
            }
            for (const fn of toRun) {
                fn();
                await Promise.resolve();
            }
        },
        restore(): void {
            globalThis.setTimeout = originalSetTimeout;
            globalThis.clearTimeout = originalClearTimeout;
        },
        pendingCount(): number {
            return timers.size;
        },
    };
}

export async function withFakeTimers<T>(
    fn: (timers: FakeTimers) => Promise<T> | T,
): Promise<T> {
    const timers = createFakeTimers();
    timers.install();
    try {
        return await fn(timers);
    } finally {
        timers.restore();
    }
}

export function makeDocumentDto(
    overrides: Partial<DocumentDto> = {},
): DocumentDto {
    return {
        id: "doc-1",
        title: "Initial Title",
        displayTitle: "Initial Title",
        snippet: "Initial snippet",
        kind: "doc",
        openTaskCount: 0,
        totalTaskCount: 0,
        primaryCommand: null,
        primaryCommandLang: null,
        notebookId: null,
        isFavorite: false,
        isHomeFixed: false,
        positionRevision: 1,
        homeSortOrder: 0,
        createdAt: 1000,
        updatedAt: 1000,
        body: "Initial body content",
        version: 1,
        ...overrides,
    };
}
