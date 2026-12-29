import type { Context } from "hono";
import { STATUS_CODE } from "@std/http/status";
import type { ErrorStatusCode } from "@internal/hono/middleware/response.ts";
import type { AppEnv } from "../../serve/env.ts";
import { AiServiceError } from "./errors.ts";

export async function aiResponse<T>(
    c: Context<AppEnv>,
    fn: () => Promise<T>,
    fallbackStatus: ErrorStatusCode | "rethrow" = STATUS_CODE.BadRequest,
): Promise<Response> {
    try {
        const result = await fn();
        return result instanceof Response ? result : c.success(result);
    } catch (err: unknown) {
        if (err instanceof AiServiceError) {
            return c.fail(err.statusCode as ErrorStatusCode, err.message);
        }
        if (fallbackStatus === "rethrow") throw err;
        return c.fail(
            fallbackStatus,
            err instanceof Error ? err.message : String(err),
        );
    }
}
