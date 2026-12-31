import type { AiMessageDto } from "./types.ts";

/**
 * Finds the active leaf message.
 * Priority:
 * 1. Message matching activeLeafId
 * 2. Newest assistant/user message
 * 3. Last message in list
 */
function findActiveLeaf(
    messages: readonly AiMessageDto[],
    activeLeafId?: string | null,
): AiMessageDto {
    if (activeLeafId) {
        const found = messages.find((m) => m.id === activeLeafId);
        if (found) return found;
    }
    // Find leaves (messages that are not parents of any other message)
    const parentIds = new Set<string>();
    for (const m of messages) {
        if (m.parentMessageId) parentIds.add(m.parentMessageId);
    }
    let latest: AiMessageDto | undefined;
    for (const message of messages) {
        if (!parentIds.has(message.id) && (!latest || message.createdAt > latest.createdAt)) latest = message;
    }
    return latest ?? messages[messages.length - 1];
}

/**
 * Traverses parentMessageId chain from active leaf to root to construct active branch.
 * Falls back to chronological sorting if parentMessageId is absent (legacy data compatibility).
 */
export function getActiveBranchMessages(
    messages: readonly AiMessageDto[],
    activeLeafId?: string | null,
): AiMessageDto[] {
    if (!messages.length) return [];

    // Check if messages have parentMessageId information
    const hasParentIds = messages.some(
        (m) => m.parentMessageId !== null && m.parentMessageId !== undefined,
    );
    if (!hasParentIds) {
        // Legacy conversation: sort by createdAt
        return [...messages].sort((a, b) => a.createdAt - b.createdAt);
    }

    const leaf = findActiveLeaf(messages, activeLeafId);

    const map = new Map<string, AiMessageDto>();
    for (const m of messages) {
        map.set(m.id, m);
    }

    const branch: AiMessageDto[] = [];
    const visited = new Set<string>();
    let current: AiMessageDto | undefined = leaf;

    while (current && !visited.has(current.id)) {
        branch.push(current);
        visited.add(current.id);
        if (!current.parentMessageId) break;
        current = map.get(current.parentMessageId);
    }

    // Return root -> leaf order
    return branch.reverse();
}
