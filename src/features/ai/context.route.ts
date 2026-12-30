import { requireStage } from "./rollout.ts";
import * as v from "valibot";
import { jsonFields, param, validator } from "@internal/validator/hono.ts";
import type { Routes } from "@internal/hono/routes.ts";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import type { AiService } from "./service.ts";
import { aiResponse } from "./ai-response.ts";
import { ChatStreamFields, referenceSchema, revision } from "./chat-request.ts";
import { requireBranch } from "./branch.ts";
import { ReplayAccess } from "./replay-access.ts";
import { freezeSources, missing, sourceLinkKey } from "./source-read.ts";
import { contextSchema } from "./chat-request.ts";
import {
    readBackground,
    saveBackground,
    resolveReference,
} from "./context-references.ts";
import { publishAiChange } from "./ai-events.ts";

const id = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(256));
const flag = v.optional(v.boolean());
export function registerContextRoutes(
    routes: Routes<AppEnv>,
    deps: AppDeps,
    service: AiService,
) {
    const now = deps.now ?? Date.now;
    routes.post(
        "/api/ai/context/references",
        validator(
            jsonFields({
                conversationId: v.optional(id),
                spaceId: v.optional(v.nullable(id)),
                context: contextSchema,
            }),
        ),
        (c, input) =>
            aiResponse(c, () =>
                deps.store.nativeTransaction((db) => {
                    const userId = c.get("user").id;
                    const conversation = input.conversationId
                        ? requireBranch(db, userId, input.conversationId)
                        : null;
                    if (input.context.excerptMessageIds?.length) {
                        const access = new ReplayAccess(db, userId, conversation?.id, {
                            excludeMemoryIds: input.context.excludeMemoryIds,
                            omittedIds: input.context.omittedIds,
                            now,
                        });
                        for (const id of input.context.excerptMessageIds) access.check(id);
                    }
                    const refs = input.context.references ?? [];
                    const selection = refs.flatMap((r) => {
                        if (r.type !== "source") return [];
                        if (!r.versionId || r.revision === undefined)
                            throw missing();
                        return [
                            {
                                sourceId: r.id,
                                versionId: r.versionId,
                                revision: r.revision,
                            },
                        ];
                    });
                    const sources = freezeSources(
                        db,
                        userId,
                        conversation
                            ? conversation.spaceId
                            : (input.spaceId ?? null),
                        [...selection, ...(input.context.sources ?? [])],
                    );
                    const byLink = new Map(
                        sources.versions.map((v) => [sourceLinkKey(v), v]),
                    );
                    function sourceEntry(id: string, versionId: string) {
                        const v = byLink.get(
                            sourceLinkKey({ sourceId: id, versionId }),
                        )!;
                        return {
                            type: "source" as const,
                            id,
                            versionId,
                            version: v.version,
                            revision: v.revision,
                            title: v.title,
                        };
                    }
                    return [
                        ...refs.map((ref) =>
                            ref.type === "source"
                                ? sourceEntry(ref.id, ref.versionId!)
                                : resolveReference(
                                      db,
                                      userId,
                                      conversation?.id,
                                      ref,
                                      {
                                          excludeMemoryIds:
                                              input.context.excludeMemoryIds,
                                          now,
                                      },
                                  ).entry,
                        ),
                        ...(input.context.sources ?? []).map((s) =>
                            sourceEntry(s.sourceId, s.versionId),
                        ),
                    ];
                }),
            ),
    );
    routes.post(
        "/api/ai/context/preview",
        validator(jsonFields(ChatStreamFields)),
        (c, data) =>
            aiResponse(c, () => service.chat.preview(c.get("user").id, data)),
    );
    routes.get(
        "/api/ai/conversations/:id/context",
        validator({ id: param(id) }),
        (c, data) =>
            aiResponse(c, () =>
                deps.store.nativeTransaction((db) =>
                    readBackground(db, c.get("user").id, data.id, now()),
                ),
            ),
    );
    routes.patch(
        "/api/ai/conversations/:id/context",
        validator({
            id: param(id),
            ...jsonFields({
                expectedRevision: revision,
                expectedBranchRevision: revision,
                references: v.optional(
                    v.pipe(v.array(referenceSchema), v.maxLength(40)),
                ),
                summary: v.optional(
                    v.nullable(
                        v.object({
                            text: v.pipe(
                                v.string(),
                                v.trim(),
                                v.minLength(1),
                                v.maxLength(20000),
                            ),
                            throughId: id,
                        }),
                    ),
                ),
            }),
        }),
        (c, { id, ...changes }) =>
            aiResponse(c, async () => {
                const userId = c.get("user").id;
                if (changes.references?.some((ref) => ref.type === "source"))
                    requireStage(userId, "knowledge", "write");
                const next = await deps.store.nativeTransaction((db) =>
                    saveBackground(db, userId, id, changes, now()),
                );
                publishAiChange(userId, "conversation", id, next.revision);
                return next;
            }),
    );
    routes.patch(
        "/api/ai/conversations/:id/messages/:messageId",
        validator({
            id: param(id),
            messageId: param(id),
            ...jsonFields({
                favorite: flag,
                excluded: flag,
                expectedRevision: v.optional(revision),
            }),
        }),
        (c, { id, messageId, ...body }) =>
            aiResponse(c, () =>
                service.conversations.updateMessage(
                    c.get("user").id,
                    id,
                    messageId,
                    body,
                ),
            ),
    );
    routes.delete(
        "/api/ai/conversations/:id/side-threads/:thread",
        validator({ id: param(id), thread: param(id) }),
        (c, { id, thread }) =>
            aiResponse(c, async () => {
                await service.conversations.discardSideThread(
                    c.get("user").id,
                    id,
                    thread,
                );
                return null;
            }),
    );
}
