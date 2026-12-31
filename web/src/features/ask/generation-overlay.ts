import type { AiMessageDto, MessageContentPart } from "./types.ts";
import type { ChatProgress } from "./useChatTasks.ts";

interface Reading {
    messages: AiMessageDto[];
    head?: string;
}

export function generationAnnouncement(branch: AiMessageDto[], reading?: Reading, projection?: Reading) {
    const latest = projection && projection !== reading
        ? projection.messages.at(-1)
        : branch.findLast((m) => m.role === "assistant");
    return {
        status: latest?.status ?? null,
        length: latest?.status === "streaming" ? latest.content.length : 0,
    };
}
interface Projection {
    all: AiMessageDto[];
    reading: Reading;
    leaf: string | null;
    active: string | null;
    side?: string;
    local?: boolean;
    progress?: ChatProgress | null;
}

/** Only the runtime sees this path. The persisted parent chain, export, summary
 * and the branch revision used to send the next question remain untouched. */
export function projectGeneration({ all, reading, leaf, active, side, local, progress }: Projection): Reading {
    if (local || (leaf && leaf !== reading.head)) return reading;
    const meta = progress?.meta;
    if (meta) {
        const row = all.find((m) => m.id === meta.assistantMessageId);
        // Wait for the authorized conversation row before rendering a checkpoint:
        // the task's routing metadata alone does not identify a side thread.
        if (!row || row.unloaded || row.status !== "streaming" || row.conversationId !== meta.conversationId ||
            (row.sideThreadId ?? undefined) !== side || row.parentMessageId !== meta.userMessageId ||
            (!side && leaf !== active && leaf !== row.id)) return reading;
        const parent = reading.messages.find((m) => m.id === row.parentMessageId);
        if (!parent) return reading;
        const text = progress.text ?? "";
        const parts: MessageContentPart[] = text ? [{ type: "text", text }] : [];
        if (progress.parts) parts.push(...progress.parts);
        const answer = { ...row, content: text, parts };
        return { messages: [...reading.messages.filter((m) => m.id !== row.id), answer], head: row.id };
    }
    if (side || leaf !== active) return reading;
    const allById = new Map(all.map((m) => [m.id, m]));
    const readingIds = new Set(reading.messages.map((m) => m.id));
    const activeBranch = new Set<string>();
    let branchCursor = active;
    while (branchCursor && !activeBranch.has(branchCursor) && allById.has(branchCursor)) {
        activeBranch.add(branchCursor);
        branchCursor = allById.get(branchCursor)?.parentMessageId ?? null;
    }
    const activeIndex = active ? all.findIndex((m) => m.id === active) : -1;
    let turn: AiMessageDto | undefined;
    let user: AiMessageDto | undefined;
    for (let i = all.length - 1; i >= 0; i--) {
        const candidate = all[i];
        if (candidate.role !== "assistant" || candidate.sideThreadId || candidate.unloaded ||
            candidate.status === "complete" || !(candidate.uncertainOutcome || candidate.parts?.some((p) =>
                p.type === "image-pending" || p.type === "image-failed" ||
                p.type === "image-result" || p.type === "image-deleted"))) continue;
        if (reading.head === candidate.id) return reading;
        if (candidate.status !== "streaming" && activeIndex > i) continue;
        const parent = all.find((m) => m.id === candidate.parentMessageId && !m.unloaded &&
            m.role === "user" && !m.sideThreadId && m.conversationId === candidate.conversationId);
        if (!parent) continue;
        if (candidate.status !== "streaming") {
            const knownParent = parent.parentMessageId === null || allById.has(parent.parentMessageId);
            const onBranch = active === null
                ? parent.parentMessageId === null
                : readingIds.has(parent.id) || activeBranch.has(parent.id) ||
                  (parent.parentMessageId !== null && (activeBranch.has(parent.parentMessageId) || !knownParent));
            if (!onBranch) continue;
        }
        turn = candidate;
        user = parent;
        break;
    }
    if (!turn || !user) return reading;
    // A retry can reuse a question already in the path. Never reparent it to its own descendant.
    if (reading.messages.some((m) => m.id === user.id))
        return { messages: [...reading.messages.filter((m) => m.id !== turn.id), turn], head: turn.id };
    return {
        messages: [...reading.messages.filter((m) => m.id !== turn.id), { ...user, parentMessageId: reading.head ?? null }, turn],
        head: turn.id,
    };
}
