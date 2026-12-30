import { Upload } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import {
    importConflicts,
    type DocumentImportChoice,
    type DocumentImportPreview,
} from "@shared/document-import.ts";
import type { DocumentNotebookDto, DocumentUpdatedEvent } from "@shared/documents.ts";
import { SettingsRow } from "../../components/searcher/semantic.tsx";
import { Button } from "../../components/ui/button.tsx";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "../../components/ui/dialog.tsx";
import type { DocumentEventSubscriptions } from "../documents/document-event-subscriptions.ts";
import { api, ApiError } from "../../lib/api.ts";
import { getLocal, listLocalKeys } from "../../lib/local.ts";
import { documentNotebookTree } from "../workspace/document-notebooks.ts";
import { NotebookSelect } from "../workspace/workspace-dialogs.tsx";
import {
    type Batch,
    batchKey,
    endpoint,
    freezeImport,
    previewFiles,
    recoverBatch,
    replaceBatch,
} from "./document-import.ts";
import { ImportReport } from "./ImportReport.tsx";
import { createRandomId } from "@/lib/random-id.ts";

type Props = {
    active: boolean;
    userId: string;
    isCurrent: () => boolean;
    events?: DocumentEventSubscriptions;
};

export function DocumentImportRow(props: Props) {
    const [open, setOpen] = useState(false);
    const trigger = useRef<HTMLButtonElement>(null);
    return (
        <SettingsRow
            title="迁入文档"
            description="Markdown 文件或个人 ZIP，先预览再迁入"
        >
            <Button
                ref={trigger}
                type="button"
                size="sm"
                onClick={() => setOpen(true)}
            >
                <Upload size="1em" className="icon-sm" aria-hidden="true" />
                迁入文档
            </Button>
            {open && props.active && (
                <ImportDialog
                    key={props.userId}
                    {...props}
                    close={() => setOpen(false)}
                    trigger={trigger}
                />
            )}
        </SettingsRow>
    );
}

function touches(result: DocumentImportPreview, matches: (id: string) => boolean) {
    const conflict = ({ id }: { id: string }) => matches(id);
    return result.items.some((item) =>
        matches(item.targetId) || item.conflicts.some(conflict)
    ) || result.conflictGroups?.some((group) => group.some(conflict));
}

function echoed(result: DocumentImportPreview, event: DocumentUpdatedEvent) {
    return !event.restricted && result.items.some((item) =>
        item.status === "success" &&
        item.targetId === event.documentId &&
        item.version === event.version
    );
}

function cancelPreview(
    userId: string,
    batchId: string,
    previewId: string,
    signal?: AbortSignal,
    mode: "" | "/ready" | "/stop" = "",
) {
    return api(`${endpoint}/${encodeURIComponent(batchId)}/${encodeURIComponent(previewId)}${mode}`, {
        method: "DELETE",
        signal,
        expectedUserId: userId,
    });
}

