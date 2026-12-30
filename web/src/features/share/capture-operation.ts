import {
    getNotebookPath,
    type DocumentDto,
    type DocumentNotebookDto,
    type DocumentPosition,
    type DocumentSummaryDto,
} from "@shared/documents.ts";
import { api, ApiError } from "../../lib/api.ts";
import {
    deleteLocal,
    getLocal,
    listLocalKeys,
    mutateLocal,
    setLocal,
} from "../../lib/local.ts";
import {
    readDocumentReceipt,
    submitDocumentOperation,
} from "../documents/document-operations.ts";
import {
    captureDocumentWrite,
    runDocumentWrite,
} from "../documents/document-readonly.ts";
import { isDocumentDirty } from "../documents/local-drafts.ts";
import type { DocumentEventSubscriptions } from "../documents/document-event-subscriptions.ts";
import type { SharedNote } from "./share-capture.ts";
import { createRandomId } from "@/lib/random-id.ts";

export type SaveToNoteMode = "create" | "append";

export function formatSaveToNoteError(
    error: unknown,
    mode: SaveToNoteMode,
): string {
    if (error instanceof ApiError) {
        if (error.code === 409) {
            return "文档已被修改，请重新选择并核对";
        }
        if (error.code === 404) {
            return "文档不存在或已删除，请重选";
        }
        if (error.message) {
            return error.message;
        }
    }
    if (error instanceof Error && error.message) {
        return error.message;
    }
    return mode === "create" ? "创建失败，请重试" : "追加失败，请重试";
}

export interface CaptureSession {
    userId: string | null;
    isCurrent: () => boolean;
    documentEvents?: Pick<
        DocumentEventSubscriptions,
        "subscribeLock" | "subscribeAll"
    >;
}

export interface CaptureTarget {
    id: string;
    version: number;
    notebookId: string | null;
    path?: string;
    position: DocumentPosition;
    offset: number;
    separator: string;
}

// Never journal an existing document's body, even for undo. Each request
// owns an immutable key; finishing one cannot delete a later capture.
export interface Capture {
    userId: string;
    requestId: string;
    note: SharedNote;
    source: "manual" | "ai";
    target?: CaptureTarget;
    undo?: { offset: number; inserted: string };
}

export interface CaptureResponse {
    doc: DocumentDto;
    version: number;
}

export interface CaptureResult {
    id: string;
    displayTitle: string;
    undo?: Capture;
}

export function newCapture(
    userId: string,
    note: SharedNote,
    source: Capture["source"],
    target?: CaptureTarget,
): Capture {
    return {
        userId,
        requestId: createRandomId(),
        note,
        source,
        target: target && journalTarget(target),
    };
}

export function createCapturePathResolver(folders: readonly DocumentNotebookDto[]) {
    const byId = new Map<string, DocumentNotebookDto>();
    for (const folder of folders) byId.set(folder.id, folder);
    return (doc: DocumentSummaryDto): string => {
        const names: string[] = [];
        let id = doc.notebookId;
        while (id) {
            const folder = byId.get(id);
            if (!folder || names.length >= byId.size)
                throw new Error("文件夹已变化，请重新选择");
            names.push(folder.name);
            id = folder.parentId;
        }
        return ["根目录", ...names.reverse(), doc.displayTitle].join(" / ");
    };
}

export async function readCaptureTarget(
    userId: string,
    id: string,
): Promise<DocumentDto> {
    const doc = await api<DocumentDto>(
        `/api/documents/${encodeURIComponent(id)}`,
        { cache: "no-store", expectedUserId: userId },
    );
    if (doc.id !== id || doc.isLocked || doc.locked || doc.kind === "inbox") {
        throw new Error("该文档无法追加，请重新选择");
    }
    return doc;
}

export function appendSeparator(body: string) {
    const gap =
        !body || body.endsWith("\n\n")
            ? ""
            : body.endsWith("\n")
              ? "\n"
              : "\n\n";
    return gap + (body.trim() ? "---\n\n" : "");
}

export function appendToNoteMarkdown(body: string, addition: string): string {
    return addition.trim() ? body + appendSeparator(body) + addition : body;
}

export function additionText(
    note: SharedNote,
    source: Capture["source"],
): string {
    return source === "manual" && note.title
        ? [note.title, note.body].filter(Boolean).join("\n\n")
        : note.body;
}

const key = (item: Capture) => `capture:${item.userId}:${item.requestId}`;
export const captureChanged = "searcher:capture-changed";

