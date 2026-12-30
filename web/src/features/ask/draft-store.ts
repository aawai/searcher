import {
    deviceKey,
    draftGeneration,
    draftEpoch,
    resumeDraftEpoch,
    hasDepartingGeneration,
    ownerPrefix,
    epochKey,
    draftKeys,
    draftSessions,
} from "../../app/session-drafts.ts";
import type { AnswerMode, ReadingMode } from "@shared/ai/context.ts";
import { createRandomId } from "../../lib/random-id.ts";
export type DraftReference =
    | { messageId: string; version?: number; start?: number; end?: number }
    | {
          type: "document" | "source" | "conversation";
          id: string;
          version?: number;
          versionId?: string;
          revision?: number;
          start?: number;
          end?: number;
      };

export type DraftScope = {
    conversationId: string | null;
    newId: string;
    branchId: string | null;
};
// Only narrowing choices and identifiers survive. A missing background must be acknowledged.
export type DraftLimits = {
    mode?: AnswerMode;
    reading?: ReadingMode;
    omittedIds?: string[];
    excerptMessageIds?: string[];
    excludeMemoryIds?: string[];
    skipSummary?: boolean;
    excludeHistoricalImages?: boolean;
    hadBackground?: boolean;
};
export type DraftBody = {
    limits?: DraftLimits;
    text: string;
    refs: DraftReference[];
    attachments: boolean;
};
export type DraftRecord = DraftBody & {
    replaces?: string;
    revision: string;
    scope: DraftScope;
    savedAt: number;
};
// Credentials in composer text must not be serialized even when pasted without a settings object.
const credential =
    /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----|\b(?:sk-|AIza|gh[pousr]_|xox[baprs]-)\S{8,}|\b(?:bearer\s+|(?:api[_-]?key|access[_-]?token|password)\s*['"]?\s*[:=]\s*['"]?)\S+/i;
const idOk = (id: unknown): id is string =>
    typeof id === "string" && /^[a-zA-Z0-9_.:-]{1,200}$/.test(id);
const offset = (v: unknown): v is number =>
    typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

// A partial or unversioned selection must never become a whole-document grant.
export function validDocumentRange(ref: {
    version?: number;
    start?: number;
    end?: number;
}) {
    if (ref.start === undefined && ref.end === undefined) return true;
    return offset(ref.version) && ref.version > 0 &&
        offset(ref.start) && offset(ref.end) && ref.start < ref.end;
}

function safeLimits(value?: DraftLimits): DraftLimits | undefined {
    if (!value) return;
    const limits: DraftLimits = {};
    if (value.mode === "strict" || value.mode === "combined")
        limits.mode = value.mode;
    if (
        value.reading === "analyze" ||
        value.reading === "full" ||
        value.reading === "relevant"
    )
        limits.reading = value.reading;
    for (const field of ["omittedIds", "excludeMemoryIds", "excerptMessageIds"] as const) {
        const ids = value[field];
        if (Array.isArray(ids) && ids.length) limits[field] = ids.filter(idOk);
    }
    if (value.skipSummary === true) limits.skipSummary = true;
    if (value.excludeHistoricalImages === true)
        limits.excludeHistoricalImages = true;
    // Rendered text is never persisted. A restored origin alone is not the selection.
    if (value.hadBackground === true || limits.excerptMessageIds?.length)
        limits.hadBackground = value.hadBackground !== false;
    return Object.keys(limits).length ? limits : undefined;
}

// Construct rather than spread: callers may also hold quoted text, files and credentials.
export function safeReferences(
    refs: readonly DraftReference[],
): DraftReference[] {
    const result: DraftReference[] = [];
    for (const ref of refs) {
        if (!ref || typeof ref !== "object") continue;
        if ("messageId" in ref) {
            if (
                !idOk(ref.messageId) ||
                (ref.version !== undefined && !offset(ref.version))
            )
                continue;
            const version =
                ref.version === undefined ? {} : { version: ref.version };
            if (ref.start === undefined && ref.end === undefined)
                result.push({ messageId: ref.messageId, ...version });
            else if (
                offset(ref.start) &&
                offset(ref.end) &&
                ref.start < ref.end
            )
                result.push({
                    messageId: ref.messageId,
                    ...version,
                    start: ref.start,
                    end: ref.end,
                });
        } else if (
            ["document", "source", "conversation"].includes(ref.type) &&
            idOk(ref.id) &&
            (ref.type !== "document" || validDocumentRange(ref)) &&
            (ref.version === undefined || offset(ref.version))
        ) {
            result.push({
                type: ref.type,
                id: ref.id,
                ...(ref.version === undefined ? {} : { version: ref.version }),
                ...(ref.type === "source" &&
                idOk(ref.versionId) &&
                offset(ref.revision)
                    ? { versionId: ref.versionId, revision: ref.revision }
                    : {}),
                ...(ref.type === "document" && ref.start !== undefined
                    ? { start: ref.start, end: ref.end }
                    : {}),
            });
        }
    }
    return result;
}

export function scopeKey(scope: DraftScope) {
    return (
        (scope.conversationId === null
            ? "n:" + encodeURIComponent(scope.newId)
            : "c:" + encodeURIComponent(scope.conversationId)) +
        ":" +
        encodeURIComponent(scope.branchId ?? "") +
        ":"
    );
}
function parseRecord(raw: string, key: string) {
    const r: DraftRecord = JSON.parse(raw);
    if (
        !r?.scope ||
        !idOk(r.revision) ||
        typeof r.text !== "string" ||
        !Array.isArray(r.refs) ||
        !offset(r.savedAt) ||
        typeof r.attachments !== "boolean" ||
        !(r.scope.conversationId === null
            ? idOk(r.scope.newId)
            : idOk(r.scope.conversationId)) ||
        !(r.scope.branchId === null || idOk(r.scope.branchId)) ||
        scopeKey(r.scope) + r.revision !== key
    )
        return null;
    r.refs = safeReferences(r.refs);
    r.limits = safeLimits(r.limits);
    return r;
}

// An immutable key per revision avoids read/modify/write races across browser tabs.
// A writer removes only its own observed predecessor, never a concurrent descendant.
export class DraftStore {
    private storage: Storage | null = null;
    private dataPrefix = "";
    epoch: string | null = null;
    private records = new Map<string, DraftRecord>();
    private transient = new Map<string, DraftRecord>();
    private protectedRevisions = new Set<string>();
    // Failed successors replace their predecessor in memory, not on disk.
    private recoveryKeys = new Map<string, string | undefined>();
    get hasMemoryDrafts() {
        return this.transient.size > 0 || this.protectedDrafts || this.recoveryKeys.size > 0;
    }
    get protectedDrafts() {
        return this.protectedRevisions.size > 0;
    }
    private revoked = false;
    private notify?: () => void;
    failed = false;
    constructor(readonly accountId: string) {}
    connect(notify: () => void) {
        this.notify = notify;
        draftSessions.add(this);
        try {
            const storage = window.localStorage;
            let device = storage.getItem(deviceKey);
            if (!device) {
                device = createRandomId();
                storage.setItem(deviceKey, device);
            }
            this.epoch = resumeDraftEpoch(storage, this.accountId);
            this.dataPrefix =
                ownerPrefix(this.accountId) + "data:" + device + ":";
            this.storage = storage;
            this.reload();
        } catch {
            this.failed = true;
        }
        const sync = (event: StorageEvent) => {
            if (
                event.key !== null &&
                !event.key.startsWith(ownerPrefix(this.accountId))
            )
                return;
            if (!event.key || event.key === epochKey(this.accountId)) {
                if (event.newValue && event.newValue === this.epoch) return;
                return this.invalidate();
            }
            if (event.key.startsWith(this.dataPrefix) && this.active) {
                const suffix = event.key.slice(this.dataPrefix.length);
                const revision = suffix.slice(suffix.lastIndexOf(":") + 1);
                if (event.newValue === null) this.records.delete(revision);
                else if (revision.startsWith(draftGeneration(this.epoch))) {
                    try {
                        const record = parseRecord(event.newValue, suffix);
                        if (record) this.records.set(revision, record);
                    } catch {
                        this.records.delete(revision);
                    }
                }
            } else return;
            notify();
        };
        window.addEventListener("storage", sync);
        return () => {
            this.notify = undefined;
            draftSessions.delete(this);
            window.removeEventListener("storage", sync);
        };
    }
    // Browsers do not send storage events to the same document.
    dropStoredKey(key: string) {
        if (!key.startsWith(this.dataPrefix)) return;
        const revision = key.slice(key.lastIndexOf(":") + 1);
        if (this.records.delete(revision)) this.notify?.();
    }
    invalidate() {
        if (this.revoked) return;
        this.revoked = true;
        this.records.clear();
        this.transient.clear();
        this.protectedRevisions.clear();
        this.recoveryKeys.clear();
        this.notify?.();
    }
    get active() {
        return !this.revoked;
    }
    private reload() {
        if (!this.storage || this.failed || this.revoked) return;
        const next = new Map<string, DraftRecord>();
        try {
            const isolated = hasDepartingGeneration(this.storage, this.accountId, this.epoch);
            const generation = draftGeneration(this.epoch);
            for (const key of draftKeys(this.storage, this.dataPrefix)) {
                if (isolated && !key.slice(key.lastIndexOf(":") + 1).startsWith(generation)) continue;
                const raw = this.storage.getItem(key);
                if (!raw) continue;
                try {
                    const record = parseRecord(
                        raw,
                        key.slice(this.dataPrefix.length),
                    );
                    if (record) next.set(record.revision, record);
                    else this.storage.removeItem(key);
                } catch {
                    this.storage.removeItem(key);
                }
            }
            this.records = next;
        } catch {
            this.failed = true;
        }
    }
    hasDrafts() {
        return this.records.size > 0 || this.transient.size > 0;
    }
    hasConflict(scope: DraftScope, temporary: boolean) {
        const map = temporary ? this.transient : this.records;
        if (map.size < 2) return false;
        let seen = false;
        for (const item of map.values()) {
            if (
                item.scope.conversationId !== scope.conversationId ||
                item.scope.newId !==
                    (scope.conversationId ? "" : scope.newId) ||
                item.scope.branchId !== scope.branchId
            )
                continue;
            if (seen) return true;
            seen = true;
        }
        return false;
    }
    list(temporary = false) {
        return Array.from(
            (temporary ? this.transient : this.records).values(),
        ).sort((a, b) => b.savedAt - a.savedAt);
    }
    get(revision: string, temporary = false) {
        return (temporary ? this.transient : this.records).get(revision);
    }
    persisted(record: DraftRecord) {
        return !!this.storage && this.records.has(record.revision) &&
            !this.recoveryKeys.has(record.revision) && !this.protectedRevisions.has(record.revision);
    }
    retainLocal(record: DraftRecord) {
        this.records.set(record.revision, record);
        this.recoveryKeys.set(record.revision, undefined);
    }
    private key(record: DraftRecord) {
        return this.dataPrefix + scopeKey(record.scope) + record.revision;
    }
    remove(record: DraftRecord, temporary = false) {
        if (this.revoked) return;
        (temporary ? this.transient : this.records).delete(record.revision);
        if (this.protectedRevisions.delete(record.revision)) return;
        if (!temporary) {
            try {
                const recovery = this.recoveryKeys.get(record.revision);
                this.recoveryKeys.delete(record.revision);
                const key = recovery ?? this.key(record);
                this.storage?.removeItem(key);
                if (!this.notify && this.storage) {
                    for (const store of draftSessions)
                        if (store.accountId === this.accountId) store.dropStoredKey(key);
                }
            } catch {
                this.failed = true;
            }
        }
    }
    forget(scope: DraftScope, allBranches: boolean, permanentOnly = false) {
        const target = scopeKey(scope);
        const match = allBranches
            ? target.slice(0, target.indexOf(":", 2) + 1)
            : target;
        for (const record of this.records.values())
            if (scopeKey(record.scope).startsWith(match)) this.remove(record);
        if (!permanentOnly)
            for (const record of this.transient.values())
                if (scopeKey(record.scope).startsWith(match))
                    this.remove(record, true);
        if (!this.storage || this.revoked) return;
        try {
            if (draftEpoch(this.storage, this.accountId) !== this.epoch) {
                this.invalidate();
                return;
            }
            for (const key of draftKeys(this.storage, this.dataPrefix + match))
                this.storage.removeItem(key);
        } catch {
            this.failed = true;
        }
    }
    save(
        scope: DraftScope,
        temporary: boolean,
        previous: DraftRecord | undefined,
        body: DraftBody,
    ) {
        if (this.revoked) return;
        if (this.storage) {
            try {
                if (draftEpoch(this.storage, this.accountId) !== this.epoch) {
                    this.invalidate();
                    return;
                }
            } catch {
                this.failed = true;
            }
        }
        const refs = safeReferences(body.refs);
        const limits = safeLimits(body.limits);
        if (!body.text && !refs.length && !body.attachments && !limits) {
            if (previous) this.remove(previous, temporary);
            return;
        }
        const recovery = previous && this.recoveryKeys.get(previous.revision);
        const record: DraftRecord = {
            scope: {
                conversationId: scope.conversationId,
                newId: scope.conversationId ? "" : scope.newId,
                branchId: scope.branchId,
            },
            revision: draftGeneration(this.epoch) + createRandomId(),
            replaces: recovery ? recovery.slice(recovery.lastIndexOf(":") + 1) : previous?.revision,
            savedAt: Date.now(),
            text: body.text,
            refs,
            attachments: body.attachments,
            limits,
        };
        (temporary ? this.transient : this.records).set(
            record.revision,
            record,
        );
        if (!temporary && credential.test(body.text))
            this.protectedRevisions.add(record.revision);
        else if (!temporary && this.storage) {
            try {
                this.storage.setItem(this.key(record), JSON.stringify(record));
                if (
                    draftEpoch(this.storage, this.accountId) !==
                    this.epoch
                ) {
                    this.remove(record);
                    this.invalidate();
                    return;
                }
            } catch {
                this.failed = true;
                this.recoveryKeys.set(record.revision, undefined);
                if (previous) {
                    this.records.delete(previous.revision);
                    if (!this.protectedRevisions.delete(previous.revision)) {
                        this.recoveryKeys.set(
                            record.revision,
                            recovery ?? this.key(previous),
                        );
                        this.recoveryKeys.delete(previous.revision);
                    }
                }
                return record;
            }
        } else if (!temporary) this.recoveryKeys.set(record.revision, undefined);
        if (previous) this.remove(previous, temporary);
        return record;
    }
}
