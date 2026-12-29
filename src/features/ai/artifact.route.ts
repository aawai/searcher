import { requireStage } from "./rollout.ts";
import type { ArtifactMark, ArtifactUndo, ArtifactWrite } from "../../shared/ai/artifacts.ts";
import type { Routes } from "../../internal/hono/routes.ts";
import { jsonFields, param, validator } from "../../internal/validator/hono.ts";
import {
    DOCUMENT_BODY_MAX_LENGTH,
    DOCUMENT_TITLE_MAX_LENGTH,
} from "../../shared/documents.ts";
import * as v from "valibot";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import { DocumentsService } from "../documents/service.ts";
import { ArtifactService } from "./artifact-service.ts";
import { aiResponse } from "./ai-response.ts";
import type { AiService } from "./service.ts";

const id = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(256));
const expectedVersion = v.pipe(v.number(), v.integer(), v.minValue(1));
export function registerArtifactRoutes(
    routes: Routes<AppEnv>,
    deps: AppDeps,
    _service: AiService,
) {
    const artifacts = new ArtifactService(
        deps.store,
        new DocumentsService(deps.store, deps.now, deps.documentAssets, {
            events: deps.documentEvents,
        }),
        deps.now,
    );
    routes.get("/api/ai/artifacts", (c) =>
        aiResponse(c, () =>
            artifacts.list(c.get("user").id, {
                documentId: c.req.query("documentId"),
                messageId: c.req.query("messageId"),
                spaceId: c.req.query("spaceId"),
            }),
        ),
    );
    routes.post<ArtifactWrite>(
        "/api/ai/artifacts",
        validator(
            jsonFields({
                requestId: id,
                messageId: id,
                source: v.optional(v.picklist(["ai", "mixed"])),
                body: v.pipe(v.string(), v.maxLength(DOCUMENT_BODY_MAX_LENGTH)),
                target: v.union([
                    v.object({
                        mode: v.literal("create"),
                        kind: v.optional(v.picklist(["snippet", "doc"])),
                        isHomeFixed: v.optional(v.boolean()),
                        title: v.pipe(
                            v.string(),
                            v.maxLength(DOCUMENT_TITLE_MAX_LENGTH),
                        ),
                    }),
                    v.object({
                        mode: v.picklist(["append", "replace"]),
                        documentId: id,
                        expectedVersion,
                    }),
                ]),
            }),
        ),
        (c, data) =>
            aiResponse(c, () => artifacts.save(c.get("user").id, data)),
    );
    routes.post<{ requestId: string }>(
        "/api/ai/artifacts/receipt",
        validator(jsonFields({ requestId: id })),
        (c, data) =>
            aiResponse(c, () => artifacts.receipt(c.get("user").id, data.requestId)),
    );
    routes.post<ArtifactUndo>(
        "/api/ai/artifacts/undo",
        validator(jsonFields({ receiptId: id, expectedVersion })),
        (c, data) =>
            aiResponse(c, () => artifacts.undo(c.get("user").id, data)),
    );
    routes.post<ArtifactMark>(
        "/api/ai/artifacts/mark",
        validator(
            jsonFields({
                documentId: id,
                spaceId: v.nullable(id),
                expectedVersion,
                kind: v.picklist(["artifact", "decision"]),
            }),
        ),
        (c, data) =>
            aiResponse(c, () => {
                if (data.spaceId)
                    requireStage(c.get("user").id, "spaces", "write");
                return artifacts.mark(c.get("user").id, data);
            }),
    );
    routes.delete<{ id: string; expectedVersion: number }>(
        "/api/ai/artifacts/:id",
        validator({ id: param(id), ...jsonFields({ expectedVersion }) }),
        (c, data) =>
            aiResponse(c, () =>
                artifacts.unlink(
                    c.get("user").id,
                    data.id,
                    data.expectedVersion,
                ),
            ),
    );
}