// A display path may include the first paragraph. Keep it in the picker only.
function journalTarget(target: CaptureTarget): CaptureTarget {
    const { id, version, notebookId, position, offset, separator } = target;
    return { id, version, notebookId, position, offset, separator };
}

export async function pendingCaptures(userId: string): Promise<Capture[]> {
    const keys = await listLocalKeys(`capture:${userId}:`);
    const items = await Promise.all(keys.map(async (id) => {
        const item = await getLocal<Capture>(id);
        if (!item?.target?.path || item.userId !== userId) return item;
        // Migrate legacy entries without overwriting a concurrent claim.
        item.target = journalTarget(item.target);
        await mutateLocal<JournalEntry>(id, (current) =>
            current?.target
                ? { value: { ...current, target: journalTarget(current.target) } }
                : current ? { value: current } : {},
        );
        return item;
    }));
    return items.filter((item): item is Capture => item?.userId === userId);
}

export async function forgetCapture(item: Capture) {
    await deleteLocal(key(item));
    if (typeof window !== "undefined")
        window.dispatchEvent(new Event(captureChanged));
}

function checkOwner(session: CaptureSession, item: Capture) {
    if (!session.isCurrent() || session.userId !== item.userId)
        throw new Error("请重新登录原账户");
}

export async function reconcileCapture(session: CaptureSession, item: Capture) {
    checkOwner(session, item);
    const receipt = await readDocumentReceipt(
        item.userId,
        item.target ? "update" : "create",
        item.requestId,
    );
    checkOwner(session, item);
    if (!receipt) return null;
    if (item.target && item.target.id !== receipt.documentId)
        throw new Error("操作目标不一致，请核对文档");
    const doc = await readCaptureTarget(item.userId, receipt.documentId);
    checkOwner(session, item);
    return { doc, version: receipt.version };
}

export function undoBody(body: string, undo: NonNullable<Capture["undo"]>) {
    if (!body.startsWith(undo.inserted, undo.offset)) {
        throw new Error("追加位置或内容已变化，请打开文档手动核对");
    }
    return (
        body.slice(0, undo.offset) +
        body.slice(undo.offset + undo.inserted.length)
    );
}

function writeGuard(session: CaptureSession, item: Capture) {
    const canWrite =
        item.target && captureDocumentWrite(item.userId, item.target.id);
    return () => {
        checkOwner(session, item);
        if (!item.target) return;
        if (!canWrite?.()) throw new Error("文档只读，请重新选择");
        if (isDocumentDirty(item.userId, item.target.id))
            throw new Error("请先保存目标文档的本机修改");
    };
}

export class CaptureStorageError extends Error {}
export const memoryOnlyCaptures = new WeakSet<Capture>();

// A null receipt alone cannot rule out a concurrent POST. Claim the journal
// before sending; release claims only on definite rejection.
type JournalEntry = Capture & { sending?: number };

export async function replaceCapture(
    session: CaptureSession,
    previous: Capture,
    next: Capture,
) {
    checkOwner(session, previous);
    checkOwner(session, next);
    // A dropped PATCH may still commit until its version or position has
    // advanced. Only a receipt read *after* that barrier can rule it out.
    let obsolete = false;
    const target = previous.target;
    if (target && (await getLocal<JournalEntry>(key(previous)))?.sending) {
        checkOwner(session, previous);
        const revision = await api<
            Pick<DocumentDto, "id" | "version" | "positionRevision">
        >(`/api/documents/${encodeURIComponent(target.id)}/revision`, {
            expectedUserId: previous.userId,
            cache: "no-store",
        });
        checkOwner(session, previous);
        if (revision.id !== target.id)
            throw new Error("操作目标不一致，请核对文档");
        obsolete =
            revision.version > target.version ||
            revision.positionRevision > target.position.positionRevision;
        if (!obsolete && target.position.path.length) {
            const folders = await api<DocumentNotebookDto[]>("/api/document-notebooks", {
                expectedUserId: previous.userId,
                cache: "no-store",
            });
            checkOwner(session, previous);
            obsolete = target.position.path.some(({ id, hierarchyRevision }) =>
                folders.some((folder) =>
                    folder.id === id && folder.hierarchyRevision > hierarchyRevision,
                ),
            );
        }
        if (obsolete) {
            const receipt = await readDocumentReceipt(
                previous.userId,
                "update",
                previous.requestId,
            );
            checkOwner(session, previous);
            if (receipt !== null)
                throw new Error("原请求已保存，请重新打开记录核对");
        }
    }
    checkOwner(session, previous);
    let replaced = false;
    await mutateLocal<JournalEntry>(
        key(previous),
        (current, destination) => {
            if (!current) return {};
            if ((current.sending && !obsolete) || destination)
                return { value: current };
            replaced = true;
            return { move: next };
        },
        key(next),
    );
    if (!replaced)
        throw new Error("原请求仍待核实或已在其他窗口处理，请核对并重试");
}

