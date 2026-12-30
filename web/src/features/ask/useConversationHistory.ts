import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/api.ts";
import type { AiConversationDto } from "./types.ts";

type HistoryChange = (rows: AiConversationDto[]) => AiConversationDto[];
type HistoryRead = { changes?: HistoryChange[] };

/** The sidebar is shared by startup, stream completion, handoff and live events. */
export function useConversationHistory(accountId: string | null) {
    const [history, setHistory] = useState<AiConversationDto[]>([]);
    const [pending] = useState(() => new Set<HistoryRead>());
    useEffect(() => () => pending.clear(), [accountId, pending]);
    const loadHistory = useCallback(async () => {
        if (!accountId) return;
        const request: HistoryRead = {};
        pending.add(request);
        let rows: AiConversationDto[];
        try {
            rows = await api<AiConversationDto[]>("/api/ai/conversations");
        } catch (error) {
            if (pending.delete(request)) throw error;
            return;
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
