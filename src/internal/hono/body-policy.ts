import type { MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { failResponse } from "./middleware/response.ts";
import {
    DOCUMENT_ATTACHMENT_MAX_BYTES,
    DOCUMENT_JSON_MAX_BYTES,
} from "../../shared/documents.ts";
import { AVATAR_UPLOAD_MAX_BYTES } from "../../shared/avatar.ts";
import { WEBAPP_ICON_UPLOAD_MAX_BYTES } from "../../shared/webapp-icon-limits.ts";

export type BodyType = "json" | "multipart";

export interface BodyPolicy {
    readonly maxSize: number;
    readonly limitMessage: string;
    readonly bodyType: BodyType;
}

export const JSON_DEFAULT_MAX_SIZE = 64 * 1024; // 64 KiB
export const AI_CHAT_STREAM_MAX_SIZE = 32 * 1024 * 1024; // 32 MiB
export const WEBAPP_ICON_UPLOAD_MAX_SIZE = WEBAPP_ICON_UPLOAD_MAX_BYTES +
    64 * 1024;
export const UPLOAD_LARGE_MAX_SIZE = 50 * 1024 * 1024; // 50 MiB
export const BACKUP_UPLOAD_MAX_SIZE = 500 * 1024 * 1024; // 500 MiB

export const MSG_JSON_LIMIT = "请求内容超过 64 KB 上限";
export const MSG_AI_STREAM_LIMIT = "对话内容及附件超过 32 MB 上限";
export const MSG_UPLOAD_LIMIT = "上传文件大小超过限制";

export const DEFAULT_BODY_POLICY: BodyPolicy = {
    maxSize: JSON_DEFAULT_MAX_SIZE,
    limitMessage: MSG_JSON_LIMIT,
    bodyType: "json",
};

export const AI_CHAT_STREAM_POLICY: BodyPolicy = {
    maxSize: AI_CHAT_STREAM_MAX_SIZE,
    limitMessage: MSG_AI_STREAM_LIMIT,
    bodyType: "json",
};

const IMAGE_REFERENCE_POLICY: BodyPolicy = {
    maxSize: 8 * 1024 * 1024 + JSON_DEFAULT_MAX_SIZE,
    limitMessage: "参考图片超过 8 MB 上限",
    bodyType: "multipart",
};

export const WEBAPP_ICON_UPLOAD_POLICY: BodyPolicy = {
    maxSize: WEBAPP_ICON_UPLOAD_MAX_SIZE,
    limitMessage: MSG_UPLOAD_LIMIT,
    bodyType: "multipart",
};

export const LARGE_UPLOAD_POLICY: BodyPolicy = {
    maxSize: UPLOAD_LARGE_MAX_SIZE,
    limitMessage: MSG_UPLOAD_LIMIT,
    bodyType: "multipart",
};

export const BACKUP_UPLOAD_POLICY: BodyPolicy = {
    maxSize: BACKUP_UPLOAD_MAX_SIZE + JSON_DEFAULT_MAX_SIZE,
    limitMessage: "备份文件超过 500 MB 上限",
    bodyType: "multipart",
};

const DOCUMENT_IMPORT_POLICY: BodyPolicy = {
    ...BACKUP_UPLOAD_POLICY,
    limitMessage: "迁入文件超过 500 MB 上限",
};

export const DOCUMENT_JSON_POLICY: BodyPolicy = {
    maxSize: DOCUMENT_JSON_MAX_BYTES,
    limitMessage: "文档内容超过 8 MB 上限",
    bodyType: "json",
};
export const DOCUMENT_ASSET_UPLOAD_POLICY: BodyPolicy = {
    maxSize: DOCUMENT_ATTACHMENT_MAX_BYTES + JSON_DEFAULT_MAX_SIZE,
    limitMessage: "上传文件超过 25 MB 上限",
    bodyType: "multipart",
};
export const AVATAR_UPLOAD_POLICY: BodyPolicy = {
    maxSize: AVATAR_UPLOAD_MAX_BYTES + JSON_DEFAULT_MAX_SIZE,
    limitMessage: "头像图片超过 10 MB 上限",
    bodyType: "multipart",
};
export const BOOKMARKS_IMPORT_POLICY: BodyPolicy = {
    maxSize: 5 * 1024 * 1024 + JSON_DEFAULT_MAX_SIZE,
    limitMessage: "书签文件大小不能超过 5 MB",
    bodyType: "multipart",
};

/**
 * Resolve the body policy for a given HTTP request.
 */
export function resolveBodyPolicy(method: string, path: string): BodyPolicy {
    const normalizedMethod = method.toUpperCase();
    const cleanPath = path.length > 1 && path.endsWith("/")
        ? path.slice(0, -1)
        : path;

    if (
        (normalizedMethod === "POST" && cleanPath === "/api/documents") ||
        (normalizedMethod === "POST" &&
            /^\/api\/documents\/[^/]+\/copy-assets$/.test(cleanPath)) ||
        (normalizedMethod === "PATCH" &&
            /^\/api\/documents\/[^/]+$/.test(cleanPath))
    ) return DOCUMENT_JSON_POLICY;
    if (
        normalizedMethod === "POST" &&
        /^\/api\/documents\/[^/]+\/assets$/.test(cleanPath)
    ) {
        return DOCUMENT_ASSET_UPLOAD_POLICY;
    }
    if (normalizedMethod === "POST") {
        if (cleanPath === "/api/portability/documents/preview") {
            return DOCUMENT_IMPORT_POLICY;
        }
        if (cleanPath === "/api/ai/images/references") return IMAGE_REFERENCE_POLICY;
        if (/^\/api\/ai\/spaces\/[^/]+\/sources\/upload$/.test(cleanPath)) return LARGE_UPLOAD_POLICY;
        if (/^\/api\/ai\/spaces\/[^/]+\/sources$/.test(cleanPath) || cleanPath === "/api/ai/artifacts") return DOCUMENT_JSON_POLICY;
        if (cleanPath === "/api/ai/chat/stream" || cleanPath === "/api/ai/tasks" || cleanPath === "/api/ai/context/preview") {
            return AI_CHAT_STREAM_POLICY;
        }
        if (cleanPath === "/api/webapp-icons/upload") {
            return WEBAPP_ICON_UPLOAD_POLICY;
        }
        if (cleanPath === "/api/account/avatar") {
            return AVATAR_UPLOAD_POLICY;
        }
        if (
            cleanPath === "/api/portability/bookmarks/preview" ||
            cleanPath === "/api/portability/bookmarks/import"
        ) {
            return BOOKMARKS_IMPORT_POLICY;
        }
        if (cleanPath === "/api/wallpaper") {
            return LARGE_UPLOAD_POLICY;
        }
        if (cleanPath.startsWith("/api/admin/backup/")) {
            return BACKUP_UPLOAD_POLICY;
        }
    }

    return DEFAULT_BODY_POLICY;
}

/**
 * Creates the Hono bodyLimit middleware configured according to body policies.
 * Body limit is the single byte enforcement mechanism in the pipeline.
 */
export function createBodyLimitMiddleware(): MiddlewareHandler {
    return async function bodyLimitMiddleware(c, next) {
        const policy = resolveBodyPolicy(c.req.method, c.req.path);
        return await bodyLimit({
            maxSize: policy.maxSize,
            onError: (c) => {
                if (typeof c.fail === "function") {
                    return c.fail(413, policy.limitMessage);
                }
                return failResponse(c, 413, policy.limitMessage);
            },
        })(c, next);
    };
}
