import { STATUS_CODE } from "@std/http/status";
import type { Context } from "hono";
import type { Routes } from "@internal/hono/routes.ts";
import { failResponse } from "@internal/hono/middleware/response.ts";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import { MAX_BOOKMARK_HTML_BYTES } from "./bookmarks-html.ts";
import { PortabilityService } from "./service.ts";
import { ImportError } from "./archive.ts";

async function readBookmarkHtmlFile(
    c: Context<AppEnv>,
): Promise<
    | { ok: true; html: string; formData: FormData }
    | { ok: false; response: Response }
> {
    let formData: FormData;
    try {
        formData = await c.req.formData();
    } catch {
        return {
            ok: false,
            response: failResponse(
                c,
                STATUS_CODE.BadRequest,
                "无法解析的表单数据",
            ),
        };
    }

    const file = formData.get("file");
    if (!file || !(file instanceof File)) {
        return {
            ok: false,
            response: failResponse(
                c,
                STATUS_CODE.BadRequest,
                "请上传有效的 HTML 书签文件",
            ),
        };
    }

    if (file.size === 0) {
        return {
            ok: false,
            response: failResponse(
                c,
                STATUS_CODE.BadRequest,
                "书签文件不能为空",
            ),
        };
    }

    if (file.size > MAX_BOOKMARK_HTML_BYTES) {
        return {
            ok: false,
            response: failResponse(
                c,
                STATUS_CODE.ContentTooLarge,
                "书签文件大小不能超过 5 MB",
            ),
        };
    }

    const html = await file.text();
    return { ok: true, html, formData };
}

export function registerPortabilityRoutes(
    routes: Routes<AppEnv>,
    deps: AppDeps,
): void {
    const service = new PortabilityService(
        deps.store,
        deps.now,
        deps.documentAssets,
        deps.aiBlobs ?? deps.ai?.aiBlobs,
    );

    // POST /api/portability/bookmarks/preview
    routes.post("/api/portability/bookmarks/preview", async (c) => {
        const user = c.get("user");
        const parsed = await readBookmarkHtmlFile(c);
        if (!parsed.ok) return parsed.response;

        const preview = await service.previewBookmarkImport(
            user.id,
            parsed.html,
        );
        return c.success(preview);
    });

    // POST /api/portability/bookmarks/import
    routes.post("/api/portability/bookmarks/import", async (c) => {
        const user = c.get("user");
        const parsed = await readBookmarkHtmlFile(c);
        if (!parsed.ok) return parsed.response;

        const result = await service.importBookmarks(user.id, parsed.html);
        return c.success(result);
    });

    // GET /api/portability/export
    routes.get("/api/portability/export", async (c) => {
        const user = c.get("user");
        const report = { missingAssets: 0 };
        let zipBytes: Uint8Array;
        try {
            zipBytes = await service.exportUserDataZip(user.id, report);
        } catch (error) {
            if (error instanceof ImportError)
                return failResponse(c, STATUS_CODE.BadRequest, error.message);
            throw error;
        }
        c.header("X-Missing-Assets", String(report.missingAssets));
        const now = deps.now ? new Date(deps.now()) : new Date();
        const dateStr = now.toISOString().slice(0, 10);

        c.header("Content-Type", "application/zip");
        c.header(
            "Content-Disposition",
            `attachment; filename="searcher-data-${dateStr}.zip"`,
        );
        c.header("Content-Length", String(zipBytes.length));

        return new Response(zipBytes as unknown as BodyInit, {
            status: 200,
            headers: c.res.headers,
        });
    });
}
