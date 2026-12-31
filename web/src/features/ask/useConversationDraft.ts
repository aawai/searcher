import { createRandomId } from "../../lib/random-id.ts";
import {
    useCallback,
    useLayoutEffect,
    useReducer,
    useRef,
    useState,
} from "react";
import {
    DraftStore,
    scopeKey,
    type DraftRecord,
    type DraftLimits,
    type DraftReference,
    type DraftScope,
} from "./draft-store.ts";
export type { DraftReference } from "./draft-store.ts";
interface Options {
    accountId: string | null;
    conversationId: string | null;
    branchId: string | null;
    temporary: boolean;
    onRestore: (
        text: string,
        refs: DraftReference[],
        limits?: DraftLimits,
    ) => void;
    validateReference: (ref: DraftReference) => boolean;
    requestDraftSwitch?: (proceed: () => void) => void;
    onNewDraft?: () => void;
    captureContext?: () => () => void;
    hasLocalBackground?: () => boolean;
    availableSpaces?: ReadonlyMap<string, string>;
}
interface Editor {
    store: DraftStore;
    scope: DraftScope;
    temporary: boolean;
    record?: DraftRecord;
    pending?: DraftRecord;
    detachedContexts?: WeakMap<DraftRecord, () => void>;
    attachmentCount: number;
    cleared?: { record: DraftRecord; restoreContext?: () => void };
    superseded?: "edit" | "move";
    missing: boolean;
    invalid: boolean;
}
function matches(record: DraftRecord, scope: DraftScope) {
    return scopeKey(record.scope) === scopeKey(scope);
}
export function useConversationDraft(options: Options) {
    const { accountId, conversationId, branchId, temporary } = options;
    const callbacks = useRef(options);
    const editor = useRef<Editor | null>(null);
    const owner = useRef<DraftStore | null>(null);
    // Only the initiating editor may follow an accepted image. The first read
    // can expose the empty conversation before its image message exists.
    const imageMoves = useRef(new Map<string | null, string | null>());
    const followImage = useCallback((target: string | null, leaf: string | null) => {
        const source = editor.current;
        if (!source || (target && source.scope.conversationId && source.scope.conversationId !== target)) return;
        imageMoves.current.set(leaf, target);
    }, []);
    const [newId, setNewId] = useState(() => createRandomId());
    const [resetId, resetComposer] = useReducer((n: number) => n + 1, 0);
    const [, refresh] = useReducer((n: number) => n + 1, 0);
    useLayoutEffect(() => {
        callbacks.current = options;
    });
    const restore = useCallback((e: Editor, record?: DraftRecord) => {
        e.cleared = undefined;
        e.superseded = undefined;
        e.missing = !!record?.attachments;
        e.attachmentCount = 0;
        const refs =
            record?.refs.filter(callbacks.current.validateReference) ?? [];
        e.invalid = refs.length !== (record?.refs.length ?? 0);
        e.record =
            record && e.invalid
                ? e.store.save(e.scope, e.temporary, record, {
                      ...record,
                      refs,
                  })
                : record;
        callbacks.current.onRestore(record?.text ?? "", refs, record?.limits);
        if (record && !e.invalid) {
            e.detachedContexts?.get(record)?.();
            e.detachedContexts?.delete(record);
        }
        refresh();
    }, []);
    useLayoutEffect(() => {
        if (!accountId) {
            callbacks.current.onRestore("", [], undefined);
            return;
        }
        const store = new DraftStore(accountId);
        owner.current = store;
        const disconnect = store.connect(() => {
            const e = editor.current;
            if (e?.superseded === "edit" && e.record && store.active &&
                !store.hasConflict(e.scope, e.temporary) && store.get(e.record.revision) &&
                !store.persisted(e.record)) {
                // Another window sent or cleared the successor. The retained
                // predecessor must not silently become sendable again.
                store.remove(e.record);
            }
            if (
                e &&
                (!store.active ||
                    (!e.temporary &&
                        e.record &&
                        !store.get(e.record.revision)))
            ) {
                const records = store.list();
                const local = e.record;
                const successor = local && records.find((r) => r.replaces === local.revision);
                if (
                    local && successor &&
                    ((local.attachments && !e.missing) ||
                        (callbacks.current.hasLocalBackground?.() ?? local.limits?.hadBackground))
                ) {
                    // A move forks the draft: keep this editor in its original
                    // space without resolving or deleting the independent copy
                    // as if it were another version of this branch.
                    store.retainLocal(local);
                    e.superseded = matches(successor, e.scope) ? "edit" : "move";
                    refresh();
                    return;
                }
                resetComposer();
                restore(e, records.find((r) => matches(r, e.scope)));
            } else refresh();
        });
        return () => {
            disconnect();
            owner.current = null;
            imageMoves.current.clear();
            editor.current = null;
        };
    }, [accountId, restore]);
    useLayoutEffect(() => {
        const store = owner.current;
        if (!store) return;
        const scope = { conversationId, newId, branchId };
        const last = editor.current;
        if (
            last &&
            last.temporary === temporary &&
            scopeKey(last.scope) === scopeKey(scope)
        )
            return;
        const moves = imageMoves.current;
        const atResult = moves.get(branchId) === conversationId;
        const atQueue = !!conversationId && !last?.scope.conversationId && !branchId &&
            Array.from(moves.values()).includes(conversationId);
        if (last && last.store === store && store.active && last.scope.newId === newId &&
            last.temporary === temporary && !last.pending && !last.superseded && (atResult || atQueue)) {
            if (atResult) moves.delete(branchId);
            last.scope = scope;
            if (last.record) last.record = store.save(scope, temporary, last.record, last.record);
            last.cleared = undefined;
            // Keep local files and private one-turn text in the same editor. A
            // normal restore would only have the persisted “needs reselect” flags.
            refresh();
            return;
        }
        moves.clear();
        if (last) resetComposer();
        const e: Editor = {
            scope,
            store,
            temporary,
            attachmentCount: 0,
            missing: false,
            invalid: false,
        };
        editor.current = e;
        const migrated =
            last &&
            last.temporary !== temporary &&
            (scopeKey(last.scope) === scopeKey(scope) ||
                (conversationId === null &&
                    last.scope.conversationId === null &&
                    last.scope.newId === newId))
                ? last.record
                : undefined;
        if (
            temporary &&
            (!last?.temporary || last.scope.conversationId !== conversationId)
        )
            store.forget(scope, true, true);
        if (migrated) {
            store.remove(migrated, last!.temporary);
            restore(e, store.save(scope, temporary, undefined, migrated));
        } else
            restore(
                e,
                store.list(temporary).find((r) => matches(r, scope)),
            );
    }, [accountId, branchId, conversationId, newId, temporary, restore]);
    const change = useCallback(
        (
            text: string,
            refs?: DraftReference[],
            attachmentCount?: number,
            limits?: DraftLimits,
        ) => {
            const e = editor.current;
            if (!e || e.store.accountId !== accountId || !e.store.active)
                return;
            const old = e.record;
            const attachments =
                attachmentCount === undefined
                    ? !!old?.attachments
                    : attachmentCount > 0;
            // A submission detaches its files. Any nonempty publication while
            // that revision is pending belongs to the next draft, even at equal count.
            const countChanged = attachmentCount !== undefined && (
                attachmentCount !== e.attachmentCount || (attachmentCount > 0 && !!old && old === e.pending)
            );
            if (attachmentCount !== undefined) e.attachmentCount = attachmentCount;
            const reselected = e.missing && attachmentCount !== undefined;
            if (reselected) e.missing = false;
            if (refs) e.invalid = false;
            if (
                text === (old?.text ?? "") &&
                !refs &&
                !countChanged &&
                attachments === !!old?.attachments
            ) {
                if (reselected) refresh();
                return;
            }
            e.cleared = undefined;
            const failed = e.store.failed;
            const protectedBefore = e.store.protectedDrafts;
            // A subsequent edit must not overwrite an unacknowledged submission.
            const previous = old === e.pending ? undefined : old;
            e.record = e.store.save(e.scope, e.temporary, previous, {
                text,
                refs: refs ?? old?.refs ?? [],
                limits: refs ? limits : old?.limits,
                attachments,
            });
            if (!e.store.active) return;
            if (
                !old ||
                !e.record ||
                failed !== e.store.failed ||
                protectedBefore !== e.store.protectedDrafts ||
                refs ||
                attachmentCount !== undefined ||
                e.store.hasConflict(e.scope, e.temporary)
            )
                refresh();
        },
        [accountId, restore],
    );
    const attachments = useCallback(
        (count: number) => {
            const e = editor.current;
            if (!e || (!count && e.missing)) return;
            change(e.record?.text ?? "", undefined, count);
        },
        [change],
    );
    const getVersion = useCallback((): unknown => editor.current?.record, []);
    const capture = useCallback((ownsComposer?: () => boolean) => {
        const e = editor.current;
        const record = e?.record;
        const privateContext = record && callbacks.current.hasLocalBackground?.()
            ? callbacks.current.captureContext?.() : undefined;
        if (e && record) {
            e.pending = record;
            refresh();
        }
        return (accepted = true) => {
            if (!record || !e || e.pending !== record) return;
            e.pending = undefined;
            if (!e.store.active || (owner.current && owner.current !== e.store)) return;
            if (!accepted) {
                if (editor.current !== e) return;
                if (e.record !== record || ownsComposer?.() === false) {
                    // Keep one-turn data only while this editor can still pick the old version.
                    if (privateContext) (e.detachedContexts ??= new WeakMap()).set(record, privateContext);
                    // A replacement file may not have published its own revision yet.
                    if (e.record === record) restore(e);
                    else refresh();
                    return;
                }
                if (record.attachments) {
                    e.missing = true;
                    e.attachmentCount = 0;
                }
                refresh();
                return;
            }
            e.store.remove(record, e.temporary);
            if (owner.current !== e.store) return;
            const current = editor.current;
            if (current?.record?.revision === record.revision) restore(current);
            else refresh();
        };
    }, [restore]);
    // A deletion can finish after navigation or unmount.
    const store = owner.current?.accountId === accountId ? owner.current : null;
    const forget = useCallback(
        (id: string) => {
            if (!store) return;
            store.forget(
                { conversationId: id, newId: "", branchId: null },
                true,
            );
            const e = editor.current;
            if (e?.store !== store) return;
            if (e.scope.conversationId === id) restore(e);
            else refresh();
        },
        [store, restore],
    );
    const switchDraft = useCallback((id: string) => {
        imageMoves.current.clear();
        callbacks.current.onNewDraft?.();
        setNewId(id);
    }, []);
    const newDraft = useCallback(
        () => switchDraft(createRandomId()),
        [switchDraft],
    );
    const hasDrafts = useCallback(
        () => owner.current?.hasDrafts() ?? false,
        [],
    );
    const e = editor.current;
    const records =
        e && e.store.accountId === accountId && e.temporary === temporary
            ? e.store.list(temporary)
            : [];
    const versions = records.filter((r) => e && matches(r, e.scope));
    const cleared = e?.cleared;
    useLayoutEffect(() => {
        if (!e || !cleared) return;
        const timer = window.setTimeout(() => {
            if (e.cleared !== cleared) return;
            e.cleared = undefined;
            refresh();
        }, 15000);
        return () => window.clearTimeout(timer);
    }, [e, cleared]);
    function orphanedSpace(record: DraftRecord) {
        const branch = record.scope.branchId;
        return branchId === null && branch?.startsWith("space:") &&
            options.availableSpaces && !options.availableSpaces.has(branch.slice(6));
    }
    const alternatives = records.filter(
        (r) =>
            r.scope.conversationId === null &&
            ((r.scope.newId !== newId && r.scope.branchId === branchId) || orphanedSpace(r)),
    );
    function choose(record: DraftRecord) {
        if (
            !e ||
            e !== editor.current ||
            !e.store.get(record.revision, temporary)
        )
            return;
        if (!matches(record, e.scope)) {
            const proceed = () => {
                if (editor.current !== e || !e.store.active || !e.store.get(record.revision, temporary)) return;
                if (orphanedSpace(record)) makeIndependent(record);
                else switchDraft(record.scope.newId);
            };
            const request = callbacks.current.requestDraftSwitch;
            if (request) request(proceed);
            else proceed();
            return;
        }
        // Choosing one version deletes the others, including a detached submission.
        if (e.pending) return;
        const keepingCurrent = record.revision === e.record?.revision;
        if (keepingCurrent && e.superseded && !e.store.persisted(record)) {
            const saved = e.store.save(e.scope, temporary, record, record);
            if (!saved) return;
            e.record = saved;
            if (!e.store.persisted(saved)) {
                refresh();
                return;
            }
        }
        e.superseded = undefined;
        for (const other of versions)
            if (other.revision !== record.revision)
                e.store.remove(other, temporary);
        if (!keepingCurrent) {
            resetComposer();
            restore(e, record);
        } else refresh();
    }
    function makeIndependent(original = e?.record) {
        if (!e || e !== editor.current || !e.store.active || conversationId) return;
        const id = createRandomId();
        if (original) {
            // Move through the normal successor path: protected records move
            // in memory, failed writes keep their disk predecessor for recovery.
            e.store.save(
                { conversationId: null, branchId: null, newId: id },
                temporary,
                original,
                original,
            );
        }
        switchDraft(id);
    }
    return {
        makeIndependent: () => makeIndependent(),
        orphanedSpace,
        get hasMemoryDrafts() {
            return owner.current?.hasMemoryDrafts ?? false;
        },
        revoked: !!e && !e.store.active,
        superseded: !!e?.superseded && versions.length > 1,
        identity: JSON.stringify([accountId, temporary, scopeKey({ conversationId, branchId, newId }), resetId]),
        // Switching to temporary mode may also remove the space branch.
        imageDraftIdentity: JSON.stringify([accountId, newId]),
        composerKey: resetId,
        followImage,
        newDraft,
        change,
        attachments,
        getVersion,
        capture,
        forget,
        hasDrafts,
        choose,
        temporary,
        versions,
        alternatives: conversationId === null ? alternatives : [],
        failed:
            !!e && (e.store.failed || e.store.protectedDrafts) && !temporary,
        protectedDrafts: e?.store.protectedDrafts,
        missing: e?.missing,
        invalid: e?.invalid,
        get current() {
            return e?.record;
        },
        pending: !!e?.pending,
        clear: () => {
            if (!e || e !== editor.current || !e.store.active || !e.record ||
                e.pending || e.store.hasConflict(e.scope, e.temporary)) return;
            const snapshot = { record: e.record, restoreContext: callbacks.current.captureContext?.() };
            e.store.remove(e.record, e.temporary);
            resetComposer();
            restore(e);
            e.cleared = snapshot;
        },
        canUndoClear: !!cleared && !!store?.active && e?.store === store && !versions.length,
        undoClear: () => {
            if (!e || !cleared || e !== editor.current || e.cleared !== cleared ||
                e.record || !e.store.active || e.store.list(e.temporary).some((r) => matches(r, e.scope))) return;
            const saved = e.store.save(e.scope, e.temporary, undefined, cleared.record);
            if (!saved) return;
            restore(e, saved);
            if (!e.invalid) cleared.restoreContext?.();
        },
        dismissMissing: () => change(e?.record?.text ?? "", undefined, 0),
    };
}
