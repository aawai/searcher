import type { AiMessageDto } from "./types.ts";
import { parseReferencedNotesMessage } from "./referenced-notes.ts";

/** Minimum number of user turns required before showing the conversation map. */
export const CONVERSATION_MAP_MIN_TURNS = 2;

export interface ConversationMapTurn {
    index: number;
    userMessageId: string;
    assistantMessageId: string | null;
    preview: string;
    branchCount: number;
    branchIndex: number;
    status: AiMessageDto["status"] | null;
}

const PREVIEW_MAX_CHARS = 60;

function extractTurnPreview(message: AiMessageDto): string {
    const parsed = parseReferencedNotesMessage(message.content ?? "");
    const firstNonEmptyLine = parsed.userText
        .split(/\r?\n/)
        .map((line) => line.replace(/\s+/g, " ").trim())
        .find((line) => line.length > 0);

    if (firstNonEmptyLine) {
        return firstNonEmptyLine.length > PREVIEW_MAX_CHARS
            ? `${firstNonEmptyLine.slice(0, PREVIEW_MAX_CHARS)}…`
            : firstNonEmptyLine;
    }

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

function resolveSiblingBranchInfo(
    allMessages: readonly AiMessageDto[],
    target: AiMessageDto | null,
): { count: number; index: number } {
    if (!target) return { count: 1, index: 1 };
    const parentKey = target.parentMessageId ?? "__root__";
    const siblings = allMessages
        .filter(
            (m) =>
                m.role === target.role &&
                (m.parentMessageId ?? "__root__") === parentKey,
        )
        .sort((a, b) => a.createdAt - b.createdAt);
    if (siblings.length <= 1) return { count: 1, index: 1 };
    const foundIdx = siblings.findIndex((m) => m.id === target.id);
    return {
        count: siblings.length,
        index: foundIdx >= 0 ? foundIdx + 1 : 1,
    };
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
    for (let i = 0; i < branchMessages.length; i++) {
        const msg = branchMessages[i];
        if (msg.role !== "user") continue;
        const next = branchMessages[i + 1];
        const assistant = next && next.role === "assistant" ? next : null;

        const userBranch = resolveSiblingBranchInfo(allMessages, msg);
        const assistantBranch = resolveSiblingBranchInfo(
            allMessages,
            assistant,
        );
        const branch = assistantBranch.count > userBranch.count
            ? assistantBranch
            : userBranch;

        turns.push({
            index: turns.length + 1,
            userMessageId: msg.id,
            assistantMessageId: assistant?.id ?? null,
            preview: extractTurnPreview(msg),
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
