import { askAiConfirmation, cancelAiConfirmation, type Pending } from "./ai-confirmation.ts";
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
        cancelAiConfirmation();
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
    verifyAiPermission?: () => Promise<boolean>;
    presentAiConfirmation?: (value: Pending | null) => void;
};
let account: { id: string | null; confirmation?: Promise<boolean> } | undefined;

export function bindApiAccount(id: string | null) {
    cancelAiConfirmation();
    account = {
        id,
        confirmation: sessionConfirmGate.isHeld() ? sessionConfirmGate.wait() : undefined,
    };
}

type Transport = (path: string, init: RequestInit) => Promise<Response>;

async function send(path: string, init: ApiInit, transport: Transport) {
    const method = (init.method ?? "GET").toUpperCase();
    const paid = method === "POST" && (
        path === "/api/ai/chat/stream" || path === "/api/ai/tasks" ||
        path === "/api/ai/capability-checks" || path === "/api/ai/logo-candidates" ||
        path === "/api/ai/images/references" ||
        /^\/api\/ai\/research\/[^/]+\/control$/.test(path)
    );
    let epoch = account;
    const documentRequest =
        path.startsWith("/api/document") ||
        path.startsWith("/api/portability/documents") ||
        path.startsWith("/api/ai/artifacts");
    const {
        expectedUserId = documentRequest || paid ? epoch?.id : undefined,
        verifyAiPermission,
        presentAiConfirmation,
        onStalePasswordRevocation,
        ...options
    } = init;
    const checkOwner = () => {
        if (
            (paid && epoch !== account) ||
            (expectedUserId !== undefined &&
                (!expectedUserId || epoch !== account || (epoch && epoch.id !== expectedUserId)))
        ) {
            throw new ApiError(401, "账户已变更，请重新登录");
        }
    };
    checkOwner();
    if (
        sessionConfirmGate.isHeld() &&
        method !== "GET" && method !== "HEAD" &&
        path.startsWith("/api/") && !path.startsWith("/api/auth/")
    ) {
        // Reconnecting must not release a deferred AI submission.
        if (paid)
            throw new ApiError(401, "请等待登录确认后重新发送。");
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
    const request: RequestInit = { ...options, headers, credentials: "same-origin" };
    if (paid) request.redirect = "error";
    let response = await transport(path, request);
    if (paid && response.status === 428 && typeof options.body === "string") {
        const challenge = await response.json();
        const ensureCurrent = () => {
            checkOwner();
            options.signal?.throwIfAborted();
            if (!expectedUserId || sessionConfirmGate.isHeld())
                throw new ApiError(401, "请重新登录后再发送。");
        };
        ensureCurrent();
        const body = JSON.parse(options.body);
        if (presentAiConfirmation && (path !== "/api/ai/tasks" ||
            !["image-generation", "image-editing"].includes(body?.kind) ||
            challenge?.data?.eachTime !== true || challenge.data.images !== body.payload?.count))
            throw new ApiError(409, "图片调用条件已变化，请重新核对。");
        const token = await askAiConfirmation(challenge, body?.requestKey, options.signal, presentAiConfirmation);
        ensureCurrent();
        if (!token) throw new ApiError(428, "已取消本次 AI 调用，未发送给服务商。");
        if (verifyAiPermission && !(await verifyAiPermission()))
            throw new ApiError(403, "发送条件已变化，请重新核对。");
        ensureCurrent();
        const confirmed = new Headers(headers);
        confirmed.set("X-AI-Confirmation", token);
        response = await transport(path, { ...request, headers: confirmed });
    }
    if (paid) checkOwner();
    const handleExpiry = () => {
        if (response.status === 401 && epoch === account) {
            sessionConfirmGate.resolve(false);
            globalThis.dispatchEvent(new Event("searcher:auth-expired"));
        }
    };
    return { response, epoch, method, expectedUserId, onStalePasswordRevocation, checkOwner, handleExpiry };
}

export async function chatStream(init: ApiInit, transport: Transport = fetch) {
    const { response, handleExpiry } = await send("/api/ai/chat/stream", init, transport);
    handleExpiry();
    return response;
}

export async function api<T>(path: string, init: ApiInit = {}): Promise<T> {
    const { response, epoch, method, expectedUserId, onStalePasswordRevocation, checkOwner, handleExpiry } =
        await send(path, init, fetch);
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
    handleExpiry();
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
