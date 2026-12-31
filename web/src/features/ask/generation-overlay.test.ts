import { expect, it } from "vitest";
import { makeAiMessage } from "./test-helpers.ts";
import { generationAnnouncement, projectGeneration } from "./generation-overlay.ts";
import { getActiveBranchMessages } from "./tree-utils.ts";

const active = makeAiMessage({ id: "active", role: "assistant" });
const prompt = makeAiMessage({ id: "question", role: "user", parentMessageId: "older-image", createdAt: 1010 });
const staged = makeAiMessage({
    id: "answer", role: "assistant", parentMessageId: prompt.id, createdAt: 1011, status: "streaming",
    content: "", parts: [{ type: "image-pending", taskId: "answer", position: 1, size: "9:16", prompt: "海边" }],
});
const reading = { messages: [active], head: active.id };
const base = { reading, all: [active, prompt, staged], leaf: active.id, active: active.id };

it.each(["streaming", "failed", "interrupted"] as const)("旧图在窗口外，%s 图片轮次只投影到续写路径末尾", (status) => {
    const image = status === "streaming" ? staged : makeAiMessage({ ...staged, status,
        parts: [{ type: "image-failed", taskId: "answer", position: 1, size: "9:16", prompt: "海边", uncertain: true }],
    });
    const all = [active, prompt, image];
    const projected = projectGeneration({ ...base, all });
    expect(getActiveBranchMessages(projected.messages, projected.head).map((m) => m.id)).toEqual([active.id, prompt.id, image.id]);
    expect(projected.messages.at(-1)?.parts).toEqual(image.parts);
    expect(prompt.parentMessageId).toBe("older-image");
    expect(projectGeneration({ ...base, all, leaf: "other" })).toBe(reading);
    expect(projectGeneration({ ...base, all, side: "notes" })).toBe(reading);
    expect(projectGeneration({ ...base, all, reading: projected, leaf: image.id })).toBe(projected);
});

it("切回对话只更新同轮次的回答，不覆盖本地流、不从旁支或未授权行恢复", () => {
    const user = { ...prompt, parentMessageId: active.id };
    const answer = { ...staged, parts: [], content: "local" };
    const all = [active, user, answer];
    const stream = { messages: all, head: active.id };
    const progress = {
        meta: { conversationId: "c-1", assistantMessageId: answer.id, userMessageId: user.id },
        text: "restored", parts: [{ type: "sources" as const, sources: [] }],
    };
    const view = { ...base, all, reading: stream, progress };
    const projected = projectGeneration(view);
    expect(projected.head).toBe(answer.id);
    const sameHead = { ...stream, head: answer.id };
    const restored = projectGeneration({ ...view, leaf: answer.id, reading: sameHead });
    expect(generationAnnouncement(all, sameHead, restored)).toEqual({ status: "streaming", length: progress.text.length });
    expect(generationAnnouncement(all, sameHead, sameHead).length).toBe(answer.content.length);
    expect(projected.messages.filter((m) => m.id === answer.id)).toEqual([
        expect.objectContaining({ content: "restored", parts: [{ type: "text", text: "restored" }, ...progress.parts] }),
    ]);
    expect(projectGeneration({ ...view, local: true })).toBe(stream);
    expect(projectGeneration({ ...view, all: [active, user] })).toBe(stream);
    expect(projectGeneration({ ...view, all: [active, user, { ...answer, sideThreadId: "other" }] })).toBe(stream);
    expect(projectGeneration({ ...view, all: [active, user, { ...answer, status: "complete" }] })).toBe(stream);
    expect(answer.content).toBe("local");
});

it("无任务快照时从授权窗口恢复未知回答，复用原提问且不形成父链循环", () => {
    const question = { ...prompt, parentMessageId: null };
    const original = { ...active, parentMessageId: question.id };
    const failed = { ...staged, status: "interrupted" as const, uncertainOutcome: true, parts: [] };
    const view = { ...base, reading: { messages: [question, original], head: active.id }, all: [question, original, failed] };
    const result = projectGeneration(view);
    expect(getActiveBranchMessages(result.messages, result.head)).toEqual([question, failed]);
    expect(projectGeneration({ ...view, all: [{ ...question, unloaded: true }, original, failed] })).toBe(view.reading);
    expect(projectGeneration({ ...view, all: [question, original, { ...failed, sideThreadId: "side" }] })).toBe(view.reading);
});

it("已切到后续轮次或正在阅读历史窗口时，不再展示旧失败或改写当前窗口", () => {
    const failed = { ...staged, status: "failed" as const, parts: [{ type: "image-failed" as const, taskId: "answer", position: 1, size: "auto", prompt: "海边" }] };
    expect(projectGeneration({ ...base, all: [prompt, failed, { ...active, createdAt: 2000 }] })).toBe(reading);
    expect(projectGeneration({ ...base, active: "newer", leaf: "newer" })).toBe(reading);
});

it("在旧分支生图失败后切回较新主分支时，不泄露旧分支的失败卡片", () => {
    const root = makeAiMessage({ id: "root", role: "user", parentMessageId: null, createdAt: 100 });
    const branch1 = makeAiMessage({ id: "b1", role: "assistant", parentMessageId: root.id, createdAt: 200 });
    const branch2 = makeAiMessage({ id: "b2", role: "assistant", parentMessageId: root.id, createdAt: 300 });
    const b1User = makeAiMessage({ id: "b1-q", role: "user", parentMessageId: branch1.id, createdAt: 400 });
    const b1Fail = makeAiMessage({
        id: "b1-fail", role: "assistant", parentMessageId: b1User.id, createdAt: 401, status: "failed",
        parts: [{ type: "image-failed", taskId: "b1-fail", position: 1, size: "1:1", prompt: "旧分支" }],
    });
    const current = { messages: [root, branch2], head: branch2.id };
    expect(projectGeneration({
        all: [root, branch1, branch2, b1User, b1Fail],
        reading: current,
        leaf: branch2.id,
        active: branch2.id,
    })).toBe(current);
});
