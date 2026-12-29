import type { Routes } from "@internal/hono/routes.ts";
import { failResponse } from "@internal/hono/middleware/response.ts";
import { BACKUP_UPLOAD_MAX_SIZE } from "../../internal/hono/body-policy.ts";
import { jsonFields, param, validator } from "@internal/validator/hono.ts";
import * as v from "valibot";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import {
    DocumentNotFoundError,
    DocumentPositionConflictError,
} from "../documents/errors.ts";
import { ImportError, readPackage, requireImport } from "./archive.ts";
import { ImportSession } from "./document-import.ts";
import { digest } from "./package.ts";

const batch = v.pipe(v.string(), v.uuid("批次标识无效"));
const optionsSchema = v.object({
    batchId: batch,
    requestId: v.optional(batch),
    previousPreviewId: v.optional(batch),
    notebookId: v.optional(v.nullable(v.string())),
    plain: v.optional(v.boolean()),
    choices: v.optional(
        v.array(
            v.object({
                path: v.string(),
                action: v.picklist(["skip", "create", "overwrite"]),
                targetId: v.optional(v.string()),
            }),
        ),
    ),
});

async function parseUpload(request: Request) {
    let data: FormData;
    let input: unknown;
    try {
        data = await request.formData();
        const options = data.get("options");
        requireImport(typeof options === "string", "迁入选项无效");
        input = JSON.parse(options);
    } catch {
        throw new ImportError("无法解析文件或迁入选项");
    }
    const options = v.safeParse(optionsSchema, input);
    requireImport(options.success, "迁入选项无效");
    const files = data.getAll("file");
    const paths = data.getAll("path");
    requireImport(
        files.length &&
            files.every((f) => f instanceof File) &&
            (!paths.length || paths.length === files.length) &&
            paths.every((p) => typeof p === "string"),
        "请选择 Markdown 或 ZIP 文件",
    );
    return { options: options.output, files, paths };
}

// Bind the client request to normalized package contents, not ZIP timestamps
// or multipart boundaries. Only the server-issued previewId authorizes execution.
function previewFingerprint(
    options: v.InferOutput<typeof optionsSchema>,
    entries: Map<string, Uint8Array>,
) {
    return digest(JSON.stringify({
        options,
        files: Array.from(entries, ([path, bytes]) => [path, digest(bytes)]),
    }));
}

interface PreviewEntry {
    session?: ImportSession;
    fingerprint?: string;
    timer: NodeJS.Timeout;
    bytes: number;
}

export function registerDocumentImportRoutes(
    routes: Routes<AppEnv>,
    deps: AppDeps,
) {
    // Expiry covers abandoned tabs. Bound retained packages across users and invalidate
    // an in-flight preview immediately on replacement or cancellation.
    const sessions = new Map<string, PreviewEntry>();
    let retained = 0;
    const discard = (key: string) => {
        const entry = sessions.get(key);
        if (!entry) return;
        clearTimeout(entry.timer);
        retained -= entry.bytes;
        entry.session?.cancel();
        sessions.delete(key);
    };
    routes.post("/api/portability/documents/preview", async (c) => {
        const userId = c.get("user").id;
        try {
            const { files, paths, options } = await parseUpload(c.req.raw);
            const key = `${userId}:${options.batchId}`;
            const previous = sessions.get(key);
            if (options.requestId && previous?.session?.preview.requestId === options.requestId) {
                const entries = await readPackage(files, paths);
                if (sessions.get(key) !== previous ||
                    previous.fingerprint !== previewFingerprint(options, entries))
                    return failResponse(c, 409, "预览请求已变化，请重新核对");
                const result = await previous.session.result();
                if (sessions.get(key) !== previous)
                    return failResponse(c, 409, "预览已更换，请重新核对");
                return c.success(result);
            }
            if (previous && (
                !previous.session || previous.session.executing ||
                previous.session.preview.previewId !== options.previousPreviewId
            )) return failResponse(c, 409, "预览已更换或正在执行，请重新核对");
            discard(key);
            requireImport(
                sessions.size < 128,
                "当前迁入批次过多，请先取消不用的预览",
            );
            const timer = setTimeout(() => {
                if (entry.session?.executing) timer.refresh();
                else discard(key);
            }, 15 * 60_000);
            timer.unref();
            const entry: PreviewEntry = { timer, bytes: 0 };
            sessions.set(key, entry);
            try {
                const entries = await readPackage(files, paths);
                requireImport(sessions.get(key) === entry, "预览已取消");
                let size = 0;
                for (const data of entries.values()) size += data.byteLength;
                requireImport(
                    retained + size <= BACKUP_UPLOAD_MAX_SIZE,
                    "临时迁入空间不足，请取消不用的预览",
                );
                entry.bytes = size;
                retained += size;
                if (options.requestId)
                    entry.fingerprint = previewFingerprint(options, entries);
                const session = new ImportSession(
                    deps,
                    userId,
                    options,
                    entries,
                );
                session.preview.requestId = options.requestId;
                const result = await session.prepare();
                requireImport(sessions.get(key) === entry, "预览已取消");
                entry.session = session;
                return c.success(result);
            } catch (error) {
                if (sessions.get(key) === entry) discard(key);
                throw error;
            }
        } catch (error) {
            if (error instanceof DocumentNotFoundError)
                return failResponse(c, 404, error.message);
            if (
                error instanceof ImportError ||
                error instanceof DocumentPositionConflictError
            )
                return failResponse(c, 400, error.message);
            throw error;
        }
    });
    routes.post(
        "/api/portability/documents/import",
        validator(jsonFields({ batchId: batch, previewId: batch })),
        async (c, data) => {
            const key = `${c.get("user").id}:${data.batchId}`;
            const entry = sessions.get(key);
            const session = entry?.session;
            if (
                !session ||
                data.previewId !== session.preview.previewId ||
                session.preview.manifest === "invalid"
            )
                return failResponse(c, 409, "预览已失效，请重新核对");
            const result = await session.execute();
            if (entry && sessions.get(key) === entry) {
                retained -= entry.bytes;
                entry.bytes = 0;
                entry.timer.refresh();
            }
            return c.success(result);
        },
    );
    routes.get(
        "/api/portability/documents/:batchId",
        validator({ batchId: param(batch) }),
        async (c, data) => {
            const key = `${c.get("user").id}:${data.batchId}`;
            const entry = sessions.get(key);
            if (!entry) return failResponse(c, 404, "迁入批次不存在或已过期");
            if (!entry.session) return failResponse(c, 409, "正在准备预览，请稍后核对");
            const result = await entry.session.result();
            if (sessions.get(key) !== entry)
                return failResponse(c, 409, "预览已更换，请重新核对");
            return c.success(result);
        },
    );
    for (const mode of ["", "/ready", "/stop"]) {
        routes.delete(
            `/api/portability/documents/:batchId/:previewId${mode}`,
            validator({ batchId: param(batch), previewId: param(batch) }),
            (c, data) => {
                const key = `${c.get("user").id}:${data.batchId}`;
                const entry = sessions.get(key);
                if (!entry) return c.success(null);
                const session = entry.session;
                if (!session || session.preview.previewId !== data.previewId)
                    return failResponse(c, 409, "预览已更换，不能取消其他预览");
                if (mode === "/stop" && session.executing) {
                    session.cancel();
                    return c.success(null);
                }
                if (session.executing || (mode === "/ready" && session.preview.executed))
                    return failResponse(c, 409, "迁入已开始，请重新核对结果");
                if (mode !== "/stop" || !session.preview.executed) discard(key);
                return c.success(null);
            },
        );
    }
}
