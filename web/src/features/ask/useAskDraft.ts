import { useCallback, useEffect, useRef, useState } from "react";
import type {
    ContextEntry,
    ContextReference,
    ContextSelection,
} from "@shared/ai/context.ts";
import { api, json } from "../../lib/api.ts";
import { errorMessage } from "../../app/state.tsx";
import {
    useConversationDraft,
    type DraftReference,
} from "./useConversationDraft.ts";
import type { MentionedNoteItem } from "./NoteMentionPicker.tsx";

interface Scope {
    accountId: string | null;
    branchId: string | null;
    conversationId: string | null;
    spaceId: string | null;
    availableSpaces?: ReadonlyMap<string, string>;
    temporary: boolean;
    onNewDraft: () => void;
    inputRef: React.MutableRefObject<string>;
    replaceDraft: (text: string) => void;
}

// Only identifiers and selection boundaries may survive a restart. Never store previews or full quote text.
function identifiers(selection: ContextSelection): DraftReference[] {
    const refs: DraftReference[] = [];
    for (const ref of selection.references ?? []) {
        if (ref.type === "message")
            refs.push({
                messageId: ref.id,
                version: ref.version,
                start: ref.start,
                end: ref.end,
            });
        else
            refs.push({
                type: ref.type,
                id: ref.id,
                version: ref.version,
                start: ref.start,
                end: ref.end,
                versionId: ref.versionId,
                revision: ref.revision,
            });
    }
    for (const source of selection.sources ?? [])
        refs.push({
            type: "source",
            id: source.sourceId,
            revision: source.revision,
            versionId: source.versionId,
        });
    return refs;
}
function fromIdentifiers(refs: DraftReference[]): ContextSelection {
    const references: ContextReference[] = [];
    const selection: ContextSelection = { references };
    for (const ref of refs) {
        if ("messageId" in ref)
            references.push({
                type: "message",
                id: ref.messageId,
                version: ref.version,
                start: ref.start,
                end: ref.end,
            });
        else if (ref.type === "source") {
            if (!ref.versionId || ref.revision === undefined) continue;
            (selection.sources ??= []).push({
                sourceId: ref.id,
                versionId: ref.versionId,
                revision: ref.revision,
            });
        } else
            references.push({
                type: ref.type,
                id: ref.id,
                version: ref.version,
                start: ref.start,
                end: ref.end,
            });
    }
    return selection;
}
export function useAskDraft(scope: Scope) {
    const { conversationId, spaceId, accountId, inputRef, replaceDraft } =
        scope;
    const [selection, setSelection] = useState<ContextSelection>({});
    const [labels, setLabels] = useState<Map<string, string>>(new Map());
    const [referenceError, setReferenceError] = useState("");
    const [checking, setChecking] = useState(false);
    const missingBackground = useRef(false);
    const current = useRef(selection);
    const pending = useRef<AbortController | null>(null);
    const setReferences = useCallback((value: ContextSelection) => {
        pending.current?.abort();
        pending.current = null;
        current.current = value;
        setSelection(value);
        setChecking(false);
        setReferenceError("");
    }, []);
    const draft = useConversationDraft({
        ...scope,
        hasLocalBackground: () => !!current.current.background?.trim(),
        branchId:
            !conversationId && spaceId ? "space:" + spaceId : scope.branchId,
        validateReference: (ref) =>
            "messageId" in ref ||
            ref.type !== "source" ||
            Boolean(ref.versionId && ref.revision !== undefined),
        onRestore: (text, refs, limits) => {
            const { hadBackground, ...restrictions } = limits ?? {};
            replaceDraft(text);
            missingBackground.current = !!hadBackground;
            setLabels(new Map());
            setReferences({ ...fromIdentifiers(refs), ...restrictions });
        },
    });
    const { change } = draft;
    const update = useCallback(
        (value: ContextSelection, dismissBackground = false) => {
            const missing =
                missingBackground.current &&
                !dismissBackground &&
                !value.background?.trim();
            missingBackground.current = missing;
            setReferences(value);
            change(inputRef.current, identifiers(value), undefined, {
                mode: value.mode,
                reading: value.reading,
                omittedIds: value.omittedIds,
                excludeMemoryIds: value.excludeMemoryIds,
                skipSummary: value.skipSummary,
                excludeHistoricalImages: value.excludeHistoricalImages,
                hadBackground: missing || !!value.background?.trim(),
            });
        },
        [change, inputRef, setReferences],
    );
    // Account switching or a newer selection invalidates all outstanding titles, including cached labels.
    useEffect(() => {
        if (
            !accountId ||
            (!selection.references?.length && !selection.sources?.length)
        )
            return;
        const ctl = new AbortController();
        pending.current = ctl;
        setChecking(true);
        void api<ContextEntry[]>("/api/ai/context/references", {
            ...json("POST", {
                conversationId: conversationId ?? undefined,
                spaceId,
                context: {
                    references: selection.references,
                    sources: selection.sources,
                    excludeMemoryIds: selection.excludeMemoryIds,
                },
            }),
            signal: ctl.signal,
        })
            .then((entries) => {
                if (ctl.signal.aborted || pending.current !== ctl) return;
                setLabels(new Map(entries.map((r) => [r.id, r.title])));
                setReferenceError("");
                const refs = selection.references;
                if (
                    !refs?.some(
                        (r) => r.version === undefined && r.type === "document",
                    )
                )
                    return;
                const fixed = refs.map((ref, i) =>
                    ref.type === "document" && ref.version === undefined
                        ? { ...ref, version: entries[i].version }
                        : ref,
                );
                update({ ...selection, references: fixed });
            })
            .catch((error) => {
                if (ctl.signal.aborted) return;
                setLabels(new Map());
                setReferenceError(errorMessage(error));
            })
            .finally(() => {
                if (!ctl.signal.aborted) setChecking(false);
            });
        return () => ctl.abort();
    }, [accountId, conversationId, spaceId, selection, update]);
    const mentions: MentionedNoteItem[] = (selection.references ?? []).flatMap(
        (ref) =>
            ref.type === "document"
                ? [
                      {
                          id: ref.id,
                          version: ref.version,
                          start: ref.start,
                          end: ref.end,
                          displayTitle:
                              labels.get(ref.id) ??
                              (referenceError ? "引用不可用" : "文档引用"),
                      },
                  ]
                : [],
    );
    function withNotes(
        value: ContextSelection,
        items: readonly MentionedNoteItem[],
    ) {
        const other =
            value.references?.filter((r) => r.type !== "document") ?? [];
        setLabels(new Map(items.map((n) => [n.id, n.displayTitle])));
        const references: ContextReference[] = [
            ...other,
            ...items.map((n) => ({
                type: "document" as const,
                id: n.id,
                version: n.version,
                start: n.start,
                end: n.end,
            })),
        ];
        return { ...value, references };
    }
    const replace = (
        text: string,
        value: ContextSelection,
        notes?: readonly MentionedNoteItem[],
        newDraft = false,
    ) => {
        replaceDraft(text);
        update(notes ? withNotes(value, notes) : value, newDraft);
    };
    const onDraftChange = useCallback(
        (text: string) => {
            if (text === inputRef.current) return;
            inputRef.current = text;
            change(text);
        },
        [inputRef, change],
    );
    return {
        draft,
        getSelection: () => current.current,
        selection,
        checking,
        missingBackground: missingBackground.current,
        dismissBackground: () => update(current.current, true),
        referenceError,
        update,
        replace,
        onDraftChange,
        mentions,
        changeMentions: (items: MentionedNoteItem[]) =>
            update(withNotes(current.current, items)),
    };
}
