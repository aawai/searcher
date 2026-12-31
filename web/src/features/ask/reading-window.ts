import type { AiMessageDto } from "./types.ts";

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
