import { useCallback, useEffect, useRef, useState } from "react";
import type {
    ContextEntry,
    ContextReference,
    ContextSelection,
} from "@shared/ai/context.ts";
import { api, json } from "../../lib/api.ts";
import { errorMessage, useOptionalAppState } from "../../app/state.tsx";
import { validDocumentRange } from "./draft-store.ts";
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
    resourceEpoch?: number;
    temporary: boolean;
    requestDraftSwitch?: (proceed: () => void) => void;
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
    const session = useOptionalAppState()?.authSession;
    const [selection, setSelection] = useState<ContextSelection>({});
    const [labels, setLabels] = useState<Map<string, string>>(new Map());
    const [entries, setEntries] = useState<ContextEntry[]>([]);
    const [referenceError, setReferenceError] = useState("");
    const [checking, setChecking] = useState(false);
    const missingBackground = useRef(false);
    const current = useRef(selection);
    const pending = useRef<AbortController | null>(null);
    const setReferences = useCallback((value: ContextSelection) => {
        if (current.current === value) return;
        pending.current?.abort();
        pending.current = null;
        current.current = value;
        setSelection(value);
        setEntries([]);
        setChecking(Boolean(value.references?.length || value.sources?.length || value.excerptMessageIds?.length));
        setReferenceError("");
    }, []);
    const draft = useConversationDraft({
        ...scope,
        captureContext: () => {
            // Keep one-turn text and reference policies in memory only. Restoring
            // through setReferences also rechecks permissions and document ranges.
            const snapshot = current.current;
            const missing = missingBackground.current;
            return () => {
                missingBackground.current = missing;
                setReferences(snapshot);
            };
        },
        hasLocalBackground: () => !!current.current.background?.trim() || !!current.current.excerptBackground,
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
                !value.background?.trim() && !value.excerptBackground;
            missingBackground.current = missing;
            setReferences(value);
            change(inputRef.current, identifiers(value), undefined, {
                mode: value.mode,
                reading: value.reading,
                omittedIds: value.omittedIds,
                excerptMessageIds: value.excerptMessageIds,
                excludeMemoryIds: value.excludeMemoryIds,
                skipSummary: value.skipSummary,
                excludeHistoricalImages: value.excludeHistoricalImages,
                hadBackground: missing || !!value.background?.trim() || !!value.excerptBackground,
            });
        },
        [change, inputRef, setReferences],
    );
    // Account switching or a newer selection invalidates all outstanding titles, including cached labels.
    useEffect(() => {
        if (
            !accountId ||
            (!selection.references?.length && !selection.sources?.length && !selection.excerptMessageIds?.length)
        )
            return;
        setEntries([]);
        const documents = selection.references?.filter((r) => r.type === "document");
        const ctl = new AbortController();
        const invalidate = () => {
            if (ctl.signal.aborted) return;
            ctl.abort();
            setLabels(new Map());
            setEntries([]);
            setChecking(false);
            setReferenceError("文档已更改或不可用，请移除引用或重新选择。");
        };
        if (
            (session && !session.isCurrent()) ||
            documents?.some((ref) => !validDocumentRange(ref))
        ) {
            invalidate();
            return;
        }
        const events = documents?.length ? session?.documentEvents : undefined;
        const stopUpdates = events?.subscribeAll((event) => {
            if (documents?.some((r) => r.id === event.documentId &&
                (event.restricted || event.version !== r.version))) invalidate();
        });
        const stopLocks = events?.subscribeLock(({ documentId }) => {
            if (!documentId || documents?.some((r) => r.id === documentId))
                invalidate();
        });
        pending.current = ctl;
        setChecking(true);
        void api<ContextEntry[]>("/api/ai/context/references", {
            ...json("POST", {
                conversationId: conversationId ?? undefined,
                spaceId,
                context: {
                    references: selection.references,
                    sources: selection.sources,
                    excerptMessageIds: selection.excerptMessageIds,
                    omittedIds: selection.omittedIds,
                    excludeMemoryIds: selection.excludeMemoryIds,
                },
            }),
            expectedUserId: accountId,
            signal: ctl.signal,
        })
            .then((entries) => {
                if (ctl.signal.aborted || pending.current !== ctl) return;
                if (session && !session.isCurrent()) return invalidate();
                if (documents?.some((ref) => ref.start !== undefined &&
                    !entries.some((entry) =>
                        entry.type === "document" && entry.id === ref.id &&
                        entry.version === ref.version &&
                        entry.start === ref.start && entry.end === ref.end
                    ))) return invalidate();
                setEntries(entries);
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
        return () => {
            ctl.abort();
            stopUpdates?.();
            stopLocks?.();
        };
    }, [accountId, conversationId, spaceId, selection, update, session, scope.resourceEpoch]);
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
        entries,
        update,
        replace,
        onDraftChange,
        mentions,
        changeMentions: (items: MentionedNoteItem[]) =>
            update(withNotes(current.current, items)),
    };
}
