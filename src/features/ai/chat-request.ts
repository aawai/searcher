import * as v from "valibot";
import { CANONICAL_REASONING_EFFORTS } from "./model-capabilities.ts";
import type { ChatStreamRequest, ConversationInteraction } from "./types.ts";
import { AiServiceError } from "./errors.ts";

const optBool = v.optional(v.boolean());
const id = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(256));
export const revision = v.pipe(v.number(), v.integer(), v.minValue(0));
const ids = v.pipe(v.array(id), v.maxLength(500));
export const referenceSchema = v.object({
    type: v.picklist(["document", "conversation", "message", "source"]),
    id,
    version: v.optional(revision),
    versionId: v.optional(id),
    revision: v.optional(revision),
    start: v.optional(revision),
    end: v.optional(revision),
    policy: v.optional(v.picklist(["snapshot", "follow", "once"])),
});
const attachment = v.object({
    id: v.string(),
    name: v.string(),
    type: v.picklist(["image", "text"]),
    mimeType: v.string(),
    data: v.string(),
    size: v.optional(v.number()),
});
export const contextSchema = v.object({
    references: v.optional(v.pipe(v.array(referenceSchema), v.maxLength(40))),
    sources: v.optional(
        v.pipe(
            v.array(v.object({ sourceId: id, versionId: id, revision })),
            v.maxLength(100),
        ),
    ),
    mode: v.optional(v.picklist(["normal", "strict", "combined"])),
    reading: v.optional(v.picklist(["auto", "relevant", "full", "analyze"])),
    excludeMemoryIds: v.optional(ids),
    omittedIds: v.optional(ids),
    excerptMessageIds: v.optional(ids),
    excerptBackground: v.optional(v.pipe(v.string(), v.maxLength(20000), v.regex(/\S/))),
    background: v.optional(v.pipe(v.string(), v.maxLength(20000))),
    skipSummary: optBool,
    excludeHistoricalImages: optBool,
    expectedSpaceRevision: v.optional(revision),
});
const toolFields = {
    documents: optBool,
    apps: optBool,
    webSearch: optBool,
    images: optBool,
};
export const interactionSchema = v.strictObject({
    modelPk: v.optional(v.nullable(id)),
    tools: v.optional(v.strictObject(toolFields)),
});

export function encodeInteraction(value: ConversationInteraction): string {
    const parsed = v.safeParse(interactionSchema, value);
    if (!parsed.success) throw new AiServiceError("对话偏好格式有误");
    return JSON.stringify({ version: 1, ...parsed.output });
}

export function decodeInteraction(json: string): ConversationInteraction {
    const { version, ...interaction } = JSON.parse(json);
    if (version !== 1) throw new AiServiceError("对话偏好版本已变更，请升级后重试。", 409);
    return v.parse(interactionSchema, interaction);
}

export const ChatStreamFields = {
    automaticModel: v.optional(v.boolean()),
    interaction: v.optional(interactionSchema),
    inheritedTools: v.optional(v.pipe(
        v.array(v.picklist(["documents", "apps", "webSearch"])),
        v.maxLength(3),
    )),
    conversationId: v.optional(id),
    providerId: v.optional(id),
    modelId: v.optional(id),
    configurationId: v.optional(id),
    requestKey: v.optional(id),
    entry: v.optional(v.picklist(["editor", "inline"])),
    message: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(1000000)), ""),
    parentMessageId: v.optional(id),
    editMessageId: v.optional(id),
    regenerateMessageId: v.optional(id),
    historyEnabled: optBool,
    systemInstruction: v.optional(v.pipe(v.string(), v.maxLength(64000))),
    attachments: v.optional(v.array(attachment)),
    tools: v.optional(v.object(toolFields)),
    reasoningEffort: v.optional(v.picklist(CANONICAL_REASONING_EFFORTS)),
    temperature: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(2))),
    topP: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
    maxTokens: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
    expectedRevision: v.optional(revision),
    expectedBranchRevision: v.optional(revision),
    expectedActiveLeafMessageId: v.optional(v.nullable(id)),
    spaceId: v.optional(v.nullable(id)),
    sideThreadId: v.optional(id),
    context: v.optional(contextSchema),
    previewId: v.optional(id),
};
const chatSchema = v.object(ChatStreamFields);
export function parseChatRequest(input: unknown): ChatStreamRequest {
    const parsed = v.safeParse(chatSchema, input);
    if (!parsed.success)
        throw new AiServiceError("对话参数有误，请核对消息、引用和模型设置");
    const req = parsed.output;
    if (!req.message && !req.regenerateMessageId && !req.attachments?.length)
        throw new AiServiceError("消息内容不能为空");
    if (req.editMessageId && req.regenerateMessageId)
        throw new AiServiceError("编辑和重新生成不能同时执行");
    if (
        !req.conversationId &&
        (req.editMessageId ||
            req.regenerateMessageId ||
            req.parentMessageId ||
            req.sideThreadId)
    )
        throw new AiServiceError("请先指定所属对话");
    if (req.historyEnabled === false && req.spaceId)
        throw new AiServiceError("临时对话不能加入空间", 409);
    return req;
}
