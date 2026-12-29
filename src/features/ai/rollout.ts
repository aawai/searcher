import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../../serve/env.ts";
import {
    aiFeatures,
    aiStage,
    permitted,
    type AiFeature,
    type AiStage,
} from "@shared/ai/rollout.ts";
import { AiServiceError } from "./errors.ts";

const readOnly = aiStage("read");
const all = aiStage("send");
const paused = "此能力暂未开放，已有内容仍可查看。";

/** Only grants are returned, never the allowlist. Invalid deployment settings fail closed. */
export function rollout(userId: string) {
    const users = process.env.AI_ROLLOUT_USERS;
    if (
        users !== undefined &&
        !users.split(",").some((id) => id.trim() === userId)
    )
        return readOnly;
    const configured = process.env.AI_ROLLOUT;
    if (configured === undefined)
        return process.env.NODE_ENV === "test" ||
            process.env.NODE_ENV === "development"
            ? all
            : readOnly;
    let stages = aiStage("read");
    for (const token of configured.split(",")) {
        const [feature, stage, ...rest] = token.trim().split("=");
        if (
            rest.length ||
            !(stage === "read" || stage === "write" || stage === "send")
        )
            return readOnly;
        if (feature === "*") stages = aiStage(stage);
        else if (aiFeatures.includes(feature as AiFeature))
            stages[feature as AiFeature] = stage;
        else return readOnly;
    }
    return stages;
}
export function requireStage(
    userId: string,
    feature: AiFeature,
    stage: AiStage,
) {
    if (!permitted(rollout(userId), feature, stage))
        throw new AiServiceError(paused, 403);
}

/** A reconnection may read a receipt after rollback. Only new work, claims and dispatches need this gate. */
export function guardTaskStage(
    userId: string,
    kind: string,
    payload: unknown,
    interactiveChat = false,
) {
    const request = payload as {
        spaceId?: string;
        sources?: unknown[];
        sourceId?: string | null;
    };
    switch (kind) {
        case "chat":
            if (!interactiveChat) requireStage(userId, "chat", "send");
            return;
        case "image-generation":
        case "image-editing":
            requireStage(userId, "images", "send");
            if (request.sourceId?.startsWith("source:"))
                requireStage(userId, "knowledge", "send");
            break;
        case "source-index":
            requireStage(userId, "knowledge", "write");
            requireStage(userId, "spaces", "write");
            return;
        case "capability.probe":
            requireStage(userId, "models", "send");
            return;
        case "research":
        case "comparison":
            requireStage(userId, kind, "send");
            if (request.sources?.length)
                requireStage(userId, "knowledge", "send");
            break;
        default:
            return;
    }
    if (request.spaceId) requireStage(userId, "spaces", "send");
}

/** Owner checks remain in each service. Reads, exports, stopping, reconciliation and safe removals stay available. */
export const aiWriteGate: MiddlewareHandler<AppEnv> = async (c, next) => {
    const { path, method } = c.req;
    if (
        !path.startsWith("/api/ai/") ||
        !["POST", "PUT", "PATCH"].includes(method)
    )
        return next();
    const route = path.slice(8);
    const policy = rollout(c.get("user").id);
    const write = (f: AiFeature) => permitted(policy, f, "write");
    let allowed = true;
    if (
        route === "spaces" ||
        route.startsWith("spaces/") ||
        route === "memories" ||
        route.startsWith("memories/")
    ) {
        if (route.endsWith("/sources/impact")) return next();
        allowed =
            write("spaces") &&
            (!/^[^/]+\/[^/]+\/sources(?:\/|$)/.test(route) ||
                write("knowledge"));
    } else if (route === "model-defaults") allowed = write("models");
    else if (route === "artifacts" || route === "artifacts/mark")
        allowed = write("artifacts");
    else if (route.startsWith("research/") && route.endsWith("/save"))
        allowed = write("research") && write("artifacts");
    else if (route === "images/references")
        allowed = permitted(policy, "images", "send");
    else if (route.startsWith("images/") && route.endsWith("/source"))
        allowed = write("images") && write("knowledge") && write("spaces");
    else if (
        route.startsWith("conversations/") &&
        (route.endsWith("/context") || route.includes("/messages/"))
    )
        allowed = write("chat");
    if (!allowed) return c.fail(403, paused);
    return next();
};
