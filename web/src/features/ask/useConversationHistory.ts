import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../lib/api.ts";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import type { AiConversationDto } from "./types.ts";

type HistoryChange = (rows: AiConversationDto[]) => AiConversationDto[];
type HistoryRead = { version: number; changes?: HistoryChange[] };

export type ConversationEdit =
    | { closed: false }
    | { title: string }
    | { systemInstruction: string | null; expectedRevision: number };

// A revision-changing PATCH also observes prior manual renames. Carry that
// title forward before its delayed receipt becomes older than this revision.
// A newer or tied local rename still wins over the snapshot.
export function conversationRevision(row: AiConversationDto, result: AiConversationDto) {
    return {
        revision: result.revision,
        ...((row.interaction || result.interaction) && { interaction: result.interaction }),
        systemInstruction: result.systemInstruction,
        updatedAt: Math.max(row.updatedAt, result.updatedAt),
        ...(result.titleManual && result.updatedAt > row.updatedAt && {
            title: result.title, titleManual: true,
        }),
    };
}

// PATCH returns a full DTO, but unrelated fields can already be stale by
// the time the response arrives or is replayed over a pending sidebar read.
export function conversationEdit(
    patch: ConversationEdit,
    result: AiConversationDto,
    original: AiConversationDto | undefined,
) {
    return (row: AiConversationDto): AiConversationDto => {
        if (row.id !== result.id) return row;
        // Closing only writes closedAt, not updatedAt or revision. Reopen
        // the observed closure, never a subsequent one from another window.
        if ("closed" in patch) {
            if (row.closedAt == null || row.closedAt > (original?.closedAt ?? 0)) return row;
            return { ...row, closedAt: result.closedAt };
        }
        if ("title" in patch) {
            // Renames advance updatedAt but not revision. A newer branch
            // can also advance updatedAt without changing the old title.
            const changed = row.title !== original?.title || !original?.titleManual;
            if (
                row.titleManual && row.title !== result.title &&
                (row.updatedAt > result.updatedAt ||
                    (row.revision ?? 0) > (result.revision ?? 0) ||
                    (changed && row.updatedAt === result.updatedAt))
            ) return row;
            return {
                ...row, title: result.title, titleManual: result.titleManual,
                updatedAt: Math.max(row.updatedAt, result.updatedAt),
            };
        }
        if ((row.revision ?? 0) > (result.revision ?? 0)) return row;
        return { ...row, ...conversationRevision(row, result) };
    };
}

/** The sidebar is shared by startup, stream completion, handoff and live events. */
export function useConversationHistory(accountId: string | null, onLoaded?: () => void) {
    const loaded = useCommittedRef(onLoaded);
    const version = useRef(0);
    const reported = useRef(0);
    const [history, setHistory] = useState<AiConversationDto[]>([]);
    const [pending] = useState(() => new Set<HistoryRead>());
    const latestReportable = useRef<HistoryRead | null>(null);
    useEffect(() => () => pending.clear(), [accountId, pending]);
    const loadHistory = useCallback(async (mode: "report" | "silent" = "report") => {
        if (!accountId) return;
        const request: HistoryRead = { version: ++version.current };
        const resolve = loaded.current;
        pending.add(request);
        if (mode === "report") latestReportable.current = request;
        let rows: AiConversationDto[];
        try {
            rows = await api<AiConversationDto[]>("/api/ai/conversations");
        } catch (error) {
            // Silent reads can supersede visible failures only by succeeding.
            if (!pending.delete(request)) return;
            if (mode === "silent") throw error;
            if (latestReportable.current === request) {
                reported.current = request.version;
                throw error;
            }
            return;
        } finally {
            if (latestReportable.current === request) latestReportable.current = null;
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
        if (request.version > reported.current) resolve?.();
    }, [accountId, pending, loaded]);
    const updateHistory = useCallback((change: HistoryChange) => {
        // Replay local edits on older snapshots without losing other rows.
        for (const read of pending) (read.changes ??= []).push(change);
        setHistory(change);
    }, [pending]);
    return { history, loadHistory, updateHistory };
}
