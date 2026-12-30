import { useEffect, useId, useRef, useState } from "react";
import {
    getDocumentPosition,
    DOCUMENT_TITLE_MAX_LENGTH,
    type DocumentNotebookDto,
    type DocumentPageDto,
    type DocumentSummaryDto,
} from "@shared/documents.ts";
import { Button } from "../../components/ui/button.tsx";
import {
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "../../components/ui/dialog.tsx";
import { Input } from "../../components/ui/input.tsx";
import {
    RadioGroup,
    RadioGroupItem,
} from "../../components/ui/radio-group.tsx";
import {
    Tabs,
    TabsContent,
    TabsList,
    TabsTrigger,
} from "../../components/ui/tabs.tsx";
import { api } from "../../lib/api.ts";
import "./capture-dialog.css";
import { useDocumentReadOnly } from "../documents/document-readonly.ts";
import {
    formatSaveToNoteError,
    type SaveToNoteMode,
    CaptureStorageError,
    memoryOnlyCaptures,
    additionText,
    appendSeparator,
    createCapturePathResolver,
    completedCapture,
    forgetCapture,
    newCapture,
    readCaptureTarget,
    reconcileCapture,
    replaceCapture,
    runCapture,
    undoBody,
    type Capture,
    type CaptureResponse,
    type CaptureResult,
    type CaptureSession,
    type CaptureTarget,
} from "./capture-operation.ts";
import type { SharedNote } from "./share-capture.ts";

interface Props {
    session: CaptureSession;
    note: SharedNote;
    source: Capture["source"];
    pending?: Capture;
    failure?: Error;
    sourceCount?: number;
    onClose: () => void;
    onOpenDocument: (id: string) => void;
    onPending?: (item: Capture | undefined) => void;
    onSaved?: () => void;
}

async function readLocation(userId: string, id: string) {
    const doc = await readCaptureTarget(userId, id);
    const folders = doc.notebookId
        ? await api<DocumentNotebookDto[]>("/api/document-notebooks", {
              expectedUserId: userId,
              cache: "no-store",
          })
        : [];
    return { doc, folders, path: createCapturePathResolver(folders)(doc) };
}

function TargetPicker({
    owner,
    onSelect,
}: {
    owner: string;
    onSelect: (target?: CaptureTarget) => void;
}) {
    const [query, setQuery] = useState("");
    const [selected, setSelected] = useState("");
    const [notebooks, setNotebooks] = useState<DocumentNotebookDto[]>([]);
    const [items, setItems] = useState<
        { doc: DocumentSummaryDto; path: string }[]
    >([]);
    const [status, setStatus] = useState("");
    const [reload, setReload] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        setItems([]);
        setSelected("");
        setStatus("加载中…");
        const q = query.trim();
        async function load() {
            try {
                const page = await api<DocumentPageDto>(
                    q
                        ? `/api/documents/search?q=${encodeURIComponent(q)}&limit=50`
                        : "/api/documents?scope=recent&limit=30",
                    { expectedUserId: owner, cache: "no-store", signal },
                );
                if (signal.aborted) return;
                const docs = page.items.filter(
                    (doc) =>
                        !doc.isLocked && !doc.locked && doc.kind !== "inbox",
                );
                const folders = docs.some((doc) => doc.notebookId)
                    ? await api<DocumentNotebookDto[]>(
                          "/api/document-notebooks",
                          { expectedUserId: owner, signal },
                      )
                    : [];
                if (signal.aborted) return;
                const capturePath = createCapturePathResolver(folders);
                setNotebooks(folders);
                setItems(
                    docs.map((doc) => ({
                        doc,
                        path: capturePath(doc),
                    })),
                );
                setStatus(docs.length ? "" : "没有可追加的文档");
            } catch {
                if (!signal.aborted) setStatus("无法加载文档");
            }
        }
        if (!q) {
            void load();
            return () => controller.abort();
        }
        const timer = setTimeout(() => void load(), 200);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [owner, query, reload]);
    useEffect(() => {
        const choice = items.find(({ doc }) => doc.id === selected);
        if (!choice) return;
        let active = true;
        setStatus("正在核对版本…");
        void readCaptureTarget(owner, selected).then(
            (doc) => {
                if (!active) return;
                if (
                    doc.notebookId !== choice.doc.notebookId ||
                    doc.displayTitle !== choice.doc.displayTitle
                ) {
                    setStatus("文档已移动或改名，请刷新");
                    return;
                }
                onSelect({
                    id: doc.id,
                    notebookId: doc.notebookId,
                    path: choice.path,
                    version: doc.version,
                    position: getDocumentPosition(doc, notebooks),
                    offset: doc.body.length,
                    separator: appendSeparator(doc.body),
                });
                setStatus("");
            },
            () => {
                if (active) setStatus("无法读取文档，请重新选择");
            },
        );
        return () => {
            active = false;
        };
    }, [owner, items, notebooks, selected, onSelect]);
    return (
        <>
            <Input
                aria-label="查找目标文档"
                placeholder="搜索文档，或从最近使用中选择"
                value={query}
                onChange={(event) => {
                    onSelect();
                    setQuery(event.target.value);
                }}
            />
            {items.length > 0 && (
                <div className="max-h-[min(180px,24dvh)] overflow-y-auto p-0.5">
                    <RadioGroup
                        variant="rows"
                        aria-label="选择目标文档"
                        value={selected}
                        onValueChange={(value) => {
                            if (typeof value === "string") {
                                onSelect();
                                setSelected(value);
                            }
                        }}
                    >
                        {items.map(({ doc, path }) => (
                            <RadioGroupItem
                                key={doc.id}
                                value={doc.id}
                                className="capture-dialog__recent-item"
                            >
                                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                                    <span className="break-words">{path}</span>
                                    {doc.snippet && (
                                        <span className="truncate text-[var(--muted)]">
                                            {doc.snippet}
                                        </span>
                                    )}
                                </span>
                            </RadioGroupItem>
                        ))}
                    </RadioGroup>
                </div>
            )}
            {status && (
                <div role="status">
                    {status}{" "}
                    {!status.endsWith("…") && (
                        <Button
                            type="button"
                            variant="ghost"
                            onClick={() => {
                                onSelect();
                                setReload(reload + 1);
                            }}
                        >
                            刷新
                        </Button>
                    )}
                </div>
            )}
        </>
    );
}

