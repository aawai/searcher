import { useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { ConversationInteraction, ToolsConfig } from "@shared/ai/types.ts";
import { errorMessage } from "../../app/state.tsx";
import { api, json } from "../../lib/api.ts";
import { conversationRevision } from "./useConversationHistory.ts";
import { conversationUrl } from "./useConversationView.ts";
import type { AiConversationDto, ConversationFullData } from "./types.ts";

const automatic: ConversationInteraction = { modelPk: null };
const keys = ["documents", "apps", "webSearch", "images"] as const;

interface Pending {
    id: string;
    base: ConversationInteraction;
    value: ConversationInteraction;
    error?: string;
}

const toolNames = { documents: "文档检索", apps: "应用检索", webSearch: "联网搜索", images: "建议生图" };

// A retry applies only this editor's intent, never a stale copy of unrelated fields.
function rebase({ base, value }: Pending, latest: ConversationInteraction) {
    const next = { ...latest };
    const conflicts: string[] = [];
    if (value.modelPk !== base.modelPk) {
        if (latest.modelPk !== base.modelPk && latest.modelPk !== value.modelPk) conflicts.push("对话模型");
        next.modelPk = value.modelPk;
    }
    const tools = { ...latest.tools };
    for (const key of keys) {
        const before = base.tools?.[key];
        const edited = value.tools?.[key];
        if (before === edited) continue;
        if (tools[key] !== before && tools[key] !== edited) conflicts.push(toolNames[key]);
        if (edited === undefined) delete tools[key];
        else tools[key] = edited;
    }
    if (Object.keys(tools).length) next.tools = tools;
    else delete next.tools;
    return { next, conflicts };
}

/** Draft and temporary choices never enter account defaults or browser storage. */
export function useConversationInteraction(
    row: AiConversationDto | undefined,
    setData: Dispatch<SetStateAction<ConversationFullData | null>>,
    defaults: ToolsConfig | undefined,
    writable: boolean,
    owner: string | null,
) {
    const [local, setLocal] = useState<ConversationInteraction>();
    const adopted = useRef<string | undefined>(undefined);
    const [pending, setPending] = useState<Pending>();
    const operation = useRef<Pending | undefined>(undefined);
    const persistent = !!row?.historyEnabled && writable;
    const active = persistent && pending?.id === row.id ? pending : undefined;
    const saved = row?.interaction;
    const retry = active?.error ? rebase(active, saved ?? {}) : undefined;
    const value = persistent ? retry?.next ?? active?.value ?? saved ?? {}
        : local ?? saved ?? (row?.historyEnabled ? {} : automatic);
    const tools = { ...defaults, ...value.tools };

    function reset() {
        adopted.current = undefined;
        operation.current = undefined;
        setPending(undefined);
        setLocal(undefined);
    }
    // Only an accepted first send may bind the current draft to a conversation.
    function adopt(id: string) {
        adopted.current = id;
        if (!writable) setLocal(current => current ?? automatic);
    }
    const last = useRef(row);
    useLayoutEffect(() => {
        const previous = last.current;
        last.current = row;
        if (previous?.id !== row?.id || previous?.historyEnabled !== row?.historyEnabled) {
            if (previous || adopted.current !== row?.id) reset();
            adopted.current = undefined;
        } else if (!writable && operation.current) reset();
    }, [row, writable]);
    useLayoutEffect(() => () => { operation.current = undefined; }, [owner]);

    async function change(next: ConversationInteraction) {
        if (!persistent) {
            setLocal(next);
            return;
        }
        if (operation.current) return;
        const edit = { id: row.id, base: saved ?? {}, value: next };
        operation.current = edit;
        setPending(edit);
        try {
            const result = await api<AiConversationDto>(conversationUrl(row.id), {
                ...json("PATCH", { interaction: next, expectedRevision: row.revision ?? 0 }),
                expectedUserId: owner ?? undefined,
            });
            if (operation.current !== edit) return;
            setData((current) => {
                const saved = current?.conversation;
                if (!saved || saved.id !== row.id || !saved.historyEnabled ||
                    (saved.revision ?? 0) > (result.revision ?? 0)) return current;
                return { ...current, conversation: { ...saved, ...conversationRevision(saved, result) } };
            });
            setPending(undefined);
        } catch (error) {
            if (operation.current === edit) setPending({ ...edit, error: errorMessage(error) });
        } finally {
            if (operation.current === edit) operation.current = undefined;
        }
    }
    function changeTools(next: ToolsConfig, shown: ToolsConfig = tools) {
        const overrides = { ...value.tools };
        for (const key of keys) {
            if (Boolean(next[key]) !== Boolean(shown[key])) overrides[key] = Boolean(next[key]);
        }
        void change({ ...value, tools: overrides });
    }
    return {
        value, tools, change, changeTools, reset, adopt,
        saving: !!active && !active.error,
        error: active?.error,
        conflicts: retry?.conflicts.join("、"),
        discard: () => setPending(undefined),
        retry: () => retry && void change(retry.next),
        inherit: () => void change({ ...value, tools: undefined }),
    };
}
