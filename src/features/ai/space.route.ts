import type { Routes } from "@internal/hono/routes.ts";
import {
    jsonFields,
    queryFields,
    param,
    validator,
} from "@internal/validator/hono.ts";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import * as v from "valibot";
import { aiResponse } from "./ai-response.ts";
import type { AiService } from "./service.ts";
import type { MemoryDraft } from "@shared/ai/spaces.ts";
import { AiServiceError } from "./errors.ts";
import { AiSpaceService, validateMemoryScope } from "./space-service.ts";
import { collectAiAssets } from "./asset-service.ts";
import { aiEventStream } from "./ai-events.ts";

function privateResponse<T>(
    c: Parameters<typeof aiResponse>[0],
    load: () => Promise<T>,
) {
    c.header("Cache-Control", "private, no-store");
    return aiResponse(c, load);
}
const text = (length: number) =>
    v.pipe(
        v.string(),
        v.trim(),
        v.minLength(1, "不能为空"),
        v.maxLength(length, "内容过长"),
    );
const id = text(160);
const name = text(100);
const instruction = v.optional(v.pipe(v.string(), v.trim(), v.maxLength(8000)));
const count = v.pipe(v.number(), v.safeInteger(), v.minValue(0));
const expectedRevision = v.pipe(v.number(), v.safeInteger(), v.minValue(1));
const expiresAt = v.optional(
    v.nullable(v.pipe(count, v.maxValue(8640000000000000))),
);
const content = text(4000);
const sourceMessageId = v.optional(v.nullable(id));
const draft = {
    topic: text(120),
    preview: v.optional(v.boolean()),
    content: v.optional(content),
    expiresAt,
    sourceMessageId,
    replace: v.optional(v.object({ id, revision: expectedRevision })),
};
const change = {
    expectedRevision,
    enabled: v.optional(v.boolean()),
    expiresAt,
    content: v.optional(content),
};
const spaceId = param(id);
const memoryId = param(id);
export function registerSpaceRoutes(
    routes: Routes<AppEnv>,
    deps: AppDeps,
    service: AiService,
) {
    const spaces = new AiSpaceService(deps.store);
    async function saveMemory(
        userId: string,
        input: Omit<MemoryDraft, "content"> & { content?: string; preview?: boolean },
    ) {
        validateMemoryScope(input);
        if (input.preview)
            return spaces.memoryConflict(
                userId, input.topic, input.spaceId ?? null, input.conversationId ?? null,
            );
        if (!input.content) throw new AiServiceError("不能为空");
        return spaces.remember(userId, { ...input, content: input.content });
    }
    routes.get("/api/ai/events", (c) =>
        aiEventStream(c.get("user").id, c.req.raw.signal, deps.store),
    );
    routes.get("/api/ai/spaces", (c) =>
        privateResponse(c, () => spaces.list(c.get("user").id)),
    );
    routes.post(
        "/api/ai/spaces",
        validator(jsonFields({ name, instruction })),
        (c, data) =>
            privateResponse(c, () => spaces.create(c.get("user").id, data)),
    );
    routes.patch(
        "/api/ai/spaces/:spaceId",
        validator({
            spaceId,
            ...jsonFields({
                expectedRevision,
                name: v.optional(name),
                instruction,
                historySearch: v.optional(v.boolean()),
                toolPreference: v.optional(v.picklist(["ask", "off"])),
            }),
        }),
        (c, data) =>
            privateResponse(c, () =>
                spaces.update(
                    c.get("user").id,
                    data.spaceId,
                    data.expectedRevision,
                    data,
                ),
            ),
    );
    routes.get(
        "/api/ai/spaces/:spaceId/impact",
        validator({ spaceId }),
        (c, data) =>
            privateResponse(c, () =>
                spaces.impact(c.get("user").id, data.spaceId),
            ),
    );
    routes.delete(
        "/api/ai/spaces/:spaceId",
        validator({
            spaceId,
            ...jsonFields({
                expectedRevision,
                token: id,
            }),
        }),
        (c, data) =>
            privateResponse(c, async () => {
                const result = await spaces.remove(
                    c.get("user").id,
                    data.spaceId,
                    data.expectedRevision,
                    data.token,
                );
                if (result.sourceCount)
                    await collectAiAssets(deps.store, service.aiBlobs);
                return result;
            }),
    );
    routes.get(
        "/api/ai/spaces/:spaceId/conversations",
        validator({ spaceId }),
        (c, data) =>
            privateResponse(c, () =>
                spaces.conversations(c.get("user").id, data.spaceId),
            ),
    );
    routes.get(
        "/api/ai/spaces/:spaceId/decisions",
        validator({ spaceId }),
        (c, data) =>
            privateResponse(c, () =>
                spaces.decisions(c.get("user").id, data.spaceId),
            ),
    );
    const conversations = queryFields({ conversationId: v.optional(id) });
    routes.get(
        "/api/ai/spaces/:spaceId/memories",
        validator({ spaceId, ...conversations }),
        (c, data) =>
            privateResponse(c, () =>
                spaces.listMemories(
                    c.get("user").id,
                    data.spaceId,
                    data.conversationId,
                ),
            ),
    );
    routes.get("/api/ai/memories", validator(conversations), (c, data) =>
        privateResponse(c, () =>
            spaces.listMemories(
                c.get("user").id,
                undefined,
                data.conversationId,
            ),
        ),
    );
    routes.post(
        "/api/ai/spaces/:spaceId/memories",
        validator({ spaceId, ...jsonFields(draft) }),
        (c, data) =>
            privateResponse(c, () =>
                saveMemory(c.get("user").id, { ...data, scope: "space" }),
            ),
    );
    routes.post(
        "/api/ai/memories",
        validator(
            jsonFields({
                ...draft,
                scope: v.picklist(["global", "conversation"]),
                conversationId: v.optional(v.nullable(id)),
            }),
        ),
        (c, data) =>
            privateResponse(c, () => saveMemory(c.get("user").id, data)),
    );
    routes.patch(
        "/api/ai/spaces/:spaceId/memories/:memoryId",
        validator({ spaceId, memoryId, ...jsonFields(change) }),
        (c, data) =>
            privateResponse(c, () =>
                spaces.changeMemory(
                    c.get("user").id,
                    data.memoryId,
                    data,
                    data.expectedRevision,
                    data.spaceId,
                ),
            ),
    );
    routes.delete(
        "/api/ai/spaces/:spaceId/memories/:memoryId",
        validator({ spaceId, memoryId, ...jsonFields({ expectedRevision }) }),
        (c, data) =>
            privateResponse(c, () =>
                spaces.changeMemory(
                    c.get("user").id,
                    data.memoryId,
                    null,
                    data.expectedRevision,
                    data.spaceId,
                ),
            ),
    );
    routes.patch(
        "/api/ai/memories/:memoryId",
        validator({ memoryId, ...jsonFields(change) }),
        (c, data) =>
            privateResponse(c, () =>
                spaces.changeMemory(
                    c.get("user").id,
                    data.memoryId,
                    data,
                    data.expectedRevision,
                ),
            ),
    );
    routes.delete(
        "/api/ai/memories/:memoryId",
        validator({ memoryId, ...jsonFields({ expectedRevision }) }),
        (c, data) =>
            privateResponse(c, () =>
                spaces.changeMemory(
                    c.get("user").id,
                    data.memoryId,
                    null,
                    data.expectedRevision,
                ),
            ),
    );
}