export function CaptureDialog({
    session,
    note,
    source,
    pending,
    failure,
    sourceCount,
    onClose,
    onOpenDocument,
    onPending,
    onSaved,
}: Props) {
    const titleId = useId();
    const [mode, setMode] = useState<SaveToNoteMode>(
        pending
            ? pending.target
                ? "append"
                : "create"
            : source === "ai"
              ? "create"
              : "append",
    );
    const [title, setTitle] = useState(note.title ?? "");
    const [target, setTarget] = useState<CaptureTarget | undefined>(
        pending?.target,
    );
    const [attempt, setAttempt] = useState(pending);
    const [previous, setPrevious] = useState<Capture>();
    const [result, setResult] = useState<CaptureResult>();
    const [message, setMessage] = useState(failure?.message ?? "");
    const [memoryOnly, setMemoryOnly] = useState(
        failure instanceof CaptureStorageError ||
            (!!pending && memoryOnlyCaptures.has(pending)),
    );
    const [verifiedPath, setVerifiedPath] = useState("");
    const [pickerVersion, setPickerVersion] = useState(0);
    const authorization = useRef(0);
    useEffect(() => {
        const events = session.documentEvents;
        if (!events) return;
        function invalidate() {
            authorization.current++;
            setPickerVersion((value) => value + 1);
            if (!attempt) setTarget(undefined);
            setVerifiedPath("");
            setResult((current) => current && { ...current, displayTitle: "" });
            setCompare(undefined);
        }
        const stopLock = events.subscribeLock(invalidate);
        const stopUpdate = events.subscribeAll(({ documentId }) => {
            if ((result?.id ?? attempt?.target?.id ?? documentId) === documentId)
                invalidate();
        });
        return () => {
            stopLock();
            stopUpdate();
        };
    }, [session, attempt, result]);
    const [busy, setBusy] = useState(false);
    const [compare, setCompare] = useState<{
        operation: Capture;
        path: string;
        before: string;
        after: string;
    }>();
    const [discarding, setDiscarding] = useState(false);
    const running = useRef(false);
    useEffect(() => {
        setVerifiedPath("");
        if (!attempt?.target || attempt !== pending) return;
        const generation = authorization.current;
        let active = true;
        void readLocation(attempt.userId, attempt.target.id).then(
            ({ path }) => {
                if (
                    active &&
                    session.isCurrent() &&
                    generation === authorization.current
                ) setVerifiedPath(path);
            },
            () => { /* Retry and reconciliation remain available offline. */ },
        );
        return () => {
            active = false;
        };
    }, [session, attempt, pending]);
    const owner = session.userId;
    const readOnly = useDocumentReadOnly(owner ?? "", target?.id ?? "");
    if (!owner || !session.isCurrent()) return null;
    const payload = attempt?.note ?? { title: title.trim() || null, body: note.body };
    const text = attempt?.undo?.inserted ?? additionText(payload, attempt?.source ?? source);
    const ready =
        !busy &&
        Boolean(text.trim() || (mode === "create" && payload.title)) &&
        (mode === "create" || Boolean(target && (!readOnly || attempt)));

    function remember(item?: Capture) {
        setAttempt(item);
        onPending?.(item);
    }
    async function finish(
        item: Capture,
        response: CaptureResponse,
        generation: number,
    ) {
        await forgetCapture(item);
        if (!session.isCurrent()) return;
        remember();
        setCompare(undefined);
        const saved = completedCapture(item, response.doc, response.version);
        if (authorization.current !== generation) saved.displayTitle = "";
        setResult(saved);
        onSaved?.();
    }
    async function execute(task: () => Promise<void>) {
        if (running.current) return;
        running.current = true;
        setBusy(true);
        setMessage("");
        try {
            await task();
        } catch (error) {
            if (session.isCurrent())
                setMessage(formatSaveToNoteError(error, mode));
        } finally {
            running.current = false;
            setBusy(false);
        }
    }
    async function submit(item: Capture) {
        const replacing = previous ?? (item !== attempt ? attempt : undefined);
        const retry = !!(replacing || item === attempt) && !memoryOnly;
        if (replacing && !memoryOnly)
            await replaceCapture(session, replacing, item);
        if (!session.isCurrent()) return;
        setPrevious(undefined);
        setCompare(undefined);
        setTarget(item.target);
        remember(item);
        setResult(undefined);
        try {
            const generation = authorization.current;
            const response = await runCapture(session, item, retry);
            await finish(item, response, generation);
        } catch (error) {
            setMemoryOnly(!retry && error instanceof CaptureStorageError);
            throw error;
        }
    }
    async function reset(item: Capture) {
        const generation = authorization.current;
        const response = memoryOnly
            ? null
            : await reconcileCapture(session, item);
        if (response) return finish(item, response, generation);
        if (item.undo) {
            const { doc, path, folders } = await readLocation(
                item.userId,
                item.target!.id,
            );
            if (!session.isCurrent() || authorization.current !== generation)
                return;
            undoBody(doc.body, item.undo);
            const start = item.undo.offset;
            const end = start + item.undo.inserted.length;
            setCompare({
                path,
                operation: {
                    ...newCapture(item.userId, item.note, item.source, {
                        ...item.target!,
                        version: doc.version,
                        notebookId: doc.notebookId,
                        position: getDocumentPosition(doc, folders),
                    }),
                    undo: item.undo,
                },
                before: doc.body.slice(Math.max(0, start - 120), start),
                after: doc.body.slice(end, end + 120),
            });
            return;
        }
        if (!session.isCurrent()) return;
        setPrevious(item);
        setAttempt(undefined);
        setTarget(undefined);
    }
    return (
        <Dialog
            open
            onOpenChange={(open) => {
                if (!open && !busy) onClose();
            }}
        >
            <DialogContent className="capture-dialog" data-document-capture>
                <DialogHeader>
                    <DialogTitle>
                        {attempt?.undo ? "撤销此次追加" : "存为文档"}
                    </DialogTitle>
                </DialogHeader>
                {result ? (
                    <>
                        <div
                            role="status"
                            className="capture-dialog__success rounded px-4 py-3"
                        >
                            {result.undo
                                ? "已追加到文档"
                                : mode === "create"
                                  ? "已存为新文档"
                                  : "已撤销此次追加"}
                            <div className="truncate text-[var(--muted)]">
                                {result.displayTitle}
                            </div>
                        </div>
                        <DialogFooter>
                            {result.undo && (
                                <Button
                                    data-capture-action="undo"
                                    variant="ghost"
                                    disabled={busy}
                                    onClick={() =>
                                        void execute(() => submit(result.undo!))
                                    }
                                >
                                    撤销此次追加
                                </Button>
                            )}
                            <Button variant="outline" onClick={onClose}>
                                关闭
                            </Button>
                            <Button
                                onClick={() => {
                                    onClose();
                                    onOpenDocument(result.id);
                                }}
                            >
                                打开文档
                            </Button>
                        </DialogFooter>
                    </>
                ) : (
                    <form
                        className="flex min-h-0 flex-col gap-3 overflow-y-auto"
                        onSubmit={(event) => {
                            event.preventDefault();
                            if (!ready || compare) return;
                            void execute(() =>
                                submit(
                                    attempt ??
                                        newCapture(
                                            owner,
                                            payload,
                                            source,
                                            target,
                                        ),
                                ),
                            );
                        }}
                    >
                        <Tabs
                            value={mode}
                            onValueChange={(next) => {
                                if (next !== "append" && next !== "create")
                                    return;
                                setMode(next);
                                setTarget(undefined);
                                setMessage("");
                            }}
                        >
                            {!attempt && (
                                <TabsList
                                    aria-label="保存方式"
                                    className="capture-dialog__tabs-list w-full"
                                >
                                    <TabsTrigger value="create">
                                        新建文档
                                    </TabsTrigger>
                                    <TabsTrigger value="append">
                                        追加到文档
                                    </TabsTrigger>
                                </TabsList>
                            )}
                            <TabsContent
                                value="append"
                                className="flex flex-col gap-2"
                            >
                                {!attempt && (
                                    <TargetPicker
                                        owner={owner}
                                        key={pickerVersion}
                                        onSelect={setTarget}
                                    />
                                )}
                                {target && !compare && (
                                    <div className="break-words">
                                        {(attempt ? verifiedPath : target.path) ||
                                            "目标待核实"} · 原版本 v{target.version} ·{" "}
                                        {attempt?.undo
                                            ? "移除以下内容"
                                            : "追加至文末"}
                                    </div>
                                )}
                                {readOnly && (
                                    <div role="alert">
                                        目标文档只读，请重新选择
                                    </div>
                                )}
                            </TabsContent>
                            <TabsContent
                                value="create"
                                className="flex flex-col gap-2"
                            >
                                <label htmlFor={titleId}>标题</label>
                                <Input
                                    id={titleId}
                                    placeholder="标题"
                                    autoFocus
                                    value={attempt ? attempt.note.title ?? "" : title}
                                    maxLength={DOCUMENT_TITLE_MAX_LENGTH}
                                    disabled={!!attempt}
                                    onChange={(event) =>
                                        setTitle(event.target.value)
                                    }
                                />
                                {!!sourceCount && (
                                    <span>将附带 {sourceCount} 条参考来源</span>
                                )}
                            </TabsContent>
                        </Tabs>
                        {!compare && (mode === "append" || attempt) && (
                            <div
                                className="max-h-[18dvh] overflow-auto whitespace-pre-wrap break-words rounded bg-[var(--surface)] p-2"
                                tabIndex={0}
                            >
                                {mode === "append" ? text : payload.body}
                            </div>
                        )}
                        {attempt && !busy && (
                            <div className="flex flex-wrap items-center gap-2">
                                <span>
                                    {memoryOnly ? "仅在当前页面" : "结果待核实"}
                                </span>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    onClick={() =>
                                        void execute(async () => {
                                            if (!navigator.clipboard)
                                                throw new Error(
                                                    "请手动选择内容复制",
                                                );
                                            await navigator.clipboard.writeText(
                                                text,
                                            );
                                            setMessage("已复制");
                                        })
                                    }
                                >
                                    复制
                                </Button>
                                <Button
                                    type="button"
                                    data-capture-action="reconcile"
                                    variant="ghost"
                                    onClick={() =>
                                        void execute(() => reset(attempt))
                                    }
                                >
                                    {attempt.undo
                                        ? "比较最新版本"
                                        : "核对后重选或另存"}
                                </Button>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    onClick={() => {
                                        if (!discarding)
                                            return setDiscarding(true);
                                        void execute(async () => {
                                            if (!memoryOnly)
                                                await forgetCapture(attempt);
                                            remember();
                                            onClose();
                                        });
                                    }}
                                >
                                    {discarding ? "确认放弃本机记录" : "放弃"}
                                </Button>
                            </div>
                        )}
                        {compare && (
                            <div>
                                <p className="break-words">
                                    {compare.path} · 当前版本 v
                                    {compare.operation.target?.version}
                                    ，仅移除划线内容。
                                </p>
                                <div
                                    className="max-h-[22dvh] overflow-auto whitespace-pre-wrap break-words"
                                    tabIndex={0}
                                >
                                    {compare.before}
                                    <del className="text-[var(--danger)]">
                                        {text}
                                    </del>
                                    {compare.after}
                                </div>
                            </div>
                        )}
                        {message && (
                            <p
                                className="capture-dialog__error rounded px-3 py-2 text-[var(--danger)]"
                                role="alert"
                            >
                                {message}
                            </p>
                        )}
                        <DialogFooter>
                            <Button
                                type="button"
                                variant="outline"
                                disabled={busy}
                                onClick={onClose}
                            >
                                取消
                            </Button>
                            {compare && attempt ? (
                                <Button
                                    type="button"
                                    data-capture-action="confirm-undo"
                                    disabled={busy || readOnly}
                                    onClick={() =>
                                        void execute(() =>
                                            submit(compare.operation),
                                        )
                                    }
                                >
                                    确认移除
                                </Button>
                            ) : (
                                <Button type="submit" disabled={!ready}>
                                    {busy
                                        ? "保存中…"
                                        : attempt
                                          ? "核对并重试"
                                          : mode === "create"
                                            ? "创建"
                                            : "追加"}
                                </Button>
                            )}
                        </DialogFooter>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    );
}
