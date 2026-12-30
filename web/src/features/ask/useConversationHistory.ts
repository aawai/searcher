import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../lib/api.ts";
import type { AiConversationDto } from "./types.ts";

type HistoryChange = (rows: AiConversationDto[]) => AiConversationDto[];
type HistoryRead = { changes?: HistoryChange[] };

export type ConversationEdit =
    | { closed: false }
    | { title: string }
    | { systemInstruction: string | null; expectedRevision: number };

// PATCH returns a full DTO, but unrelated fields can already be stale by
// the time the response arrives or is replayed over a pending sidebar read.
export function conversationEdit(patch: ConversationEdit, result: AiConversationDto) {
    return (row: AiConversationDto): AiConversationDto => {
        if (row.id !== result.id) return row;
        if ("closed" in patch) return { ...row, closedAt: result.closedAt };
        const updatedAt = Math.max(row.updatedAt, result.updatedAt);
        if ("title" in patch) {
            return { ...row, title: result.title, titleManual: result.titleManual, updatedAt };
        }
        if ((row.revision ?? 0) > (result.revision ?? 0)) return row;
        return { ...row, systemInstruction: result.systemInstruction, revision: result.revision, updatedAt };
    };
}

/** The sidebar is shared by startup, stream completion, handoff and live events. */
export function useConversationHistory(accountId: string | null) {
    const [history, setHistory] = useState<AiConversationDto[]>([]);
    const [pending] = useState(() => new Set<HistoryRead>());
    const latest = useRef<HistoryRead | null>(null);
    useEffect(() => () => pending.clear(), [accountId, pending]);
    const loadHistory = useCallback(async () => {
        if (!accountId) return;
        const request: HistoryRead = {};
        pending.add(request);
        latest.current = request;
        let rows: AiConversationDto[];
        try {
            rows = await api<AiConversationDto[]>("/api/ai/conversations");
        } catch (error) {
            // Only the latest attempt owns error reporting. Never clear a
            // shared error on success: it may belong to an unrelated stream.
            if (pending.delete(request) && latest.current === request) throw error;
            return;
        } finally {
            if (latest.current === request) latest.current = null;
        }
        if (!pending.has(request)) return;
        // Only a successful snapshot supersedes earlier reads. A pending or
        // failed refresh must not discard the first usable sidebar at startup.
        for (const read of pending) {
            pending.delete(read);
            if (read === request) break;
        }
        if (request.changes) {
            for (const change of request.changes) rows = change(rows);
        }
        setHistory(rows);
    }, [accountId, pending]);
    const updateHistory = useCallback((change: HistoryChange) => {
        // Replay local edits on older snapshots without losing other rows.
        for (const read of pending) (read.changes ??= []).push(change);
        setHistory(change);
    }, [pending]);
    return { history, loadHistory, updateHistory };
}
