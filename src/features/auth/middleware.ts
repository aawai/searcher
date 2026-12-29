import type { Context, MiddlewareHandler } from "hono";
import { failResponse } from "@internal/hono/middleware/response.ts";
import type { UserDto } from "@shared/contracts.ts";
import type { AppEnv } from "../../serve/env.ts";
import { AuthService } from "./service.ts";

export function parseCookie(
    cookieHeader: string | undefined,
    name: string,
): string | undefined {
    if (!cookieHeader) return undefined;
    for (const cookie of cookieHeader.split(";")) {
        const trimmed = cookie.trim();
        const eqIdx = trimmed.indexOf("=");
        if (eqIdx === -1) continue;
        if (trimmed.slice(0, eqIdx) === name) {
            return trimmed.slice(eqIdx + 1);
        }
    }
    return undefined;
}

export async function resolveOptionalSessionUser(
    c: Context<AppEnv>,
    authService: AuthService,
): Promise<UserDto | null> {
    const cookieName = authService.getSessionCookieName(
        c.req.header("origin"),
        c.req.header("host"),
    );
    const token = parseCookie(c.req.header("cookie"), cookieName);
    if (!token) return null;
    return await authService.authenticateSessionToken(token, {
        updateActivity: false,
    });
}

export function withAdmin(
    c: Context<AppEnv>,
    fn: () => Response | Promise<Response>,
): Response | Promise<Response> {
    if (c.get("user").role !== "admin") {
        return failResponse(c, 403, "权限不足，仅管理员可访问");
    }
    return fn();
}

export function createSessionMiddleware(
    authService: AuthService,
): MiddlewareHandler<AppEnv> {
    return async function sessionMiddleware(c: Context<AppEnv>, next) {
        const requestOrigin = c.req.header("origin");
        const requestHost = c.req.header("host");
        const cookieName = authService.getSessionCookieName(
            requestOrigin,
            requestHost,
        );
        const token = parseCookie(c.req.header("cookie"), cookieName);
        const session = token ? await authService.authenticateRequest(token) : null;

        if (!token || !session) {
            c.header(
                "Set-Cookie",
                authService.buildClearSessionCookieHeader(
                    requestOrigin,
                    requestHost,
                ),
            );
            return failResponse(c, 401, "未登录或登录已失效");
        }

        const { user } = session;
        // The cookie alone authenticates the owner. A tab's expected account
        // can veto a request, never select a different owner or clear its cookie.
        const expected = c.req.header("X-Expected-User-Id");
        const browserDocumentRequest =
            c.req.header("sec-fetch-site") !== undefined &&
            (c.req.path === "/api/documents/inbox/ensure" ||
                c.req.path === "/api/documents/tasks/quick-add" ||
                c.req.path.startsWith("/api/ai/artifacts") ||
                /^\/api\/(?:documents(?:\/[^/]+)?|document-operations\/.+|portability\/documents(?:\/.*)?)$/.test(
                    c.req.path,
                )) &&
            c.req.path !== "/api/documents/events";
        if (
            (expected !== undefined || browserDocumentRequest) &&
            expected !== user.id
        ) {
            return failResponse(c, 401, "账户已变更，请重新登录");
        }

        c.set("user", user);
        c.set("sessionToken", token);
        await session.run(next);
        const response = c.res;
        if (
            c.req.path.startsWith("/api/ai/") &&
            response.headers.get("content-type")?.startsWith("text/event-stream") &&
            response.body
        ) {
            const body = await authService.sessionStream(
                user.id, token, c.req.raw.signal, response.body,
            );
            c.res = new Response(body, response);
        }
    };
}