function ImportDialog({
    active,
    userId,
    isCurrent,
    events,
    close,
    trigger,
}: Props & {
    close: () => void;
    trigger: React.RefObject<HTMLButtonElement | null>;
}) {
    const id = useId();
    const folder = useRef<HTMLInputElement>(null);
    const picker = useRef<HTMLInputElement>(null);
    const cancelling = useRef<AbortController | null>(null);
    const [stopping, setStopping] = useState(false);
    const [sending, setSending] = useState(false);
    const controller = useRef<AbortController | null>(null);
    const [notebooks, setNotebooks] = useState<DocumentNotebookDto[]>();
    const [notebookId, setNotebookId] = useState("");
    const [files, setFiles] = useState<File[]>([]);
    const [batch, setBatch] = useState<Batch>();
    const [pending, setPending] = useState<string[]>([]);
    const [preview, setPreview] = useState<DocumentImportPreview>();
    const [choices, setChoices] = useState(
        new Map<string, DocumentImportChoice>(),
    );
    const [commit, setCommit] = useState<ReturnType<typeof freezeImport>>();
    const [unknown, setUnknown] = useState(false);
    const [receipts, setReceipts] = useState<string[]>();
    const [plain, setPlain] = useState(false);
    const [busy, setBusy] = useState("");
    const [error, setError] = useState("");
    const [refresh, setRefresh] = useState(0);
    const prefix = batchKey(userId);
    const unavailable = useRef(new Set<string>());
    const changed = useRef(new Map<string, DocumentUpdatedEvent>());
    const receiptVersions = useRef(new Map<string, number>());
    const owned = useRef<{ batchId: string; previewId: string } | null>(null);
    const reserved = useRef<Batch | null>(null);
    const uploading = useRef<string | undefined>(undefined);
    const submitted = useRef(false);
    const knownPreview = useRef<string | undefined>(undefined);
    const revoked = useRef(false);

    useEffect(() => {
        if (!events) return;
        function invalidate(event?: DocumentUpdatedEvent) {
            if (controller.current) {
                if (event) {
                    const previous = changed.current.get(event.documentId);
                    if (!previous || event.restricted ||
                        (!previous.restricted && previous.version < event.version))
                        changed.current.set(event.documentId, event);
                } else revoked.current = true;
            }
            if (event && !event.restricted && (
                (preview && echoed(preview, event)) ||
                (receipts && receiptVersions.current.get(event.documentId) === event.version)
            )) return;
            if (!receipts && (!preview || (event
                ? !touches(preview, (id) => id === event.documentId)
                : !preview.conflictGroups?.length && !preview.items.some((item) =>
                    item.conflicts.length || item.review || item.status === "success"
                )))) return;
            setCommit(undefined);
            setPreview(undefined);
            setChoices(new Map());
            setReceipts(undefined);
            setError("目标文档或权限已变化，请重新核对批次或预览文件。");
            if (!files.length) setUnknown(true);
        }
        const stopChanges = events.subscribeAll(invalidate);
        const stopLock = events.subscribeLock(() => invalidate());
        return () => {
            stopChanges();
            stopLock();
        };
    }, [events, preview, receipts, files.length]);

    useEffect(
        () => () => {
            controller.current?.abort();
            cancelling.current?.abort();
            const pending = owned.current;
            if (pending && !submitted.current) {
                // Parent dismissal bypasses the dialog. Offline previews also expire on the server.
                const local = reserved.current;
                void cancelPreview(userId, pending.batchId, pending.previewId)
                    .then(() => {
                        if (local && !local.previewId) return replaceBatch(userId, local);
                    })
                    .catch(() => {});
            }
        },
        [userId],
    );
    useEffect(() => {
        const abort = new AbortController();
        const { signal } = abort;
        void Promise.all([
            api<DocumentNotebookDto[]>("/api/document-notebooks", {
                signal,
                expectedUserId: userId,
            }),
            listLocalKeys(prefix),
        ])
            .then(([rows, keys]) => {
                if (signal.aborted || !isCurrent()) return;
                setNotebooks(
                    documentNotebookTree(rows).nodes.map(
                        ({ notebook, parentName }) => ({
                            ...notebook,
                            name: `${parentName ? `${parentName} / ` : ""}${notebook.name} · ${notebook.id}`,
                        }),
                    ),
                );
                setPending(keys.map((key) => key.slice(prefix.length)));
            })
            .catch(() => {
                if (!signal.aborted && isCurrent())
                    setError("无法读取目录或本机批次，请检查网络与本机存储。");
            });
        return () => abort.abort();
    }, [prefix, isCurrent, refresh, userId]);

    async function run(
        label: string,
        action: (signal: AbortSignal) => Promise<void>,
    ) {
        if (controller.current || !active || !isCurrent()) return;
        const request = new AbortController();
        controller.current = request;
        changed.current.clear();
        revoked.current = false;
        setBusy(label);
        setError("");
        setCommit(undefined);
        try {
            await action(request.signal);
        } catch (cause) {
            if (request.signal.aborted || !isCurrent()) return;
            setError(
                cause instanceof Error && /[\u4e00-\u9fff]/.test(cause.message)
                    ? cause.message
                    : "请求失败，请检查网络后重试。",
            );
            if (
                cause instanceof ApiError &&
                (cause.code === 400 || cause.code === 409)
            )
                setRefresh((value) => value + 1);
        } finally {
            controller.current = null;
            if (!request.signal.aborted && isCurrent()) {
                setBusy("");
                setSending(false);
            }
        }
    }

    function stale(result: DocumentImportPreview) {
        return (
            revoked.current ||
            (changed.current.size > 0 && touches(result, (id) => {
                const event = changed.current.get(id);
                return Boolean(event && !echoed(result, event));
            }))
        );
    }

    function show(result: DocumentImportPreview) {
        setPreview(result);
        setNotebookId(result.notebookId ?? "");
        setChoices(
            new Map(
                result.items
                    .filter((item) => item.status !== "success")
                    .map((item) => [
                        item.path,
                        {
                            path: item.path,
                            action: item.action,
                            ...(item.action === "overwrite"
                                ? { targetId: item.targetId }
                                : {}),
                        },
                    ]),
            ),
        );
        setPlain(result.manifest === "ignored");
        setReceipts(undefined);
        setUnknown(false);
    }

    function inspect(selected: File[], asPlain = plain, replacement = false) {
        const current: Batch = batch ?? { batchId: createRandomId(), paths: [] };
        setFiles(selected);
        setBatch(current);
        setPlain(asPlain);
        setPreview(undefined);
        if (replacement || asPlain !== plain) {
            setChoices(new Map());
        }
        void run("正在预览…", async (signal) => {
            const reservation = {
                ...current,
                requestId: createRandomId(),
                previousPreviewId: knownPreview.current ?? current.previewId,
            };
            await replaceBatch(userId, current, reservation);
            if (signal.aborted || !isCurrent()) return;
            uploading.current = reservation.requestId;
            setBatch(reservation);
            const result = await previewFiles(
                userId,
                selected,
                {
                    batchId: current.batchId,
                    requestId: reservation.requestId,
                    previousPreviewId: reservation.previousPreviewId,
                    notebookId: notebookId || null,
                    plain: asPlain,
                    choices:
                        replacement || asPlain !== plain
                            ? []
                            : [...choices.values()],
                },
                signal,
            ).catch((cause) => {
                if (!signal.aborted && isCurrent() &&
                    (!(cause instanceof ApiError) || cause.code >= 500 || cause.code === 409))
                    setUnknown(true);
                throw cause;
            });
            if (signal.aborted || !isCurrent()) return;
            reserved.current = reservation;
            knownPreview.current = result.previewId;
            owned.current = { batchId: result.batchId, previewId: result.previewId };
            submitted.current = false;
            if (stale(result))
                throw new Error("目标文档或权限已变化，请重新预览。");
            show(result);
            setBatch({
                ...reservation,
                paths: [
                    ...new Set([
                        ...current.paths,
                        ...result.items.map((item) => item.path),
                    ]),
                ],
            });
            if (
                result.manifest !== "invalid" &&
                result.items.some((item) => item.status === "ready")
            ) {
                for (const item of result.items) {
                    if (item.status !== "ready") continue;
                    if (unavailable.current.has(item.path))
                        throw new Error(
                            "有无法核实的目标，请只选择未迁入的文件。",
                        );
                    if (item.action !== "overwrite") continue;
                    let matched = false;
                    for (const conflict of importConflicts(result, item)) {
                        if (conflict.id !== item.targetId) continue;
                        matched = true;
                        break;
                    }
                    if (!item.review || !matched)
                        throw new Error("缺少更新前后的差异，请重新预览。");
                }
                setCommit(() => freezeImport(userId, result));
            }
        });
    }

    function recover(batchId: string) {
        void run("正在核对…", async (signal) => {
            const saved = await getLocal<Batch>(prefix + batchId);
            if (signal.aborted || !isCurrent()) return;
            if (!saved) throw new Error("未找到此批次，请重新打开迁入窗口。");
            if (reserved.current?.requestId !== saved.requestId) {
                owned.current = null;
                reserved.current = null;
            }
            setBatch(saved);
            setReceipts(undefined);
            setUnknown(true);
            const result = await recoverBatch(userId, saved, signal);
            if (signal.aborted || !isCurrent()) return;
            if (
                result.preview
                    ? stale(result.preview)
                    : revoked.current || [...changed.current.values()].some(
                        (event) => event.restricted ||
                            result.versions.get(event.documentId) !== event.version,
                    )
            ) {
                throw new Error("文档或权限已变化，请重新核对批次。");
            }
            if (result.preview) {
                const matches = saved.requestId
                    ? saved.requestId === result.preview.requestId ||
                      saved.previousPreviewId === result.preview.previewId
                    : !saved.previewId || saved.previewId === result.preview.previewId;
                if (!matches)
                    throw new Error("另一窗口已重新预览，请在该窗口继续或取消后重新核对。");
                if (!saved.requestId && result.preview.executed === false) {
                    // Fence a delayed POST before treating the attempt as unsent.
                    if (!saved.previewId)
                        throw new Error("无法核实预览身份，请稍后重新核对批次。");
                    await cancelPreview(userId, batchId, saved.previewId, signal, "/ready");
                    if (signal.aborted || !isCurrent()) return;
                    if (owned.current?.previewId === saved.previewId) owned.current = null;
                    if (stale(result.preview))
                        throw new Error("文档或权限已变化，请重新核对批次。");
                }
                if (saved.requestId && uploading.current === saved.requestId &&
                    saved.requestId === result.preview.requestId) {
                    owned.current = { batchId, previewId: result.preview.previewId };
                    reserved.current = saved;
                    submitted.current = false;
                }
                knownPreview.current = result.preview.previewId;
                show(result.preview);
            }
            else {
                setUnknown(false);
                unavailable.current = result.unavailable;
                receiptVersions.current = result.versions;
                setReceipts(result.receipts);
                setPreview(undefined);
            }
        });
    }

    // Keep the write gate until the executing request settles; cancellation stops
    // subsequent groups but cannot undo a group that already committed.
    async function stop() {
        if (!sending || !batch || !owned.current || !isCurrent() || cancelling.current) return;
        const request = new AbortController();
        cancelling.current = request;
        setStopping(true);
        try {
            await cancelPreview(userId, batch.batchId, owned.current.previewId, request.signal, "/stop");
        } catch {
            if (!request.signal.aborted && isCurrent())
                setError("未能确认取消，请核对批次结果。");
        } finally {
            cancelling.current = null;
            if (!request.signal.aborted && isCurrent()) setStopping(false);
        }
    }

    function finish(preserve = false) {
        if (!batch) return close();
        const previewId = owned.current?.previewId;
        if (preserve && (!previewId || submitted.current)) return close();
        void run("正在关闭…", async (signal) => {
            if (previewId && !unknown) {
                try {
                    await cancelPreview(userId, batch.batchId, previewId, signal);
                    owned.current = null;
                } catch (cause) {
                    if (preserve) {
                        owned.current = null;
                        return close();
                    }
                    if (!(cause instanceof ApiError && (cause.code === 404 || cause.code === 409)))
                        throw cause;
                    owned.current = null;
                    if (cause.code === 409) preserve = true;
                }
            }
            if ((!preserve || !batch.previewId) && !unknown && !unavailable.current.size &&
                (!batch.requestId || uploading.current === batch.requestId))
                await replaceBatch(userId, batch);
            if (!signal.aborted && isCurrent()) close();
        });
    }

    function selectFiles(event: React.ChangeEvent<HTMLInputElement>) {
        const selected = Array.from(event.target.files ?? []);
        event.target.value = "";
        if (selected.length) inspect(selected, false, true);
    }

    const confirm = () => {
        if (!commit || !batch || !preview) return;
        setPreview(undefined);
        void run("正在迁入…", async (signal) => {
            let sent = false;
            try {
                const result = await commit(batch, signal, isCurrent, setBatch, () => {
                    if (stale(preview))
                        throw new Error("目标文档或权限已变化，请重新预览。");
                    sent = true;
                    submitted.current = true;
                    setSending(true);
                });
                if (!signal.aborted && isCurrent()) {
                    // An import can itself emit document updates. Keep its receipts,
                    // never the conflict snapshots observed before those updates.
                    if (revoked.current || result.items.some((item) => {
                        const event = changed.current.get(item.targetId);
                        return event && (item.review || item.status === "success") &&
                            !echoed(result, event);
                    })) {
                        setUnknown(true);
                        throw new Error("权限已变化，请重新核对批次。");
                    }
                    for (const item of result.items) {
                        item.conflicts = item.conflicts.filter(
                            (c) => !changed.current.has(c.id),
                        );
                    }
                    if (changed.current.size && result.conflictGroups)
                        result.conflictGroups = result.conflictGroups.map((group) =>
                            group.filter((c) => !changed.current.has(c.id)),
                        );
                    show(result);
                    if (result.items.some((item) => item.status === "failed"))
                        setRefresh((value) => value + 1);
                }
            } catch (cause) {
                if (
                    sent &&
                    !signal.aborted &&
                    isCurrent() &&
                    !(cause instanceof ApiError && cause.code < 500)
                )
                    setUnknown(true);
                throw cause;
            }
        });
    };
    const complete =
        preview?.items.some((item) => item.status === "success") &&
        preview.items.every(
            (item) => item.status === "success" || item.status === "skipped",
        );
    const overwrite = preview?.items.some(
        (item) => item.action === "overwrite" && item.status === "ready",
    );
    const disabled = Boolean(busy) || unknown || stopping;
    return (
        <Dialog
            open={active}
            onOpenChange={(value) => {
                if (!value && !busy) finish(true);
            }}
            closeOnOutsidePress={false}
        >
            <DialogContent
                size="wide"
                scrollable
                finalFocus={trigger}
                data-testid="document-import-dialog"
            >
                <DialogHeader>
                    <DialogTitle>迁入文档</DialogTitle>
                    <DialogDescription>
                        只迁入文档和附件，不恢复账户或历史版本。取消不会删除已迁入的文档。
                    </DialogDescription>
                </DialogHeader>
                <div className="min-h-0 min-w-0 space-y-3 overflow-y-auto text-sm [overflow-wrap:anywhere]">
                    {!batch &&
                        pending.map((key) => (
                            <div
                                key={key}
                                className="flex flex-wrap items-center justify-between gap-2"
                            >
                                <span>本机批次 {key}</span>
                                <Button
                                    size="sm"
                                    disabled={disabled}
                                    onClick={() => recover(key)}
                                >
                                    核对批次
                                </Button>
                            </div>
                        ))}
                    {!notebooks && error && (
                        <Button
                            onClick={() => setRefresh((value) => value + 1)}
                        >
                            重新读取
                        </Button>
                    )}
                    {!complete && notebooks && (
                        <>
                            <label htmlFor={id}>迁入到</label>
                            <NotebookSelect
                                id={id}
                                ariaLabel="迁入到"
                                emptyLabel="根目录"
                                notebooks={notebooks}
                                value={notebookId}
                                disabled={disabled}
                                onValueChange={(next) => {
                                    setNotebookId(next);
                                    setCommit(undefined);
                                }}
                            />
                            <input
                                hidden
                                ref={picker}
                                type="file"
                                multiple
                                accept=".md,.markdown,.zip"
                                aria-label="选择 Markdown 或 ZIP"
                                onChange={selectFiles}
                            />
                            <input
                                hidden
                                ref={folder}
                                type="file"
                                multiple
                                {...{ webkitdirectory: "" }}
                                aria-label="选择文件夹"
                                onChange={selectFiles}
                            />
                            <div className="flex flex-wrap items-center gap-2">
                                <Button
                                    disabled={disabled}
                                    onClick={() => picker.current?.click()}
                                >
                                    {batch
                                        ? "重新选择文件"
                                        : "选择 Markdown 或 ZIP"}
                                </Button>
                                <Button
                                    disabled={disabled}
                                    onClick={() => folder.current?.click()}
                                >
                                    选择文件夹
                                </Button>
                                {files.length > 0 && (
                                    <span>
                                        {files.length === 1
                                            ? files[0]?.name
                                            : `已选 ${files.length} 个文件`}
                                    </span>
                                )}
                            </div>
                        </>
                    )}
                    {batch && <p>批次 {batch.batchId}</p>}
                    {preview &&
                        !commit &&
                        !complete &&
                        !busy &&
                        !unknown &&
                        preview.manifest !== "invalid" && (
                            <p role="status">
                                {files.length
                                    ? "以下是上次核对结果。请重新预览后再确认。"
                                    : "如需继续，请重新选择原批次文件并预览。"}
                            </p>
                        )}
                    {receipts && (
                        <>
                            <p>
                                预览已过期，已按回执核对。继续时请重新选择原批次文件。
                            </p>
                            {receipts.map((text) => (
                                <p key={text}>{text}</p>
                            ))}
                            {batch && !unknown && (
                                <Button
                                    size="sm"
                                    disabled={disabled}
                                    onClick={() => recover(batch.batchId)}
                                >
                                    重新核对批次
                                </Button>
                            )}
                        </>
                    )}
                    {preview && (
                        <ImportReport
                            key={preview.previewId}
                            userId={userId}
                            preview={preview}
                            reviewable={Boolean(commit)}
                            choices={choices}
                            disabled={disabled || Boolean(complete)}
                            onChange={(choice) => {
                                setChoices((previous) =>
                                    new Map(previous).set(choice.path, choice),
                                );
                                setCommit(undefined);
                            }}
                        />
                    )}
                </div>
                {busy && <p role="status">{busy}</p>}
                {error && (
                    <p
                        role="alert"
                        className="text-sm [overflow-wrap:anywhere]"
                    >
                        {error}
                    </p>
                )}
                {unknown && <p>迁入结果未确定，请先核对批次。</p>}
                <DialogFooter className="flex flex-wrap gap-2">
                    {sending || stopping ? (
                        <Button disabled={stopping} onClick={() => void stop()}>
                            {stopping ? "正在取消…" : "取消剩余迁入"}
                        </Button>
                    ) : (
                        <Button disabled={Boolean(busy)} onClick={() => finish()}>
                            {complete
                                ? "完成"
                                : unknown
                                  ? "取消并保留核对记录"
                                  : "取消迁入"}
                        </Button>
                    )}
                    {unknown && batch ? (
                        <Button
                            variant="default"
                            disabled={Boolean(busy)}
                            onClick={() => recover(batch.batchId)}
                        >
                            核对批次
                        </Button>
                    ) : commit ? (
                        <Button
                            variant={overwrite ? "destructive" : "default"}
                            data-agent-confirm="document-import"
                            disabled={disabled}
                            onClick={confirm}
                        >
                            {overwrite ? "确认更新并迁入" : "确认迁入"}
                        </Button>
                    ) : (
                        !complete &&
                        files.length > 0 && (
                            <Button
                                variant="default"
                                disabled={disabled}
                                onClick={() =>
                                    inspect(
                                        files,
                                        preview?.manifest === "invalid" ||
                                            plain,
                                    )
                                }
                            >
                                {preview?.manifest === "invalid"
                                    ? "按普通 Markdown 预览"
                                    : "重新预览"}
                            </Button>
                        )
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
