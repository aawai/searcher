import { projectMessage } from "@shared/ai/projection.ts";
import type { AiMessageDto } from "./types.ts";
import { groupMessagesBy } from "./tree-utils.ts";
import { parseReferencedNotesMessage } from "@shared/ai/referenced-notes.ts";

/** Minimum number of user turns required before showing the conversation map. */
export const CONVERSATION_MAP_MIN_TURNS = 2;

export interface ConversationMapTurn {
    index: number;
    userMessageId: string;
    assistantMessageId: string | null;
    preview: string;
    favorite?: boolean;
    conclusion?: string;
    branchCount: number;
    branchIndex: number;
    status: AiMessageDto["status"] | null;
}

const PREVIEW_MAX_CHARS = 60;

function extractTurnPreview(message: AiMessageDto): string {
    if (message.unloaded) return "载入此轮";
    const firstNonEmptyLine = projectMessage("user", message.content)
        .trimStart()
        .split(/\r?\n/, 1)[0]
        .replace(/\s+/g, " ")
        .trim();

    if (firstNonEmptyLine) {
        return firstNonEmptyLine.length > PREVIEW_MAX_CHARS
            ? `${firstNonEmptyLine.slice(0, PREVIEW_MAX_CHARS)}…`
            : firstNonEmptyLine;
    }

    const parsed = parseReferencedNotesMessage(message.content);
    if (parsed.hasReferencedNotes) {
        return `引用 ${parsed.notes.length} 篇文档`;
    }

    const attachmentCount = (message.parts ?? []).filter(
        (part) => part.type === "attachment",
    ).length;
    if (attachmentCount > 0) {
        return attachmentCount === 1
            ? "附件提问"
            : `${attachmentCount} 个附件提问`;
    }

    return "提问";
}

function indexBranches(messages: readonly AiMessageDto[]) {
    const branches = new Map<string, { count: number; index: number }>();
    const groups = groupMessagesBy(messages, "parentMessageId");
    for (const siblings of groups.values()) {
        if (siblings.length < 2) continue;
        for (const variants of groupMessagesBy(siblings, "role").values()) {
            if (variants.length < 2) continue;
            variants.sort((a, b) => a.createdAt - b.createdAt);
            variants.forEach((message, i) =>
                branches.set(message.id, {
                    count: variants.length,
                    index: i + 1,
                }),
            );
        }
    }
    return branches;
}

function answerPreview(content: string) {
    const visible = projectMessage("assistant", content);
    const explicit =
        /^(?:#{1,6}\s*|\*\*)?(?:结论|总结|决定|最终答案)(?:\*\*)?[:：\s]+(?:\*\*)?([^\r\n]+)/mu.exec(
            visible,
        );
    const line = explicit?.[1] ?? visible.split(/\r?\n/, 1)[0];
    return line.slice(0, PREVIEW_MAX_CHARS);
}

/**
 * Extracts turn-level navigation nodes from the active conversation branch,
 * enriching each turn with branch multiplicity from the full message tree.
 */
export function buildConversationMapTurns(
    branchMessages: readonly AiMessageDto[],
    allMessages: readonly AiMessageDto[] = branchMessages,
): ConversationMapTurn[] {
    const turns: ConversationMapTurn[] = [];
    const branches = indexBranches(allMessages);
    const single = { index: 1, count: 1 };
    for (let i = 0; i < branchMessages.length; i++) {
        const msg = branchMessages[i];
        if (msg.role !== "user") continue;
        const next = branchMessages[i + 1];
        const assistant = next && next.role === "assistant" ? next : null;

        const userBranch = branches.get(msg.id) ?? single;
        const assistantBranch = assistant
            ? (branches.get(assistant.id) ?? single)
            : single;
        const branch =
            assistantBranch.count > userBranch.count
                ? assistantBranch
                : userBranch;

        turns.push({
            index: turns.length + 1,
            userMessageId: msg.id,
            assistantMessageId: assistant?.id ?? null,
            preview: extractTurnPreview(msg),
            ...(msg.favoriteAt != null || assistant?.favoriteAt != null
                ? { favorite: true }
                : {}),
            ...(!assistant?.unloaded && assistant?.status === "complete"
                ? {
                      conclusion: answerPreview(assistant.content),
                  }
                : {}),
            branchCount: branch.count,
            branchIndex: branch.index,
            status: assistant?.status ?? null,
        });
    }
    return turns;
}

/**
 * Picks the active turn given each turn's top offset relative to the viewport's
 * top edge. Choosing the last turn whose top is at or above `baselineOffset`
 * keeps long multi-screen assistant answers attributed to their owning turn.
 */
export function resolveActiveTurnId(
    positions: readonly { id: string; top: number }[],
    baselineOffset = 80,
): string | null {
    if (positions.length === 0) return null;
    let activeId = positions[0].id;
    for (const item of positions) {
        if (item.top <= baselineOffset) {
            activeId = item.id;
        } else {
            break;
        }
    }
    return activeId;
}