async function sendCapture(
    item: Capture,
    guard: () => void,
    send: () => Promise<DocumentDto>,
) {
    let claimed = false;
    await mutateLocal<JournalEntry>(key(item), (current) => {
        if (!current) return {};
        claimed = true;
        return { value: { ...current, sending: (current.sending ?? 0) + 1 } };
    });
    if (!claimed) throw new Error("记录已在其他窗口处理，请重新打开");
    let started = false;
    try {
        guard();
        started = true;
        return await send();
    } catch (error) {
        if (
            !started ||
            (error instanceof ApiError && error.code >= 400 && error.code < 500)
        ) {
            await mutateLocal<JournalEntry>(key(item), (current) =>
                current
                    ? {
                          value: {
                              ...current,
                              sending: (current.sending ?? 1) - 1,
                          },
                      }
                    : {},
            );
        }
        throw error;
    }
}

export async function runCapture(
    session: CaptureSession,
    item: Capture,
    retry = false,
) {
    const guard = writeGuard(session, item);
    const { target, note, requestId, source } = item;
    if (!note.title?.trim() && !note.body.trim())
        throw new Error("请先输入内容");
    checkOwner(session, item);
    if (retry) {
        const result = await reconcileCapture(session, item);
        if (result) return result;
    }
    if (!retry) {
        try {
            await setLocal(key(item), item);
            memoryOnlyCaptures.delete(item);
        } catch {
            memoryOnlyCaptures.add(item);
            throw new CaptureStorageError(
                "本机存储不可用，尚未发送。请复制内容或重试，刷新后可能丢失。",
            );
        }
    }
    guard();
    if (!target) {
        const input = {
            requestId,
            source,
            title: note.title,
            body: note.body,
            isHomeFixed: false,
            isFavorite: false,
        };
        const doc = await sendCapture(item, guard, () =>
            submitDocumentOperation(item.userId, { kind: "create", input }),
        );
        checkOwner(session, item);
        return { doc, version: doc.receipt?.version ?? doc.version };
    }
    const [current, folders, draft] = await Promise.all([
        readCaptureTarget(item.userId, target.id),
        target.notebookId
            ? api<DocumentNotebookDto[]>("/api/document-notebooks", {
                  expectedUserId: item.userId,
              })
            : [],
        getLocal(`text:document:draft:${item.userId}:${target.id}`),
    ]);
    guard();
    if (draft) throw new Error("请先处理目标文档的本机草稿");
    const path = getNotebookPath(folders, target.notebookId);
    if (
        current.version !== target.version ||
        current.notebookId !== target.notebookId ||
        current.positionRevision !== target.position.positionRevision ||
        path.length !== target.position.path.length ||
        path.some(
            ({ id, hierarchyRevision }, i) =>
                id !== target.position.path[i].id ||
                hierarchyRevision !== target.position.path[i].hierarchyRevision,
        )
    ) {
        throw new Error("文档已被修改或移动，请重新选择并核对");
    }
    const body = item.undo
        ? undoBody(current.body, item.undo)
        : appendToNoteMarkdown(current.body, additionText(note, source));
    const input = {
        requestId,
        source,
        version: target.version,
        position: target.position,
        body,
        origin: "manual" as const,
    };
    guard();
    const doc = await sendCapture(item, guard, () =>
        runDocumentWrite(item.userId, target.id, () =>
            submitDocumentOperation(item.userId, {
                kind: "update",
                documentId: target.id,
                input,
            }),
        ),
    );
    checkOwner(session, item);
    return { doc, version: doc.receipt?.version ?? target.version + 1 };
}

export function completedCapture(
    item: Capture,
    doc: DocumentDto,
    version: number,
): CaptureResult {
    const result: CaptureResult = {
        id: doc.id,
        displayTitle: doc.displayTitle,
    };
    if (item.target && !item.undo && !doc.isLocked && !doc.locked) {
        const { offset, separator } = item.target;
        const inserted = separator + additionText(item.note, item.source);
        result.undo = {
            ...newCapture(item.userId, item.note, "manual", {
                ...item.target,
                version,
            }),
            undo: { offset, inserted },
        };
    }
    return result;
}
