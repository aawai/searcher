import type { AiMessageDto } from "./types.ts";

/**
 * Finds the active leaf message.
 * Priority:
 * 1. Message matching activeLeafId
 * 2. Newest assistant/user message
 * 3. Last message in list
 */
export function findActiveLeaf(
    messages: readonly AiMessageDto[],
    activeLeafId?: string | null,
): AiMessageDto | null {
    if (!messages.length) return null;
    if (activeLeafId) {
        const found = messages.find((m) => m.id === activeLeafId);
        if (found) return found;
    }
    // Find leaves (messages that are not parents of any other message)
    const parentIds = new Set<string>();
    for (const m of messages) {
        if (m.parentMessageId) parentIds.add(m.parentMessageId);
    }
    const leaves = messages.filter((m) => !parentIds.has(m.id));
    if (leaves.length > 0) {
        // Return latest leaf by createdAt
        return leaves.reduce((latest, current) =>
            current.createdAt > latest.createdAt ? current : latest,
        );
    }
    return messages[messages.length - 1];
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
    if (!leaf) return [...messages].sort((a, b) => a.createdAt - b.createdAt);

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

/**
 * When switching from a message to its sibling, finds the descendant leaf
 * in that sibling's subtree to activate.
 */
export function resolveLeafForSibling(
    allMessages: readonly AiMessageDto[],
    targetSiblingId: string,
): string {
    const threadId = allMessages.find((m) => m.id === targetSiblingId)?.sideThreadId;
    const mapByParent = new Map<string, AiMessageDto[]>();
    for (const m of allMessages) {
        if (m.parentMessageId && (m.sideThreadId ?? null) === (threadId ?? null)) {
            const list = mapByParent.get(m.parentMessageId) ?? [];
            list.push(m);
            mapByParent.set(m.parentMessageId, list);
        }
    }

    let currentId = targetSiblingId;
    while (true) {
        const children = mapByParent.get(currentId);
        if (!children || children.length === 0) {
            return currentId;
        }
        mapByParent.delete(currentId);
        // Pick the latest child
        const latest = children.reduce((prev, curr) =>
            curr.createdAt > prev.createdAt ? curr : prev,
        );
        currentId = latest.id;
    }
}

/** Map.groupBy is not available on the supported Chrome 114 baseline. */
export function groupMessagesBy<K extends "parentMessageId" | "role">(
    messages: readonly AiMessageDto[],
    key: K,
) {
    const groups = new Map<AiMessageDto[K], AiMessageDto[]>();
    for (const message of messages) {
        const value = message[key];
        const group = groups.get(value);
        if (group) group.push(message);
        else groups.set(value, [message]);
    }
    return groups;
}

/** The assistant runtime follows one connected component. Never splice two cached
 * windows into a fictitious parent chain, or use a reading anchor as the send target. */
export function readingWindow(
    messages: AiMessageDto[],
    branch: AiMessageDto[],
    focusId?: string,
    sideId?: string,
) {
    const segmented = messages.some((m) => m.unloaded);
    const loaded = messages.filter(
        (m) => !m.unloaded && (!m.sideThreadId || m.sideThreadId === sideId),
    );
    const active = branch.at(-1)?.id;
    if (!segmented || !branch.length)
        return { messages: loaded, head: active, segmented };
    const anchor = focusId
        ? branch.findIndex((m) => m.id === focusId && !m.unloaded)
        : -1;
    let start = anchor < 0 ? branch.findLastIndex((m) => !m.unloaded) : anchor;
    if (start < 0) return { messages: [], head: undefined, segmented };
    let end = start;
    while (start > 0 && !branch[start - 1].unloaded) start--;
    while (end + 1 < branch.length && !branch[end + 1].unloaded) end++;
    const boundary = branch[start].parentMessageId;
    const children = groupMessagesBy(loaded, "parentMessageId");
    const connected = (children.get(boundary) ?? []).map((m) =>
        boundary === null ? m : { ...m, parentMessageId: null },
    );
    // Iterating the growing queue also handles restored messages with out-of-order timestamps.
    children.delete(boundary);
    for (const item of connected) {
        const next = children.get(item.id);
        if (!next) continue;
        for (const child of next) connected.push(child);
        children.delete(item.id);
    }
    return {
        messages: connected,
        head: branch[end].id,
        previous: branch[start - 1]?.id,
        next: branch[end + 1]?.id,
        segmented,
    };
}
