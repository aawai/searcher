import type { Envelope } from "@shared/contracts.ts";
export class ApiError extends Error {
    constructor(
        readonly code: number,
        message: string,
        readonly data?: unknown,
    ) {
        super(message);
    }
}
export class SessionConfirmGate {
    #p: Promise<boolean> | null = null;
    #r: ((ok: boolean) => void) | null = null;
    hold(): void {
        this.#p ??= new Promise<boolean>((resolve) => {
            this.#r = resolve;
        });
    }
    resolve(ok: boolean): void {
        const resolve = this.#r;
        this.#p = this.#r = null;
        resolve?.(ok);
    }
    isHeld(): boolean {
        return this.#p !== null;
    }
    wait(): Promise<boolean> {
        return this.#p ?? Promise.resolve(true);
    }
}
export const sessionConfirmGate = new SessionConfirmGate();
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
    const method = (init.method ?? "GET").toUpperCase();
    if (
        sessionConfirmGate.isHeld() &&
        method !== "GET" && method !== "HEAD" &&
        path.startsWith("/api/") && !path.startsWith("/api/auth/")
    ) {
        if (!(await sessionConfirmGate.wait())) {
            throw new ApiError(401, "未登录");
        }
        init.signal?.throwIfAborted();
    }
    const headers = new Headers(init.headers);
    if (typeof init.body === "string" && !headers.has("Content-Type")) {
        headers.set("Content-Type", "application/json");
    }
    const response = await fetch(path, {
        ...init,
        headers,
        credentials: "same-origin",
    });
    const result: Envelope<T> | undefined =
        response.headers.get("content-type")?.includes("application/json")
            ? await response.json()
            : undefined;
    if (response.status === 401) {
        sessionConfirmGate.resolve(false);
        globalThis.dispatchEvent(new Event("searcher:auth-expired"));
    }
    if (!response.ok || !result?.status) {
        throw new ApiError(
            response.status,
            result?.message ?? "请求失败",
            result?.data,
        );
    }
    return result.data as T;
}
export function json(method: string, body: unknown): RequestInit {
    return { method, body: JSON.stringify(body) };
}
