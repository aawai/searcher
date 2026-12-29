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
type ApiInit = RequestInit & {
    expectedUserId?: string;
    onStalePasswordRevocation?: () => void;
};
let account: { id: string | null; confirmation?: Promise<boolean> } | undefined;

export function bindApiAccount(id: string | null) {
    account = {
        id,
        confirmation: sessionConfirmGate.isHeld() ? sessionConfirmGate.wait() : undefined,
    };
}

export async function api<T>(path: string, init: ApiInit = {}): Promise<T> {
    let epoch = account;
    const documentRequest =
        path.startsWith("/api/document") ||
        path.startsWith("/api/portability/documents") ||
        path.startsWith("/api/ai/artifacts");
    const {
        expectedUserId = documentRequest ? epoch?.id : undefined,
        onStalePasswordRevocation,
        ...options
    } = init;
    const checkOwner = () => {
        if (
            expectedUserId !== undefined &&
            (!expectedUserId ||
                epoch !== account ||
                (epoch && epoch.id !== expectedUserId))
        ) {
            throw new ApiError(401, "账户已变更，请重新登录");
        }
    };
    checkOwner();
    const method = (init.method ?? "GET").toUpperCase();
    if (
        sessionConfirmGate.isHeld() &&
        method !== "GET" && method !== "HEAD" &&
        path.startsWith("/api/") && !path.startsWith("/api/auth/")
    ) {
        const confirmation = sessionConfirmGate.wait();
        if (!(await confirmation)) {
            throw new ApiError(401, "未登录");
        }
        init.signal?.throwIfAborted();
        // Only a request that never left this queue can adopt the login
        // confirming it. In-flight reads and subsequent logins stay fenced.
        if (account?.confirmation === confirmation && epoch?.id === account.id)
            epoch = account;
        checkOwner();
    }
    const headers = new Headers(init.headers);
    if (expectedUserId) headers.set("X-Expected-User-Id", expectedUserId);
    if (typeof init.body === "string" && !headers.has("Content-Type")) {
        headers.set("Content-Type", "application/json");
    }
    const response = await fetch(path, {
        ...options,
        headers,
        credentials: "same-origin",
    });
    const result: Envelope<T> | undefined =
        response.headers.get("content-type")?.includes("application/json")
            ? await response.json()
            : undefined;
    // Only a successful sign-out receipt can finish cleanup for a departed
    // generation. The caller holds its original draft lease, not the new one.
    const logoutReceipt = path === "/api/auth/logout" && method === "POST" &&
        expectedUserId && response.ok && result?.status;
    // A password change revokes the session server-side. Settle its old AI
    // lease without passing a stale response to the password form.
    if (epoch !== account && expectedUserId && path === "/api/account/password" &&
        method === "PUT" && response.ok && result?.status) {
        onStalePasswordRevocation?.();
    }
    if (!logoutReceipt) checkOwner();
    if (response.status === 401 && epoch === account) {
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
